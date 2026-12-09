import type {
  KeepAliveNotification,
  KeepAliveStartOptions,
  KeepAliveStartResult,
  KeepAliveStateEvent,
} from '../../modules/download-keepalive';

import type { DownloadStatus } from './machine';

/** Notification updates are sent at most this often: a notification that is re-posted while it is
 * being tapped can drop the tap on its Cancel action. */
export const UPDATE_INTERVAL_MS = 2500;
/** The foreground service (Android 7-13) waits this long for the network, then stops; the next
 * app open starts it again. A job (Android 14+) waits for its network constraint by itself. */
export const SERVICE_WAIT_LIMIT_MS = 10 * 60_000;

/** off: nothing keeps the process alive; pending: started or rescheduled, not running yet;
 * running: the job or service is active. */
export type KeepAliveMode = 'off' | 'pending' | 'running';

export interface WorkSummary {
  /** Queued, paused and running downloads. */
  unfinished: number;
  /** The network allows downloads now (online, and unmetered when Wi-Fi only is on). */
  gateOpen: boolean;
  wifiOnly: boolean;
  /** The download the notification follows, if one is transferring. */
  current: { title: string; bytesDone: number; bytesTotal: number | null } | null;
  /** Bytes still to download, when every unfinished size is known. */
  remainingBytes: number | null;
}

export const NO_WORK: WorkSummary = {
  unfinished: 0,
  gateOpen: false,
  wifiOnly: true,
  current: null,
  remainingBytes: null,
};

export interface SummaryRow {
  status: DownloadStatus;
  title: string;
  bytesDone: number;
  bytesTotal: number | null;
}

const UNFINISHED: readonly DownloadStatus[] = ['queued', 'paused', 'downloading'];

export function summarize(
  rows: readonly SummaryRow[],
  network: { gateOpen: boolean; wifiOnly: boolean },
): WorkSummary {
  const unfinished = rows.filter((row) => UNFINISHED.includes(row.status));
  const running = unfinished.find((row) => row.status === 'downloading');
  let remainingBytes: number | null = 0;
  for (const row of unfinished) {
    if (row.bytesTotal === null || remainingBytes === null) {
      remainingBytes = null;
      continue;
    }
    remainingBytes += Math.max(0, row.bytesTotal - row.bytesDone);
  }
  return {
    unfinished: unfinished.length,
    gateOpen: network.gateOpen,
    wifiOnly: network.wifiOnly,
    current: running
      ? { title: running.title, bytesDone: running.bytesDone, bytesTotal: running.bytesTotal }
      : null,
    remainingBytes: unfinished.length > 0 ? remainingBytes : null,
  };
}

/** Translated texts of the notification. */
export interface KeepAliveStrings {
  channel: string;
  title: (count: number) => string;
  waitingForWifi: string;
  waitingForNetwork: string;
  starting: string;
  cancel: string;
}

export function notificationFor(
  summary: WorkSummary,
  strings: KeepAliveStrings,
): KeepAliveNotification {
  const { current } = summary;
  let text = strings.starting;
  if (current) text = current.title;
  else if (!summary.gateOpen) {
    text = summary.wifiOnly ? strings.waitingForWifi : strings.waitingForNetwork;
  }
  const progress =
    current && current.bytesTotal && current.bytesTotal > 0
      ? Math.min(100, Math.floor((current.bytesDone / current.bytesTotal) * 100))
      : null;
  return {
    channelName: strings.channel,
    title: strings.title(summary.unfinished),
    text,
    progress,
    cancelLabel: strings.cancel,
  };
}

export interface KeepAliveNative {
  start(options: KeepAliveStartOptions): KeepAliveStartResult;
  update(content: KeepAliveNotification): void;
  stop(): void;
}

/** What the controller asks of the download manager, which stays the owner of transfers. */
export interface KeepAliveDownloads {
  /** Interrupt running transfers; they become paused and keep their partial files. */
  pauseAll(): Promise<void>;
  /** Cancel every unfinished download, deleting partial files. */
  cancelAll(): Promise<void>;
  /** Start what may run now. */
  pump(): Promise<void>;
}

export interface KeepAliveDeps {
  native: KeepAliveNative;
  downloads: KeepAliveDownloads;
  strings: () => KeepAliveStrings;
  now: () => number;
  /** setTimeout; tests pass a fake. */
  schedule: (run: () => void, ms: number) => void;
  /** Errors of the download calls it makes; they must not stop the controller. */
  onError: (error: unknown) => void;
}

/**
 * Decides when the native keep-alive (a user-initiated job or a dataSync foreground service)
 * starts, updates and stops, and turns its state changes into download manager calls.
 *
 * - Starts only while the app is visible and downloads are unfinished: Android refuses either
 *   mechanism from the background, so a restart resumes on the next app open.
 * - Stops when nothing is unfinished.
 * - A stop by the system pauses running transfers cleanly; a rescheduled job resumes them when it
 *   runs again. Cancel in the notification cancels every unfinished download; the keep-alive
 *   holds the process until that is done and is not restarted meanwhile.
 * - The manager may start transfers only while the app is visible or the keep-alive runs.
 */
export class KeepAliveController {
  readonly #deps: KeepAliveDeps;
  #mode: KeepAliveMode = 'off';
  #kind: 'job' | 'service' | null = null;
  #visible: boolean;
  #summary: WorkSummary = NO_WORK;
  /** Network rule the job was scheduled with. */
  #startedWifiOnly: boolean | null = null;
  /** Android refused to start; not tried again until the app is opened again. */
  #refused = false;
  #lastUpdate = Number.NEGATIVE_INFINITY;
  #lastContent = '';
  #updateScheduled = false;
  #waitingSince: number | null = null;
  /** Cancel was tapped: no restart until the downloads are cancelled. */
  #cancelling = false;

  constructor(deps: KeepAliveDeps, visible: boolean) {
    this.#deps = deps;
    this.#visible = visible;
  }

  get mode(): KeepAliveMode {
    return this.#mode;
  }

  /** The download manager may start transfers. */
  mayRun(): boolean {
    return this.#visible || this.#mode === 'running';
  }

  setVisible(visible: boolean): void {
    const opened = visible && !this.#visible;
    this.#visible = visible;
    if (!opened) return;
    this.#refused = false;
    // A rescheduled job that never ran again: scheduling it again is harmless and recovers it.
    if (this.#mode === 'pending' && this.#kind === 'job' && this.#summary.unfinished > 0) {
      this.#start();
    } else {
      this.#reconcile();
    }
    this.#call(this.#deps.downloads.pump());
  }

  /** The download rows, progress, network or settings changed. */
  onWork(summary: WorkSummary): void {
    this.#summary = summary;
    this.#reconcile();
  }

  onNative(event: KeepAliveStateEvent): void {
    if (event.state === 'running') {
      if (this.#mode === 'off') return;
      this.#mode = 'running';
      this.#waitingSince = null;
      this.#push();
      this.#call(this.#deps.downloads.pump());
      this.#reconcile();
      return;
    }
    if (event.state === 'cancel') {
      if (this.#cancelling) return;
      this.#cancelling = true;
      this.#call(this.#deps.downloads.cancelAll(), () => {
        this.#cancelling = false;
        this.#reconcile();
      });
      return;
    }
    switch (event.reason) {
      case 'app':
        return;
      case 'refused':
        this.#reset();
        this.#refused = true;
        return;
      case 'system':
      case 'timeout':
        if (event.rescheduled && this.#kind === 'job') this.#mode = 'pending';
        else this.#reset();
        this.#call(this.#deps.downloads.pauseAll());
        return;
    }
  }

  #reconcile(): void {
    const summary = this.#summary;
    if (summary.unfinished === 0) {
      if (this.#mode !== 'off') this.#stop();
      return;
    }
    if (this.#cancelling) return;
    if (this.#mode === 'off') {
      if (this.#visible && !this.#refused) this.#start();
      return;
    }
    if (this.#kind === 'job' && this.#startedWifiOnly !== summary.wifiOnly) {
      if (!this.#visible) return;
      this.#stop();
      this.#start();
      return;
    }
    if (this.#kind === 'service' && this.#mode === 'running') this.#checkWaiting();
    this.#push();
  }

  #start(): void {
    const summary = this.#summary;
    const content = notificationFor(summary, this.#deps.strings());
    let result: KeepAliveStartResult = 'refused';
    try {
      result = this.#deps.native.start({
        wifiOnly: summary.wifiOnly,
        estimatedBytes: summary.remainingBytes,
        content,
      });
    } catch (error) {
      this.#deps.onError(error);
    }
    if (result === 'refused') {
      this.#reset();
      this.#refused = true;
      return;
    }
    this.#mode = 'pending';
    this.#kind = result;
    this.#startedWifiOnly = summary.wifiOnly;
    this.#lastContent = JSON.stringify(content);
    this.#lastUpdate = this.#deps.now();
  }

  #stop(): void {
    this.#reset();
    try {
      this.#deps.native.stop();
    } catch (error) {
      this.#deps.onError(error);
    }
  }

  #reset(): void {
    this.#mode = 'off';
    this.#kind = null;
    this.#startedWifiOnly = null;
    this.#waitingSince = null;
    this.#lastContent = '';
  }

  /** The service holds the process while the gate is closed only for a while. */
  #checkWaiting(): void {
    if (this.#summary.gateOpen) {
      this.#waitingSince = null;
      return;
    }
    const now = this.#deps.now();
    if (this.#waitingSince === null) {
      this.#waitingSince = now;
      this.#deps.schedule(() => this.#reconcile(), SERVICE_WAIT_LIMIT_MS);
      return;
    }
    if (now - this.#waitingSince >= SERVICE_WAIT_LIMIT_MS) this.#stop();
  }

  /** Sends the notification content when it changed, at most once per UPDATE_INTERVAL_MS (the
   * start counts as an update: the native side posts the content it was started with). */
  #push(): void {
    if (this.#mode === 'off') return;
    const content = notificationFor(this.#summary, this.#deps.strings());
    const key = JSON.stringify(content);
    if (key === this.#lastContent) return;
    const wait = this.#lastUpdate + UPDATE_INTERVAL_MS - this.#deps.now();
    if (wait > 0) {
      if (this.#updateScheduled) return;
      this.#updateScheduled = true;
      this.#deps.schedule(() => {
        this.#updateScheduled = false;
        this.#push();
      }, wait);
      return;
    }
    this.#lastContent = key;
    this.#lastUpdate = this.#deps.now();
    try {
      this.#deps.native.update(content);
    } catch (error) {
      this.#deps.onError(error);
    }
  }

  #call(promise: Promise<void>, settled?: () => void): void {
    promise.catch(this.#deps.onError).finally(() => settled?.());
  }
}
