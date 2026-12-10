import { NativeModule, requireNativeModule } from 'expo';

import type {
  KeepAliveNotification,
  KeepAliveStartOptions,
  KeepAliveStartResult,
  KeepAliveStateEvent,
} from './DownloadKeepAlive.types';

interface DownloadKeepAliveEvents {
  onKeepAliveState(event: KeepAliveStateEvent): void;
  [event: string]: (event: KeepAliveStateEvent) => void;
}

declare class DownloadKeepAliveModule extends NativeModule<DownloadKeepAliveEvents> {
  start(options: KeepAliveStartOptions): KeepAliveStartResult;
  update(content: KeepAliveNotification): void;
  stop(): void;
  delay(ms: number): Promise<void>;
}

export default requireNativeModule<DownloadKeepAliveModule>('DownloadKeepAlive');
