/**
 * @jest-environment node
 */
import { openNodeDb, type NodeDb } from '../../../test/node-db';
import type { Db } from '../../db/types';
import { migrate } from '../../db/migrate';
import { MIGRATIONS } from '../../db/migrations';
import { getTracks, type Track } from '../../library/queries';
import {
  abortError,
  InvalidResponseError,
  NetworkError,
  NotFoundError,
  RateLimitError,
} from '../../net/errors';
import type { NetworkStatus } from '../../net/network';
import { storeTracks } from '../../providers/store';
import type {
  DownloadOptions,
  DownloadProgress,
  LocalFile,
  RemoteTrack,
  SourceProvider,
} from '../../providers/types';
import { IntegrityError, StorageLimitError } from '../errors';
import { canTransition, InvalidTransitionError, transition } from '../machine';
import {
  DEFAULT_DOWNLOAD_SETTINGS,
  DownloadManager,
  RECONNECT_HOLD_MS,
  STATE_WRITE_BACKOFF_MS,
  type DownloadSettings,
} from '../manager';
import { downloadStem, fnv1a64 } from '../names';
import type { FileOps } from '../transfer';

jest.mock('expo-file-system', () => ({}));

const DIR = 'file:///data/files/downloads/';
const WIFI: NetworkStatus = { online: true, unmetered: true };
const MOBILE: NetworkStatus = { online: true, unmetered: false };
const OFFLINE: NetworkStatus = { online: false, unmetered: false };

const remote = (n: number): RemoteTrack => ({
  provider: 'archive',
  providerRef: `item-${n}/track ${n}.mp3`,
  title: `Track ${n}`,
  artist: 'Artist',
  album: 'Item',
  albumArtist: 'Artist',
  trackNo: n,
  discNo: null,
  durationMs: 60_000,
  albumRef: `item-${n}`,
  licenseUrl: null,
  attribution: 'Artist',
});

interface Call {
  ref: string;
  dest: string;
  options: DownloadOptions;
  progress: (p: DownloadProgress) => void;
  resolve: (file: LocalFile) => void;
  reject: (error: Error) => void;
}

describe('download state machine', () => {
  it('allows queued → downloading → paused → downloading → completed', () => {
    let status = transition('queued', 'start');
    status = transition(status, 'interrupt');
    status = transition(status, 'resume');
    expect(transition(status, 'complete')).toBe('completed');
    expect(transition(transition('downloading', 'fail'), 'retry')).toBe('queued');
  });

  it('refuses transitions the machine does not have', () => {
    expect(() => transition('completed', 'start')).toThrow(InvalidTransitionError);
    expect(() => transition('queued', 'complete')).toThrow(InvalidTransitionError);
    expect(canTransition('paused', 'retry')).toBe(false);
  });
});

describe('download names', () => {
  it('derives a fixed 16-hex-digit stem from provider and ref', () => {
    expect(fnv1a64('')).toBe('cbf29ce484222325');
    expect(fnv1a64('a')).toBe('af63dc4c8601ec8c');
    const stem = downloadStem('archive', 'item/../../etc/passwd Τραγούδι.mp3');
    expect(stem).toMatch(/^[0-9a-f]{16}$/);
    expect(downloadStem('archive', 'item/../../etc/passwd Τραγούδι.mp3')).toBe(stem);
    expect(downloadStem('archive', 'item/other.mp3')).not.toBe(stem);
  });
});

describe('DownloadManager', () => {
  let db: NodeDb;
  let calls: Call[];
  let network: NetworkStatus;
  let settings: DownloadSettings;
  let now: number;
  let removed: string[];
  let scheduled: (() => void)[];
  let sleeps: number[];
  /** When set, sleeps wait here until a test releases them. */
  let heldSleeps: (() => void)[] | null;
  let tracks: Track[];
  let libraryChanges: number;
  let mayRun: boolean;
  let onDownloadStart: () => void;

  const provider: SourceProvider = {
    id: 'archive',
    capabilities: ['download'],
    search: async () => ({ tracks: [], albums: [], artists: [], playlists: [] }),
    resolveStream: async () => ({ url: 'https://example.org/x.mp3', mime: 'audio/mpeg' }),
    download: (ref, dest, progress, options) =>
      new Promise<LocalFile>((resolve, reject) => {
        calls.push({ ref, dest, options, progress, resolve, reject });
        onDownloadStart();
        options.signal?.addEventListener('abort', () => reject(abortError()));
      }),
  };

  const files: FileOps = {
    size: () => null,
    remove: (uri) => {
      removed.push(uri);
    },
    md5: async () => '',
    ensureDir: () => undefined,
  };

  const createManager = () =>
    new DownloadManager({
      db,
      provider: (id) => (id === 'archive' ? provider : undefined),
      files,
      dir: DIR,
      network: async () => network,
      settings: () => settings,
      now: () => now,
      onChange: () => undefined,
      onProgress: () => undefined,
      onLibraryChange: () => {
        libraryChanges += 1;
      },
      schedule: (run) => {
        scheduled.push(run);
      },
      sleep: (ms) => {
        sleeps.push(ms);
        const held = heldSleeps;
        if (!held) return Promise.resolve();
        return new Promise<void>((resolve) => {
          held.push(resolve);
        });
      },
      mayRun: () => mayRun,
    });

  const statuses = async () =>
    (
      await db.getAll<{ track_id: number; status: string }>(
        'SELECT track_id, status FROM downloads ORDER BY track_id',
      )
    ).map((r) => `${r.track_id}:${r.status}`);

  /** Lets pending promise chains (database writes, the next pump) run to completion. */
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  const complete = async (call: Call, bytes = 1000) => {
    call.resolve({
      uri: `${call.dest}.mp3`,
      bytes,
      format: 'mp3',
      verified: true,
    });
    await settle();
  };

  beforeEach(async () => {
    db = openNodeDb();
    await migrate(db, MIGRATIONS);
    await db.run(
      `INSERT INTO tracks (provider, provider_ref, title, title_norm, local_path)
       VALUES ('local', '1', 'Local song', 'local song', 'content://media/1')`,
    );
    tracks = await storeTracks(db, [remote(1), remote(2), remote(3)], 1);
    calls = [];
    network = WIFI;
    settings = { ...DEFAULT_DOWNLOAD_SETTINGS };
    now = 1_000;
    removed = [];
    scheduled = [];
    sleeps = [];
    heldSleeps = null;
    libraryChanges = 0;
    mayRun = true;
    onDownloadStart = () => undefined;
  });
  afterEach(() => db.close());

  const ids = () => tracks.map((t) => t.id);

  /**
   * The next `times` writes whose SQL starts with `prefix` fail as on the device when SQLite
   * cannot get the write lock (SQLITE_BUSY), in or outside a transaction.
   */
  const failWrites = (prefix: string, times: number) => {
    let left = times;
    const check = (sql: string) => {
      if (left === 0 || !sql.trimStart().startsWith(prefix)) return;
      left -= 1;
      throw Object.assign(new Error('Error code 5: database is locked'), {
        code: 'ERR_INTERNAL_SQLITE_ERROR',
      });
    };
    const run = db.run.bind(db);
    db.run = async (sql, params) => {
      check(sql);
      return run(sql, params);
    };
    const transaction = db.transaction.bind(db);
    db.transaction = <T>(fn: (tx: Db) => Promise<T>) =>
      transaction((tx) =>
        fn({
          ...tx,
          run: async (sql, params) => {
            check(sql);
            return tx.run(sql, params);
          },
        }),
      );
  };

  const START_WRITE = 'UPDATE downloads SET status = ?, error = ?, updated_at';
  const END_WRITE = 'UPDATE downloads SET status = ?, error = ?, bytes_done';
  const ATTEMPTS = STATE_WRITE_BACKOFF_MS.length + 1;

  it('queues remote tracks only and runs two at a time', async () => {
    const manager = createManager();
    const result = await manager.enqueue([1, ...ids()]);
    expect(result).toEqual({ added: 3, skipped: 1 });
    expect(await statuses()).toEqual([
      `${ids()[0]}:downloading`,
      `${ids()[1]}:downloading`,
      `${ids()[2]}:queued`,
    ]);
    expect(calls.map((c) => c.dest)).toEqual([
      `${DIR}${downloadStem('archive', 'item-1/track 1.mp3')}`,
      `${DIR}${downloadStem('archive', 'item-2/track 2.mp3')}`,
    ]);
    expect(calls[0]?.options).toMatchObject({ format: 'mp3', resume: false });
  });

  it('completes: sets the local file, starts the next and refuses a second enqueue', async () => {
    const manager = createManager();
    await manager.enqueue(ids());
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first, 4321);
    const [track] = await getTracks(db, [ids()[0] ?? 0]);
    expect(track?.localPath).toBe(`${first.dest}.mp3`);
    expect(libraryChanges).toBe(1);
    expect(await statuses()).toEqual([
      `${ids()[0]}:completed`,
      `${ids()[1]}:downloading`,
      `${ids()[2]}:downloading`,
    ]);
    expect(await manager.storageUsed()).toBe(4321);
    expect(await manager.enqueue([ids()[0] ?? 0])).toEqual({ added: 0, skipped: 1 });
  });

  it('removes completed downloads whose file is gone and keeps the rest', async () => {
    const manager = createManager();
    await manager.enqueue(ids());
    const [first, second] = calls;
    if (!first || !second) throw new Error('no call');
    await complete(first, 1000);
    await complete(second, 2000);
    // As after an Auto Backup restore: the database is back, only the second file exists.
    const kept = `${second.dest}.mp3`;
    const size = jest
      .spyOn(files, 'size')
      .mockImplementation((uri) => (uri === kept ? 2000 : null));
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      libraryChanges = 0;
      expect(await createManager().dropMissingFiles()).toBe(1);
      expect(await statuses()).toEqual([`${ids()[1]}:completed`, `${ids()[2]}:downloading`]);
      const [gone, still] = await getTracks(db, [ids()[0] ?? 0, ids()[1] ?? 0]);
      expect(gone?.localPath).toBeNull();
      expect(still?.localPath).toBe(kept);
      expect(await manager.storageUsed()).toBe(2000);
      expect(libraryChanges).toBe(1);
      // Nothing missing: no change and no library refresh.
      expect(await createManager().dropMissingFiles()).toBe(0);
      expect(libraryChanges).toBe(1);
      // The track can be downloaded again.
      expect(await manager.enqueue([ids()[0] ?? 0])).toEqual({ added: 1, skipped: 0 });
    } finally {
      size.mockRestore();
      info.mockRestore();
    }
  });

  it('drops a completed row without a local path, and leaves unfinished rows alone', async () => {
    const manager = createManager();
    await manager.enqueue(ids());
    const [first, second] = calls;
    if (!first || !second) throw new Error('no call');
    await complete(first, 1000);
    await db.run('UPDATE tracks SET local_path = NULL WHERE id = ?', [ids()[0] ?? 0]);
    // The second transfer is interrupted: a paused row whose partial file is gone stays.
    mayRun = false;
    await manager.pauseAll();
    await settle();
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      expect(await createManager().dropMissingFiles()).toBe(1);
    } finally {
      info.mockRestore();
    }
    const rows = await statuses();
    expect(rows).not.toContain(`${ids()[0]}:completed`);
    expect(rows).toContain(`${ids()[1]}:paused`);
  });

  it('keeps a download whose file check throws', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first, 1000);
    const size = jest.spyOn(files, 'size').mockImplementation(() => {
      throw new Error('bad uri');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(await createManager().dropMissingFiles()).toBe(0);
      expect(await statuses()).toEqual([`${ids()[0]}:completed`]);
    } finally {
      size.mockRestore();
      warn.mockRestore();
    }
  });

  it('start() pauses rows left downloading but not a transfer this process runs', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    // A row another process left downloading.
    await db.run(
      `INSERT INTO downloads (track_id, status, format, file_name, created_at, updated_at)
       VALUES (?, 'downloading', 'mp3', 'leftover', 1, 1)`,
      [ids()[1] ?? 0],
    );
    mayRun = false;
    await manager.start();
    expect(await statuses()).toEqual([`${ids()[0]}:downloading`, `${ids()[1]}:paused`]);
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first, 1000);
    expect(await statuses()).toEqual([`${ids()[0]}:completed`, `${ids()[1]}:paused`]);
    const [track] = await getTracks(db, [ids()[0] ?? 0]);
    expect(track?.localPath).toBe(`${first.dest}.mp3`);
  });

  it('fails with a code, and retries back through the queue', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    calls[0]?.reject(new NotFoundError());
    await settle();
    expect(await db.getAll('SELECT status, error FROM downloads')).toEqual([
      { status: 'failed', error: 'notFound' },
    ]);
    await manager.retry(ids()[0] ?? 0);
    expect(await statuses()).toEqual([`${ids()[0]}:downloading`]);
    expect(calls).toHaveLength(2);
  });

  it('deletes the file and fails on an MD5 mismatch', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    calls[0]?.reject(new IntegrityError());
    await settle();
    expect(await db.getAll('SELECT status, error, bytes_done FROM downloads')).toEqual([
      { status: 'failed', error: 'integrity', bytes_done: 0 },
    ]);
    const stem = downloadStem('archive', 'item-1/track 1.mp3');
    expect(removed).toEqual([`${DIR}${stem}.mp3`, `${DIR}${stem}.flac`, `${DIR}${stem}.ogg`]);
  });

  it('waits for Wi-Fi when Wi-Fi only is on, and pauses on mobile data', async () => {
    network = MOBILE;
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    expect(calls).toHaveLength(0);
    expect(await statuses()).toEqual([`${ids()[0]}:queued`]);

    network = WIFI;
    await manager.onNetworkChange(WIFI);
    expect(calls).toHaveLength(1);
    calls[0]?.progress({ bytesDone: 500, bytesTotal: 1000 });

    network = MOBILE;
    await manager.onNetworkChange(MOBILE);
    expect(await db.getAll('SELECT status, bytes_done, bytes_total FROM downloads')).toEqual([
      { status: 'paused', bytes_done: 500, bytes_total: 1000 },
    ]);

    network = WIFI;
    await manager.onNetworkChange(WIFI);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.options.resume).toBe(true);
  });

  it('keeps downloads queued while offline and starts them when the network returns', async () => {
    network = OFFLINE;
    settings = { ...settings, wifiOnly: false };
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    expect(calls).toHaveLength(0);
    network = MOBILE;
    await manager.onNetworkChange(MOBILE);
    expect(calls).toHaveLength(1);
  });

  it('downloads on mobile data when Wi-Fi only is off', async () => {
    network = MOBILE;
    settings = { ...settings, wifiOnly: false };
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    expect(calls).toHaveLength(1);
  });

  it('resumes a download that was running when the app stopped', async () => {
    const before = createManager();
    await before.enqueue([ids()[0] ?? 0]);
    calls[0]?.progress({ bytesDone: 700, bytesTotal: 2000 });
    await settle();
    // The app is killed: the row stays 'downloading' and the old manager is gone.
    calls = [];

    const after = createManager();
    await after.start();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options.resume).toBe(true);
    expect(calls[0]?.dest).toBe(`${DIR}${downloadStem('archive', 'item-1/track 1.mp3')}`);
    const call = calls[0];
    if (!call) throw new Error('no call');
    await complete(call, 2000);
    expect(await statuses()).toEqual([`${ids()[0]}:completed`]);
  });

  it('passes what is left of the storage limit and fails a download that exceeds it', async () => {
    settings = { ...settings, limitBytes: 10_000 };
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first, 9_000);

    await manager.enqueue([ids()[1] ?? 0]);
    expect(calls[1]?.options.maxBytes).toBe(1_000);
    calls[1]?.reject(new StorageLimitError(5_000, 1_000));
    await settle();
    expect(await db.getAll('SELECT status, error FROM downloads ORDER BY track_id')).toEqual([
      { status: 'completed', error: null },
      { status: 'failed', error: 'storageLimit' },
    ]);
  });

  it('fails before transferring when completed downloads already fill the limit', async () => {
    settings = { ...settings, limitBytes: 1_000 };
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first, 1_000);
    await manager.enqueue([ids()[1] ?? 0]);
    await settle();
    expect(calls).toHaveLength(1);
    expect(await db.getAll('SELECT error FROM downloads WHERE status = ?', ['failed'])).toEqual([
      { error: 'storageLimit' },
    ]);
  });

  it('pauses on a dropped connection and tries again after the hold or a network change', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    calls[0]?.progress({ bytesDone: 100, bytesTotal: 1000 });
    calls[0]?.reject(new NetworkError('Download interrupted'));
    await settle();
    expect(await statuses()).toEqual([`${ids()[0]}:paused`]);
    expect(calls).toHaveLength(1);

    now += RECONNECT_HOLD_MS;
    scheduled.forEach((run) => run());
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.options.resume).toBe(true);
  });

  it('fails after three transient failures in a row (5xx, 429, dropped connection)', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    const failures = [
      new NetworkError('Service unavailable', 503),
      new RateLimitError(null),
      new NetworkError('Download interrupted'),
    ];
    for (const [n, error] of failures.entries()) {
      calls[n]?.reject(error);
      await settle();
      if (n < failures.length - 1) {
        expect(await statuses()).toEqual([`${ids()[0]}:paused`]);
        now += RECONNECT_HOLD_MS;
        scheduled.forEach((run) => run());
        await settle();
      }
    }
    expect(calls).toHaveLength(3);
    expect(await db.getAll('SELECT status, error FROM downloads')).toEqual([
      { status: 'failed', error: 'network' },
    ]);
  });

  it('fails at once on an HTTP error that will not go away', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    calls[0]?.reject(new InvalidResponseError('Unexpected HTTP status', 403));
    await settle();
    expect(await db.getAll('SELECT status, error FROM downloads')).toEqual([
      { status: 'failed', error: 'invalidResponse' },
    ]);
  });

  it('cancels a running download and deletes its partial file', async () => {
    const manager = createManager();
    await manager.enqueue(ids());
    await manager.cancel(ids()[0] ?? 0);
    expect(await statuses()).toEqual([`${ids()[1]}:downloading`, `${ids()[2]}:downloading`]);
    expect(removed).toHaveLength(3);
    expect(removed[0]).toContain(downloadStem('archive', 'item-1/track 1.mp3'));
  });

  it('removes completed downloads: the file goes and the track streams again', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0]);
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first);
    await manager.enqueue([ids()[1] ?? 0]);

    await manager.removeAll();
    expect(await statuses()).toEqual([]);
    expect(removed).toContain(`${first.dest}.mp3`);
    const [track] = await getTracks(db, [ids()[0] ?? 0]);
    expect(track?.localPath).toBeNull();
  });

  it('starts nothing while it may not run (backgrounded without the keep-alive)', async () => {
    mayRun = false;
    const manager = createManager();
    await manager.enqueue(ids());
    expect(calls).toHaveLength(0);
    expect(await statuses()).toEqual(ids().map((id) => `${id}:queued`));

    mayRun = true;
    await manager.pump();
    expect(calls).toHaveLength(2);
  });

  it('pauseAll keeps partial files and resumes them on the next pump', async () => {
    const manager = createManager();
    await manager.enqueue(ids());
    calls[0]?.progress({ bytesDone: 400, bytesTotal: 1000 });
    mayRun = false;
    await manager.pauseAll();
    await settle();
    expect(await db.getAll('SELECT status, bytes_done FROM downloads ORDER BY track_id')).toEqual([
      { status: 'paused', bytes_done: 400 },
      { status: 'paused', bytes_done: 0 },
      { status: 'queued', bytes_done: 0 },
    ]);
    expect(removed).toEqual([]);
    const [track] = await getTracks(db, [ids()[0] ?? 0]);
    expect(track?.localPath).toBeNull();

    mayRun = true;
    await manager.pump();
    expect(calls).toHaveLength(4);
    expect(calls[2]?.options).toMatchObject({ resume: true });
    expect(await statuses()).toEqual([
      `${ids()[0]}:downloading`,
      `${ids()[1]}:downloading`,
      `${ids()[2]}:queued`,
    ]);
  });

  it('a transfer verified just before a cancel or pause stays a consistent completed download', async () => {
    const manager = createManager();
    await manager.enqueue([ids()[0] ?? 0, ids()[1] ?? 0]);
    const [first, second] = calls;
    if (!first || !second) throw new Error('no calls');
    const file = (call: Call): LocalFile => ({
      uri: `${call.dest}.mp3`,
      bytes: 1000,
      format: 'mp3',
      verified: true,
    });

    first.resolve(file(first));
    await manager.cancel(ids()[0] ?? 0);
    second.resolve(file(second));
    await manager.pauseAll();
    await settle();

    expect(await statuses()).toEqual([`${ids()[0]}:completed`, `${ids()[1]}:completed`]);
    const stored = await getTracks(db, [ids()[0] ?? 0, ids()[1] ?? 0]);
    expect(stored.map((t) => t.localPath)).toEqual([file(first).uri, file(second).uri]);
    expect(removed).toEqual([]);
  });

  it('a pump in flight stops starting transfers once it may no longer run', async () => {
    const manager = createManager();
    onDownloadStart = () => {
      mayRun = false;
    };
    await manager.enqueue(ids());
    expect(calls).toHaveLength(1);
    expect(await statuses()).toEqual([
      `${ids()[0]}:downloading`,
      `${ids()[1]}:queued`,
      `${ids()[2]}:queued`,
    ]);
  });
  it('retries a status write that hits SQLITE_BUSY, with backoff, and the transfer runs', async () => {
    failWrites(START_WRITE, 2);
    const [id] = ids();
    const manager = createManager();
    await manager.enqueue([id ?? 0]);
    await settle();
    expect(sleeps).toEqual([250, 1_000]);
    expect(await statuses()).toEqual([`${id}:downloading`]);
    const [call] = calls;
    if (!call) throw new Error('no call');
    await complete(call);
    expect(await statuses()).toEqual([`${id}:completed`]);
  });

  it('a start write that fails every attempt frees the slot, keeps the row queued and starts it later', async () => {
    // A slot that stayed taken stopped every later download until the app restarted (1.1.0).
    failWrites(START_WRITE, ATTEMPTS);
    const [first, second, third] = ids();
    const manager = createManager();
    await manager.enqueue(ids());
    await settle();
    expect(sleeps).toEqual([...STATE_WRITE_BACKOFF_MS]);
    expect(calls.map((c) => c.ref)).toEqual(['item-2/track 2.mp3', 'item-3/track 3.mp3']);
    expect(await statuses()).toEqual([
      `${first}:queued`,
      `${second}:downloading`,
      `${third}:downloading`,
    ]);

    await complete(calls[0] ?? (undefined as never));
    expect(calls).toHaveLength(2);
    now += RECONNECT_HOLD_MS;
    for (const next of scheduled.splice(0)) next();
    await settle();
    expect(calls.map((c) => c.ref)).toContain('item-1/track 1.mp3');
    for (const call of calls.slice(1)) await complete(call);
    expect(await statuses()).toEqual(ids().map((id) => `${id}:completed`));
  });

  it('an end-state write that fails every attempt never leaves the row downloading', async () => {
    const [first, second, third] = ids();
    const manager = createManager();
    await manager.enqueue(ids());
    await settle();
    // Every attempt fails, and so does the first write again by the pump that follows.
    failWrites(END_WRITE, ATTEMPTS + 1);
    calls[0]?.reject(new NotFoundError('gone'));
    await settle();
    // The slot is free (the third track starts) while the row still says downloading.
    expect(calls.map((c) => c.ref)).toContain('item-3/track 3.mp3');
    expect(await statuses()).toContain(`${first}:downloading`);

    for (const next of scheduled.splice(0)) next();
    await settle();
    expect(await statuses()).toEqual([
      `${first}:failed`,
      `${second}:downloading`,
      `${third}:downloading`,
    ]);

    // Interrupted transfers whose pause cannot be written end paused too.
    mayRun = false;
    failWrites(END_WRITE, 2 * ATTEMPTS);
    await manager.pauseAll();
    await settle();
    for (const next of scheduled.splice(0)) next();
    await settle();
    expect(await statuses()).toEqual([`${first}:failed`, `${second}:paused`, `${third}:paused`]);
  });

  it('keeps writing an unsettled end state again until it succeeds', async () => {
    const [first] = ids();
    const manager = createManager();
    await manager.enqueue([first ?? 0]);
    await settle();
    // Every attempt, the pump that follows and the next two scheduled pumps fail.
    failWrites(END_WRITE, ATTEMPTS + 3);
    calls[0]?.reject(new NotFoundError('gone'));
    await settle();
    for (let round = 0; round < 2; round += 1) {
      expect(scheduled).toHaveLength(1);
      for (const next of scheduled.splice(0)) next();
      await settle();
      expect(await statuses()).toEqual([`${first}:downloading`]);
    }
    for (const next of scheduled.splice(0)) next();
    await settle();
    expect(await statuses()).toEqual([`${first}:failed`]);
    expect(scheduled).toHaveLength(0);
  });

  it('a cancel during the start backoff stops the download before its transfer', async () => {
    heldSleeps = [];
    failWrites(START_WRITE, 1);
    const [id] = ids();
    const manager = createManager();
    const enqueued = manager.enqueue([id ?? 0]);
    await settle();
    expect(sleeps).toEqual([250]);
    const cancelled = manager.cancel(id ?? 0);
    await settle();
    for (const release of heldSleeps.splice(0)) release();
    await Promise.all([enqueued, cancelled]);
    await settle();
    expect(calls).toHaveLength(0);
    expect(await statuses()).toEqual([]);
  });

  it('a pause during the start backoff leaves the download paused, not transferring', async () => {
    heldSleeps = [];
    failWrites(START_WRITE, 1);
    const [id] = ids();
    const manager = createManager();
    const enqueued = manager.enqueue([id ?? 0]);
    await settle();
    mayRun = false;
    const paused = manager.pauseAll();
    await settle();
    for (const release of heldSleeps.splice(0)) release();
    await Promise.all([enqueued, paused]);
    await settle();
    expect(calls).toHaveLength(0);
    expect(await statuses()).toEqual([`${id}:paused`]);
  });

  it('a verified file whose completion cannot be written is recorded later, not failed', async () => {
    const [id] = ids();
    const manager = createManager();
    await manager.enqueue([id ?? 0]);
    await settle();
    failWrites('UPDATE downloads SET status = ?, format = ?', ATTEMPTS + 1);
    await complete(calls[0] ?? (undefined as never));
    expect(await statuses()).toEqual([`${id}:downloading`]);
    expect(libraryChanges).toBe(0);
    for (const next of scheduled.splice(0)) next();
    await settle();
    expect(await statuses()).toEqual([`${id}:completed`]);
    expect(libraryChanges).toBe(1);
    const [track] = await getTracks(db, [id ?? 0]);
    expect(track?.localPath).toMatch(/\.mp3$/);
  });

  it('a cancel drops an unsettled end state', async () => {
    const [id] = ids();
    const manager = createManager();
    await manager.enqueue([id ?? 0]);
    await settle();
    failWrites(END_WRITE, ATTEMPTS + 1);
    calls[0]?.reject(new NotFoundError('gone'));
    await settle();
    await manager.cancel(id ?? 0);
    for (const next of scheduled.splice(0)) next();
    await settle();
    expect(await statuses()).toEqual([]);
    expect(scheduled).toHaveLength(0);
  });

  it('retries the completion transaction when it hits SQLITE_BUSY', async () => {
    const [id] = ids();
    const manager = createManager();
    await manager.enqueue([id ?? 0]);
    await settle();
    failWrites('UPDATE tracks SET local_path', 1);
    await complete(calls[0] ?? (undefined as never));
    expect(sleeps).toEqual([250]);
    expect(await statuses()).toEqual([`${id}:completed`]);
    const [track] = await getTracks(db, [id ?? 0]);
    expect(track?.localPath).toMatch(/\.mp3$/);
  });

  it('cancelAll cancels queued, paused and running downloads; completed and failed ones stay', async () => {
    const more = await storeTracks(db, [remote(4), remote(5), remote(6)], 1);
    const [t1, t2, t3] = ids();
    const [t4, t5, t6] = more.map((t) => t.id);
    const manager = createManager();
    await manager.enqueue([t1 ?? 0]);
    const first = calls[0];
    if (!first) throw new Error('no call');
    await complete(first);
    await manager.enqueue([t2 ?? 0]);
    calls[1]?.reject(new NotFoundError());
    await settle();
    await manager.enqueue([t3 ?? 0, t4 ?? 0]);
    mayRun = false;
    await manager.pauseAll();
    await settle();
    await manager.enqueue([t5 ?? 0, t6 ?? 0]);
    mayRun = true;
    await manager.pump();
    expect(await statuses()).toEqual([
      `${t1}:completed`,
      `${t2}:failed`,
      `${t3}:downloading`,
      `${t4}:downloading`,
      `${t5}:queued`,
      `${t6}:queued`,
    ]);

    const before = calls.length;
    await manager.cancelAll();
    await settle();
    expect(await statuses()).toEqual([`${t1}:completed`, `${t2}:failed`]);
    expect(calls).toHaveLength(before);
    const partials = (n: number) =>
      removed.filter((uri) => uri.includes(downloadStem('archive', `item-${n}/track ${n}.mp3`)));
    expect(partials(3)).toHaveLength(3);
    expect(partials(5)).toHaveLength(3);
  });
});
