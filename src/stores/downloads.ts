import { create } from 'zustand';

import type { KeepAliveStateEvent } from '../../modules/download-keepalive';

import type { Db } from '@/db/types';
import {
  KeepAliveController,
  summarize,
  type KeepAliveNative,
  type KeepAliveStrings,
} from '@/downloads/keepAlive';
import {
  DownloadManager,
  gateOpen,
  type DownloadManagerDeps,
  type DownloadRow,
  type EnqueueResult,
} from '@/downloads/manager';
import { i18n } from '@/i18n';
import { getTracks, type Track } from '@/library/queries';

import { rematchUnavailable } from '@/nuclear/playlistImport';

import { useCollectionsStore } from './collections';
import { useLibraryStore } from './library';
import { useNetworkStore } from './network';
import { useSettingsStore } from './settings';

export interface DownloadItem extends DownloadRow {
  track: Track;
}

export interface DownloadProgressState {
  bytesDone: number;
  bytesTotal: number | null;
}

/** The native keep-alive (modules/download-keepalive) and its state events. */
export interface DownloadsKeepAlive extends KeepAliveNative {
  onState(listener: (event: KeepAliveStateEvent) => void): () => void;
}

/** Whether the app is in the foreground (React Native's AppState in the app). */
export interface AppVisibility {
  visible(): boolean;
  subscribe(listener: (visible: boolean) => void): () => void;
}

/** What the store needs from the app: providers and files, faked in tests. Without keepAlive
 * (tests) transfers may start at any time, as in 1.0.0. */
export type DownloadsInitDeps = Pick<DownloadManagerDeps, 'provider' | 'files' | 'dir'> & {
  now?: () => number;
  keepAlive?: DownloadsKeepAlive;
  /**
   * Waits `ms` on a timer that also runs in the background (the native one in the app). Default
   * setTimeout, which React Native pauses while the app is in the background.
   */
  delay?: (ms: number) => Promise<void>;
  visibility?: AppVisibility;
  /** Asks for the notification permission (Android 13+) when the user queues downloads. */
  requestNotifications?: () => Promise<void>;
};

function keepAliveStrings(): KeepAliveStrings {
  return {
    channel: i18n.t('downloads.keepAlive.channel'),
    title: (count) => i18n.t('downloads.keepAlive.title', { count }),
    waitingForWifi: i18n.t('downloads.keepAlive.waitingForWifi'),
    waitingForNetwork: i18n.t('downloads.keepAlive.waitingForNetwork'),
    starting: i18n.t('downloads.keepAlive.starting'),
    cancel: i18n.t('downloads.keepAlive.cancel'),
  };
}

interface DownloadsState {
  items: DownloadItem[];
  progress: Record<number, DownloadProgressState>;
  usedBytes: number;
  ready: boolean;
  /** Creates the manager and resumes what was running when the app stopped. */
  init(db: Db, deps: DownloadsInitDeps): Promise<void>;
  enqueue(trackIds: readonly number[]): Promise<EnqueueResult>;
  cancel(trackId: number): Promise<void>;
  retry(trackId: number): Promise<void>;
  remove(trackId: number): Promise<void>;
  removeAll(): Promise<void>;
  /** Settings changed (Wi-Fi only, limit): re-evaluate what may run. */
  reconsider(): Promise<void>;
  /** Drops the subscriptions and the manager (tests, reloads); downloads stop being driven. */
  dispose(): void;
}

interface Runtime {
  db: Db;
  manager: DownloadManager;
  requestNotifications: (() => Promise<void>) | undefined;
  unsubscribe: () => void;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
}

let runtime: Runtime | null = null;

export const useDownloadsStore = create<DownloadsState>()((set) => {
  const rt = (): Runtime => {
    if (!runtime) throw new Error('Downloads used before init()');
    return runtime;
  };

  /** Reloads rows and storage use; overlapping calls collapse into one more reload. */
  const refresh = async (): Promise<void> => {
    const r = runtime;
    if (!r) return;
    if (r.refreshing) {
      r.refreshAgain = true;
      return r.refreshing;
    }
    r.refreshing = (async () => {
      do {
        r.refreshAgain = false;
        const [rows, usedBytes] = await Promise.all([r.manager.list(), r.manager.storageUsed()]);
        const tracks = await getTracks(
          r.db,
          rows.map((row) => row.trackId),
        );
        const byId = new Map(tracks.map((t) => [t.id, t]));
        const items = rows.flatMap((row) => {
          const track = byId.get(row.trackId);
          return track ? [{ ...row, track }] : [];
        });
        set({ items, usedBytes });
      } while (r.refreshAgain);
    })();
    try {
      await r.refreshing;
    } finally {
      r.refreshing = null;
    }
  };

  return {
    items: [],
    progress: {},
    usedBytes: 0,
    ready: false,

    async init(db, deps) {
      runtime?.unsubscribe();
      let controller: KeepAliveController | null = null;
      const timeout = (ms: number) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        });
      const delay = async (ms: number): Promise<void> => {
        if (!deps.delay) return timeout(ms);
        try {
          await deps.delay(ms);
        } catch (error) {
          // The native timer failed: wait on setTimeout (paused in the background) instead.
          console.warn('Native delay failed', error);
          await timeout(ms);
        }
      };
      const schedule = (run: () => void, ms: number) => {
        void (async () => {
          await delay(ms);
          run();
        })();
      };
      const manager = new DownloadManager({
        db,
        provider: deps.provider,
        files: deps.files,
        dir: deps.dir,
        network: async () => useNetworkStore.getState().status,
        settings: () => useSettingsStore.getState().downloads,
        now: deps.now ?? Date.now,
        onChange: () => void refresh(),
        onProgress: (trackId, bytesDone, bytesTotal) =>
          set((s) => ({ progress: { ...s.progress, [trackId]: { bytesDone, bytesTotal } } })),
        onLibraryChange: () => {
          useLibraryStore.getState().touch();
          void rematchUnavailable(db).then((n) => {
            if (n > 0) useCollectionsStore.getState().bump();
          });
        },
        mayRun: () => controller?.mayRun() ?? true,
        schedule,
        sleep: delay,
      });
      deps.files.ensureDir(deps.dir);
      const unsubscribers = [
        useNetworkStore.subscribe((state, previous) => {
          if (state.status !== previous.status) void manager.onNetworkChange(state.status);
        }),
      ];
      if (deps.keepAlive) {
        const native = deps.keepAlive;
        // A job or service left by an earlier process: the controller starts a fresh one.
        native.stop();
        const active = new KeepAliveController(
          {
            native,
            downloads: {
              pauseAll: () => manager.pauseAll(),
              cancelAll: () => manager.cancelAll(),
              pump: () => manager.pump(),
            },
            strings: keepAliveStrings,
            now: deps.now ?? Date.now,
            schedule,
            onError: (error) => console.error('Download keep-alive call failed', error),
          },
          deps.visibility?.visible() ?? true,
        );
        controller = active;
        const report = () => {
          const { items, progress } = useDownloadsStore.getState();
          const settings = useSettingsStore.getState().downloads;
          const rows = items.map((item) => ({
            status: item.status,
            title: item.track.title,
            bytesDone: progress[item.trackId]?.bytesDone ?? item.bytesDone,
            bytesTotal: progress[item.trackId]?.bytesTotal ?? item.bytesTotal,
          }));
          active.onWork(
            summarize(rows, {
              gateOpen: gateOpen(useNetworkStore.getState().status, settings),
              wifiOnly: settings.wifiOnly,
            }),
          );
        };
        unsubscribers.push(
          native.onState((event) => active.onNative(event)),
          useDownloadsStore.subscribe(report),
          useNetworkStore.subscribe(report),
          useSettingsStore.subscribe(report),
        );
        if (deps.visibility) {
          unsubscribers.push(deps.visibility.subscribe((visible) => active.setVisible(visible)));
        }
      }
      const unsubscribe = () => {
        for (const off of unsubscribers) off();
      };
      runtime = {
        db,
        manager,
        requestNotifications: deps.requestNotifications,
        unsubscribe,
        refreshing: null,
        refreshAgain: false,
      };
      try {
        await manager.dropMissingFiles();
      } catch (error) {
        console.error('Checking downloaded files failed', error);
      }
      await refresh();
      set({ ready: true });
      // Resuming may wait on the network; it must not hold up the app start.
      void manager
        .start()
        .catch((error: unknown) => console.error('Download resume failed', error));
    },
    enqueue: (trackIds) => {
      const r = rt();
      // The progress notification needs it on Android 13+; downloads run either way.
      void r.requestNotifications?.().catch((error: unknown) => {
        console.error('Notification permission request failed', error);
      });
      return r.manager.enqueue(trackIds);
    },
    cancel: (trackId) => rt().manager.cancel(trackId),
    retry: (trackId) => rt().manager.retry(trackId),
    remove: (trackId) => rt().manager.remove(trackId),
    removeAll: () => rt().manager.removeAll(),
    reconsider: () => rt().manager.onNetworkChange(useNetworkStore.getState().status),
    dispose() {
      runtime?.unsubscribe();
      runtime = null;
      set({ items: [], progress: {}, usedBytes: 0, ready: false });
    },
  };
});
