/** What the download notification shows; every string comes from t(). */
export interface KeepAliveNotification {
  channelName: string;
  title: string;
  text: string;
  /** 0-100, or null for an indeterminate bar. */
  progress: number | null;
  cancelLabel: string;
}

export interface KeepAliveStartOptions {
  wifiOnly: boolean;
  /** Bytes still to download, when known (a hint for JobScheduler). */
  estimatedBytes: number | null;
  content: KeepAliveNotification;
}

/** job: a user-initiated data transfer job (Android 14+); service: a dataSync foreground
 * service (Android 7-13); refused: Android did not allow it now. */
export type KeepAliveStartResult = 'job' | 'service' | 'refused';

/**
 * app: JavaScript stopped it; system: the system stopped it (a job is then rescheduled and
 * reports "running" again); timeout: the dataSync time limit; refused: startForeground was
 * refused after the service was started.
 */
export type KeepAliveStopReason = 'app' | 'system' | 'timeout' | 'refused';

/** cancel: Cancel was tapped in the notification; the keep-alive holds the process until
 * JavaScript has cancelled the downloads and stops it. */
export type KeepAliveStateEvent =
  | { state: 'running'; reason: null; rescheduled: false }
  | { state: 'cancel'; reason: null; rescheduled: false }
  | { state: 'stopped'; reason: KeepAliveStopReason; rescheduled: boolean };
