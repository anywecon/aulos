import type { Db } from '@/db/types';
import { getTracks } from '@/library/queries';
import { LOCAL_PROVIDER } from '@/library/providers';
import {
  abortError,
  isAbortError,
  NetworkError,
  ProviderError,
  RateLimitError,
} from '@/net/errors';
import type { NetworkStatus } from '@/net/network';
import type { DownloadFormat, SourceProvider } from '@/providers/types';

import { IntegrityError, StorageLimitError } from './errors';
import { transition, type DownloadStatus } from './machine';
import { downloadStem } from './names';
import type { FileOps } from './transfer';

export const MAX_CONCURRENT_DOWNLOADS = 2;
/** bytes_done is written to the database at most this often while a transfer runs. */
const PROGRESS_WRITE_MS = 2000;
const EXTENSIONS = ['mp3', 'flac', 'ogg'] as const;
/** A download that hit a transient failure (dropped connection, 5xx, 429) waits this long before
 * it is tried again, unless the network changes first. */
export const RECONNECT_HOLD_MS = 30_000;
/** Transient failures in a row before a download is marked failed. */
export const MAX_TRANSIENT_FAILURES = 3;
/**
 * Waits before each new attempt of a download-state write that failed (for example "database is
 * locked"): three retries, then the write is given up for now (see DownloadManager.#persist).
 */
export const STATE_WRITE_BACKOFF_MS: readonly number[] = [250, 1_000, 4_000];

/** Failures worth trying again later: no connection, the service busy or rate limiting. */
function isTransient(error: unknown): boolean {
  if (error instanceof RateLimitError) return true;
  return error instanceof NetworkError && (error.status === null || error.status >= 500);
}

export interface DownloadSettings {
  wifiOnly: boolean;
  limitBytes: number;
  format: DownloadFormat;
}

export const DEFAULT_DOWNLOAD_SETTINGS: DownloadSettings = {
  wifiOnly: true,
  limitBytes: 2 * 1024 ** 3,
  format: 'mp3',
};

/** Why a download failed, stored in downloads.error and shown through t(). */
export type DownloadErrorCode =
  | 'network'
  | 'rateLimit'
  | 'notFound'
  | 'invalidResponse'
  | 'storageLimit'
  | 'integrity'
  | 'unavailable'
  | 'unknown';

export interface DownloadRow {
  trackId: number;
  status: DownloadStatus;
  format: DownloadFormat;
  fileName: string;
  bytesDone: number;
  bytesTotal: number | null;
  error: DownloadErrorCode | null;
  createdAt: number;
  updatedAt: number;
}

export interface DownloadManagerDeps {
  db: Db;
  /** The enabled provider with this id, if any. */
  provider: (id: string) => SourceProvider | undefined;
  files: FileOps;
  /** file:// URI of the downloads directory, ending with '/'. */
  dir: string;
  network: () => Promise<NetworkStatus>;
  settings: () => DownloadSettings;
  now: () => number;
  /** Rows were added, removed or changed state. */
  onChange: () => void;
  onProgress: (trackId: number, bytesDone: number, bytesTotal: number | null) => void;
  /** A track gained or lost its local file. */
  onLibraryChange: () => void;
  /**
   * Schedules `run` after `ms`. Default setTimeout, which React Native does not run while the
   * app is in the background: the app passes a native timer.
   */
  schedule?: (run: () => void, ms: number) => void;
  /** Waits `ms` (default: through `schedule`; tests pass a fake). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Transfers may start now: the app is visible or the background keep-alive runs. Without it a
   * transfer started in the background would stall when Android freezes the app. Default: always.
   */
  mayRun?: () => boolean;
}

const ROW_COLUMNS = `track_id AS trackId, status, format, file_name AS fileName,
  bytes_done AS bytesDone, bytes_total AS bytesTotal, error, created_at AS createdAt,
  updated_at AS updatedAt`;

export function errorCode(error: unknown): DownloadErrorCode {
  if (error instanceof StorageLimitError) return 'storageLimit';
  if (error instanceof IntegrityError) return 'integrity';
  if (error instanceof ProviderError) return error.kind;
  return 'unknown';
}

/** Downloads may run: online, and on Wi-Fi or Ethernet when Wi-Fi only is on. */
export function gateOpen(status: NetworkStatus, settings: DownloadSettings): boolean {
  return status.online && (!settings.wifiOnly || status.unmetered);
}

export interface EnqueueResult {
  added: number;
  /** Local tracks, providers that cannot download, and tracks already downloaded or queued. */
  skipped: number;
}

/**
 * Persisted download queue: every state lives in the downloads table, so a restart resumes
 * where it stopped. Runs at most two transfers, only while the network gate is open, keeps
 * paused (interrupted) downloads ahead of queued ones, and enforces the storage limit before a
 * transfer starts.
 */
export class DownloadManager {
  readonly #deps: DownloadManagerDeps;
  readonly #active = new Map<number, AbortController>();
  /** Why an active transfer was aborted by the manager. */
  readonly #stopping = new Map<number, 'interrupt' | 'cancel'>();
  readonly #runs = new Map<number, Promise<void>>();
  /** Downloads whose connection dropped: not resumed before this time. */
  readonly #holdUntil = new Map<number, number>();
  /** Transient failures in a row, per download (reset on success and on retry). */
  readonly #failures = new Map<number, number>();
  /**
   * End-of-transfer state writes that failed every attempt: the row still says downloading.
   * Written again at the start of every pump until they succeed.
   */
  readonly #unsettled = new Map<number, () => Promise<void>>();
  /** A pump is scheduled to write the unsettled states again. */
  #settleScheduled = false;
  #pumpChain: Promise<void> = Promise.resolve();
  /** cancelAll() is running: nothing new starts. */
  #cancellingAll = false;

  constructor(deps: DownloadManagerDeps) {
    this.#deps = deps;
  }

  /**
   * After an app start: transfers that were running when the app stopped become paused. A
   * transfer this process already started (a network change can pump before start() runs) keeps
   * its row, or its completion would find no downloading row to record.
   */
  async start(): Promise<void> {
    const active = [...this.#active.keys()];
    const skip =
      active.length > 0 ? `AND track_id NOT IN (${active.map(() => '?').join(',')})` : '';
    await this.#deps.db.run(
      `UPDATE downloads SET status = 'paused', updated_at = ? WHERE status = 'downloading' ${skip}`,
      [this.#deps.now(), ...active],
    );
    this.#deps.onChange();
    await this.pump();
  }

  /**
   * Completed downloads whose file is gone are removed: the track loses its local path, streams
   * again and can be downloaded again. This happens after an Auto Backup restore, which brings
   * back the database but not files/downloads (the backup rules exclude it). Runs before the
   * list is first shown; returns how many were removed.
   */
  async dropMissingFiles(): Promise<number> {
    const { db, files } = this.#deps;
    const rows = await db.getAll<{ trackId: number; localPath: string | null }>(
      `SELECT d.track_id AS trackId, t.local_path AS localPath
         FROM downloads d JOIN tracks t ON t.id = d.track_id
        WHERE d.status = 'completed'`,
    );
    const fileMissing = (uri: string): boolean => {
      try {
        return files.size(uri) === null;
      } catch (error) {
        // Not readable as a file URI: keep the download rather than delete a good one.
        console.warn('Download file check failed', error);
        return false;
      }
    };
    const missing = rows
      .filter((row) => row.localPath === null || fileMissing(row.localPath))
      .map((row) => row.trackId);
    if (missing.length === 0) return 0;
    await db.transaction(async (tx) => {
      for (const trackId of missing) {
        await tx.run('UPDATE tracks SET local_path = NULL, file_size = NULL WHERE id = ?', [
          trackId,
        ]);
        await tx.run(`DELETE FROM downloads WHERE track_id = ? AND status = 'completed'`, [
          trackId,
        ]);
      }
    });
    console.info(`Aulos downloads: ${missing.length} completed downloads without a file removed`);
    this.#deps.onChange();
    this.#deps.onLibraryChange();
    return missing.length;
  }

  async list(): Promise<DownloadRow[]> {
    return this.#deps.db.getAll<DownloadRow>(
      `SELECT ${ROW_COLUMNS} FROM downloads ORDER BY created_at, track_id`,
    );
  }

  /** Bytes of completed downloads. */
  async storageUsed(): Promise<number> {
    const row = await this.#deps.db.getFirst<{ n: number }>(
      `SELECT COALESCE(SUM(bytes_done), 0) AS n FROM downloads WHERE status = 'completed'`,
    );
    return row?.n ?? 0;
  }

  async enqueue(trackIds: readonly number[]): Promise<EnqueueResult> {
    const { db, now, settings } = this.#deps;
    const tracks = await getTracks(db, trackIds);
    let added = 0;
    for (const track of tracks) {
      const provider = this.#deps.provider(track.provider);
      if (track.provider === LOCAL_PROVIDER || !provider?.download) continue;
      const existing = await this.#row(track.id);
      if (existing?.status === 'failed') {
        await this.#setStatus(existing, transition('failed', 'retry'), { error: null });
        added += 1;
        continue;
      }
      if (existing) continue;
      const time = now();
      await db.run(
        `INSERT INTO downloads (track_id, status, format, file_name, created_at, updated_at)
         VALUES (?, 'queued', ?, ?, ?, ?)`,
        [track.id, settings().format, downloadStem(track.provider, track.providerRef), time, time],
      );
      added += 1;
    }
    if (added > 0) this.#deps.onChange();
    await this.pump();
    return { added, skipped: tracks.length - added + (trackIds.length - tracks.length) };
  }

  async retry(trackId: number): Promise<void> {
    const row = await this.#row(trackId);
    if (row?.status !== 'failed') return;
    this.#failures.delete(trackId);
    await this.#setStatus(row, transition('failed', 'retry'), { error: null });
    this.#deps.onChange();
    await this.pump();
  }

  /** Stops and forgets a download that has not completed, deleting its partial file. */
  async cancel(trackId: number): Promise<void> {
    const row = await this.#row(trackId);
    if (!row) return;
    if (row.status === 'completed') {
      await this.remove(trackId);
      return;
    }
    await this.#stop(trackId, 'cancel');
    // The transfer finished and was verified just before the abort: keep it as a completed
    // download (its file and local_path stay consistent) instead of deleting a finished file.
    const after = await this.#row(trackId);
    if (after?.status === 'completed') return;
    this.#deletePartials(row.fileName);
    this.#unsettled.delete(trackId);
    await this.#deps.db.run('DELETE FROM downloads WHERE track_id = ?', [trackId]);
    this.#deps.onChange();
    await this.pump();
  }

  /** Deletes a download: a completed file is removed and the track streams again. */
  async remove(trackId: number): Promise<void> {
    const row = await this.#row(trackId);
    if (!row) return;
    if (row.status !== 'completed') {
      await this.cancel(trackId);
      return;
    }
    const { db, files } = this.#deps;
    const [track] = await getTracks(db, [trackId]);
    if (track?.localPath?.startsWith(this.#deps.dir)) files.remove(track.localPath);
    await db.transaction(async (tx) => {
      await tx.run('UPDATE tracks SET local_path = NULL, file_size = NULL WHERE id = ?', [trackId]);
      await tx.run('DELETE FROM downloads WHERE track_id = ?', [trackId]);
    });
    this.#deps.onChange();
    this.#deps.onLibraryChange();
  }

  async removeAll(): Promise<void> {
    for (const row of await this.list()) await this.remove(row.trackId);
  }

  /**
   * The background keep-alive was stopped by the system: running transfers become paused with
   * their partial files and resume on a later pump.
   */
  async pauseAll(): Promise<void> {
    await Promise.all([...this.#active.keys()].map((id) => this.#stop(id, 'interrupt')));
  }

  /** Cancel in the download notification: every queued, paused or running download is cancelled
   * and its partial file deleted. Completed and failed downloads stay. */
  async cancelAll(): Promise<void> {
    this.#cancellingAll = true;
    try {
      // A pump that passed its check before the flag was set may still start one more row.
      for (let round = 0; round < 3; round += 1) {
        const rows = (await this.list()).filter(
          (row) => row.status !== 'completed' && row.status !== 'failed',
        );
        if (rows.length === 0) return;
        for (const row of rows) await this.cancel(row.trackId);
      }
    } finally {
      this.#cancellingAll = false;
    }
  }

  /** Connectivity changed: pause transfers the gate no longer allows, start the ones it does. */
  async onNetworkChange(status: NetworkStatus): Promise<void> {
    if (!gateOpen(status, this.#deps.settings())) {
      await Promise.all([...this.#active.keys()].map((id) => this.#stop(id, 'interrupt')));
      return;
    }
    this.#holdUntil.clear();
    await this.pump();
  }

  /** Starts downloads while the gate is open and fewer than two run. Serialised. */
  pump(): Promise<void> {
    const run = async () => {
      await this.#settle();
      if (this.#cancellingAll || !(this.#deps.mayRun?.() ?? true)) return;
      if (!gateOpen(await this.#deps.network(), this.#deps.settings())) return;
      const time = this.#deps.now();
      for (const [id, until] of this.#holdUntil) if (until <= time) this.#holdUntil.delete(id);
      while (this.#active.size < MAX_CONCURRENT_DOWNLOADS) {
        const busy = [...this.#active.keys(), ...this.#holdUntil.keys()];
        const skip =
          busy.length > 0 ? `AND track_id NOT IN (${busy.map(() => '?').join(',')})` : '';
        const next = await this.#deps.db.getFirst<DownloadRow>(
          `SELECT ${ROW_COLUMNS} FROM downloads
            WHERE status IN ('paused', 'queued') ${skip}
            ORDER BY status = 'paused' DESC, created_at, track_id
            LIMIT 1`,
          busy,
        );
        // pauseAll() or cancelAll() may have run while this pump waited for a transfer to start.
        if (!next || this.#cancellingAll || !(this.#deps.mayRun?.() ?? true)) return;
        const controller = new AbortController();
        this.#active.set(next.trackId, controller);
        let started = () => {};
        const transferStarted = new Promise<void>((resolve) => {
          started = resolve;
        });
        const running = this.#run(next, controller, started).finally(() => {
          started();
          this.#runs.delete(next.trackId);
        });
        this.#runs.set(next.trackId, running);
        // Pumping returns once each new transfer has reached its provider.
        await transferStarted;
      }
    };
    this.#pumpChain = this.#pumpChain.then(run, run);
    return this.#pumpChain;
  }

  async #run(row: DownloadRow, controller: AbortController, started: () => void): Promise<void> {
    const { db, now } = this.#deps;
    const id = row.trackId;
    const resuming = row.status === 'paused';
    let current: DownloadRow;
    try {
      current = { ...row, status: transition(row.status, resuming ? 'resume' : 'start') };
      const status = current.status;
      await this.#persist(() => this.#setStatus(row, status, { error: null }));
    } catch (error) {
      // Every attempt failed and the row keeps its status (queued or paused). Free the slot and
      // try the row again after a hold: a slot left taken stopped every later download until the
      // app restarted.
      console.warn('Download could not start; trying again later', error);
      this.#active.delete(id);
      this.#stopping.delete(id);
      this.#hold(id);
      this.#deps.onChange();
      void this.pump();
      return;
    }
    this.#deps.onChange();

    let bytesDone = row.bytesDone;
    let bytesTotal = row.bytesTotal;
    let lastWrite = Number.NEGATIVE_INFINITY;
    const onProgress = (done: number, total: number | null) => {
      bytesDone = done;
      bytesTotal = total;
      this.#deps.onProgress(id, done, total);
      const time = now();
      if (time - lastWrite < PROGRESS_WRITE_MS) return;
      lastWrite = time;
      // Progress is written again on the next update and at the end; a failed write is harmless.
      db.run('UPDATE downloads SET bytes_done = ?, bytes_total = ? WHERE track_id = ?', [
        done,
        total,
        id,
      ]).catch(() => undefined);
    };

    try {
      // A cancel or pause that came during the start write's backoff: stop before transferring.
      if (controller.signal.aborted) throw abortError();
      const [track] = await getTracks(db, [id]);
      const provider = track ? this.#deps.provider(track.provider) : undefined;
      if (!track || !provider?.download) {
        await this.#finish(current, 'fail', { error: 'unavailable' });
        return;
      }
      const maxBytes = this.#deps.settings().limitBytes - (await this.#committedBytes(id));
      if (maxBytes <= 0) throw new StorageLimitError(1, Math.max(0, maxBytes));
      if (controller.signal.aborted) throw abortError();
      const transfer = provider.download(
        track.providerRef,
        `${this.#deps.dir}${row.fileName}`,
        (p) => onProgress(p.bytesDone, p.bytesTotal),
        { format: row.format, resume: bytesDone > 0, maxBytes, signal: controller.signal },
      );
      started();
      const file = await transfer;
      const completed = transition(current.status, 'complete');
      const record = async (): Promise<void> => {
        const recorded = await db.transaction(async (tx) => {
          // Only a row that still says downloading: a cancel or restart since then wins.
          const { changes } = await tx.run(
            `UPDATE downloads SET status = ?, format = ?, bytes_done = ?, bytes_total = ?,
                                  error = NULL, updated_at = ?
              WHERE track_id = ? AND status = 'downloading'`,
            [completed, file.format, file.bytes, file.bytes, now(), id],
          );
          if (changes === 0) return false;
          await tx.run('UPDATE tracks SET local_path = ?, file_size = ? WHERE id = ?', [
            file.uri,
            file.bytes,
            id,
          ]);
          return true;
        });
        if (recorded) this.#deps.onLibraryChange();
      };
      try {
        await this.#persist(record);
      } catch (error) {
        // The file is complete and verified: keep trying to record it rather than failing it.
        console.warn('Download could not be recorded; trying again later', error);
        this.#unsettled.set(id, record);
        this.#scheduleSettle();
      }
      current = { ...current, status: 'completed' };
      this.#failures.delete(id);
    } catch (error) {
      const stop = this.#stopping.get(id);
      if (stop === 'cancel') return;
      const failures = isTransient(error) ? (this.#failures.get(id) ?? 0) + 1 : 0;
      if (stop === 'interrupt' || isAbortError(error)) {
        await this.#finish(current, 'interrupt', { bytesDone, bytesTotal });
      } else if (failures > 0 && failures < MAX_TRANSIENT_FAILURES) {
        // Paused, and tried again after a hold: the partial file is kept.
        this.#failures.set(id, failures);
        await this.#finish(current, 'interrupt', { bytesDone, bytesTotal });
        this.#hold(id);
      } else {
        this.#failures.delete(id);
        if (error instanceof StorageLimitError || error instanceof IntegrityError) {
          this.#deletePartials(row.fileName);
          bytesDone = 0;
        }
        await this.#finish(current, 'fail', { error: errorCode(error), bytesDone, bytesTotal });
      }
    } finally {
      this.#active.delete(id);
      this.#stopping.delete(id);
      this.#deps.onChange();
      void this.pump();
    }
  }

  #schedule(run: () => void, ms: number) {
    const schedule = this.#deps.schedule ?? ((fn, delay) => setTimeout(fn, delay));
    schedule(run, ms);
  }

  #sleep(ms: number): Promise<void> {
    if (this.#deps.sleep) return this.#deps.sleep(ms);
    return new Promise((resolve) => this.#schedule(resolve, ms));
  }

  #hold(trackId: number) {
    this.#holdUntil.set(trackId, this.#deps.now() + RECONNECT_HOLD_MS);
    this.#schedule(() => void this.pump(), RECONNECT_HOLD_MS);
  }

  /**
   * Runs a download-state write, trying again after each wait in STATE_WRITE_BACKOFF_MS when it
   * fails; rethrows the last error.
   */
  async #persist<T>(write: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await write();
      } catch (error) {
        const wait = STATE_WRITE_BACKOFF_MS[attempt];
        if (wait === undefined) throw error;
        console.warn('Download state write failed; trying again', error);
        await this.#sleep(wait);
      }
    }
  }

  /**
   * Writes again the end states that could not be written, so no row stays downloading; while
   * any still fails, another pump is scheduled.
   */
  async #settle(): Promise<void> {
    for (const [id, write] of [...this.#unsettled]) {
      try {
        await write();
        this.#unsettled.delete(id);
      } catch {
        // Still failing: kept for the next pump.
      }
    }
    if (this.#unsettled.size > 0) this.#scheduleSettle();
  }

  #scheduleSettle() {
    if (this.#settleScheduled) return;
    this.#settleScheduled = true;
    this.#schedule(() => {
      this.#settleScheduled = false;
      void this.pump();
    }, RECONNECT_HOLD_MS);
  }

  /**
   * Ends a transfer: paused (interrupt) or failed. Never throws: when every attempt fails, the
   * slot is freed anyway and the next pumps (one is scheduled) write the row again.
   */
  async #finish(
    row: DownloadRow,
    event: 'interrupt' | 'fail',
    fields: { error?: DownloadErrorCode; bytesDone?: number; bytesTotal?: number | null },
  ): Promise<void> {
    const params = [
      transition(row.status, event),
      fields.error ?? null,
      fields.bytesDone ?? row.bytesDone,
      fields.bytesTotal === undefined ? row.bytesTotal : fields.bytesTotal,
      this.#deps.now(),
      row.trackId,
    ];
    const write = async () => {
      // Only a row that still says downloading: a later cancel, retry or restart wins.
      await this.#deps.db.run(
        `UPDATE downloads SET status = ?, error = ?, bytes_done = ?, bytes_total = ?, updated_at = ?
          WHERE track_id = ? AND status = 'downloading'`,
        params,
      );
    };
    try {
      await this.#persist(write);
    } catch (error) {
      console.warn('Download state could not be saved; trying again later', error);
      this.#unsettled.set(row.trackId, write);
      this.#scheduleSettle();
    }
  }

  async #stop(trackId: number, reason: 'interrupt' | 'cancel'): Promise<void> {
    const controller = this.#active.get(trackId);
    if (!controller) return;
    this.#stopping.set(trackId, reason);
    controller.abort();
    await this.#runs.get(trackId);
  }

  /** Bytes the limit already accounts for, apart from `trackId`: completed files plus the
   * expected size of every other running or paused download. */
  async #committedBytes(trackId: number): Promise<number> {
    const row = await this.#deps.db.getFirst<{ n: number }>(
      `SELECT COALESCE(SUM(CASE WHEN status = 'completed' THEN bytes_done
                                ELSE COALESCE(bytes_total, bytes_done) END), 0) AS n
         FROM downloads
        WHERE track_id <> ? AND status IN ('completed', 'downloading', 'paused')`,
      [trackId],
    );
    return row?.n ?? 0;
  }

  #deletePartials(fileName: string) {
    for (const ext of EXTENSIONS) this.#deps.files.remove(`${this.#deps.dir}${fileName}.${ext}`);
  }

  async #row(trackId: number): Promise<DownloadRow | null> {
    return this.#deps.db.getFirst<DownloadRow>(
      `SELECT ${ROW_COLUMNS} FROM downloads WHERE track_id = ?`,
      [trackId],
    );
  }

  async #setStatus(
    row: DownloadRow,
    status: DownloadStatus,
    fields: { error: DownloadErrorCode | null },
  ): Promise<void> {
    await this.#deps.db.run(
      'UPDATE downloads SET status = ?, error = ?, updated_at = ? WHERE track_id = ?',
      [status, fields.error, this.#deps.now(), row.trackId],
    );
  }
}
