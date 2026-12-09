import DownloadKeepAliveModule from './src/DownloadKeepAliveModule';
import type {
  KeepAliveNotification,
  KeepAliveStartOptions,
  KeepAliveStartResult,
  KeepAliveStateEvent,
  KeepAliveStopReason,
} from './src/DownloadKeepAlive.types';

export type {
  KeepAliveNotification,
  KeepAliveStartOptions,
  KeepAliveStartResult,
  KeepAliveStateEvent,
  KeepAliveStopReason,
};

/**
 * Keeps the process alive while downloads run and posts the progress notification. Call only
 * while the app is visible: Android refuses to start either mechanism from the background.
 */
export function startKeepAlive(options: KeepAliveStartOptions): KeepAliveStartResult {
  return DownloadKeepAliveModule.start(options);
}

export function updateKeepAlive(content: KeepAliveNotification): void {
  DownloadKeepAliveModule.update(content);
}

export function stopKeepAlive(): void {
  DownloadKeepAliveModule.stop();
}

export function onKeepAliveState(listener: (event: KeepAliveStateEvent) => void): () => void {
  const subscription = DownloadKeepAliveModule.addListener('onKeepAliveState', listener);
  return () => subscription.remove();
}
