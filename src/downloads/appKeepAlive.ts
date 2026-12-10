import { AppState } from 'react-native';

import {
  nativeDelay,
  onKeepAliveState,
  startKeepAlive,
  stopKeepAlive,
  updateKeepAlive,
} from '../../modules/download-keepalive';

import type { AppVisibility, DownloadsKeepAlive } from '@/stores/downloads';

/** The native keep-alive module, as the downloads store uses it. */
export const appKeepAlive: DownloadsKeepAlive = {
  start: startKeepAlive,
  update: updateKeepAlive,
  stop: stopKeepAlive,
  onState: onKeepAliveState,
};

/** A timer that also runs while the app is in the background. */
export const appDelay = nativeDelay;

/** Visible means AppState "active". */
export const appVisibility: AppVisibility = {
  visible: () => AppState.currentState === 'active',
  subscribe(listener) {
    const subscription = AppState.addEventListener('change', (state) => {
      listener(state === 'active');
    });
    return () => subscription.remove();
  },
};
