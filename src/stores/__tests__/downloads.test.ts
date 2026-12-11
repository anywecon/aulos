/**
 * @jest-environment node
 */
import type {
  KeepAliveNotification,
  KeepAliveStartOptions,
  KeepAliveStateEvent,
} from '../../../modules/download-keepalive';
import { openNodeDb, type NodeDb } from '../../../test/node-db';
import { migrate } from '../../db/migrate';
import { MIGRATIONS } from '../../db/migrations';
import { RECONNECT_HOLD_MS } from '../../downloads/manager';
import { getTracks } from '../../library/queries';
import type { FileOps } from '../../downloads/transfer';
import { NetworkError } from '../../net/errors';
import { storeTracks } from '../../providers/store';
import type { LocalFile, RemoteTrack, SourceProvider } from '../../providers/types';
import { useDownloadsStore, type AppVisibility, type DownloadsKeepAlive } from '../downloads';
import { useNetworkStore } from '../network';
import { useSettingsStore } from '../settings';

jest.mock('expo-file-system', () => ({}));
jest.mock('../../../modules/media-store', () => ({ queryAudio: jest.fn() }));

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

const settle = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe('downloads store with the background keep-alive', () => {
  let db: NodeDb;
  let ids: number[];
  let started: KeepAliveStartOptions[];
  let updates: KeepAliveNotification[];
  let stops: number;
  let stateListeners: ((event: KeepAliveStateEvent) => void)[];
  let unsubscribed: string[];
  let visible: boolean;
  let visibilityListeners: ((visible: boolean) => void)[];
  let permissionRequests: number;

  const provider: SourceProvider = {
    id: 'archive',
    capabilities: ['download'],
    search: async () => ({ tracks: [], albums: [], artists: [], playlists: [] }),
    resolveStream: async () => ({ url: 'https://example.org/x.mp3', mime: 'audio/mpeg' }),
    download: (_ref, _dest, _progress, options) =>
      new Promise<LocalFile>((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
      }),
  };

  const files: FileOps = {
    size: () => null,
    remove: () => undefined,
    md5: async () => '',
    ensureDir: () => undefined,
  };

  const keepAlive: DownloadsKeepAlive = {
    start: (options) => {
      started.push(options);
      return 'job';
    },
    update: (content) => {
      updates.push(content);
    },
    stop: () => {
      stops += 1;
    },
    onState: (listener) => {
      stateListeners.push(listener);
      return () => unsubscribed.push('state');
    },
  };

  const visibility: AppVisibility = {
    visible: () => visible,
    subscribe: (listener) => {
      visibilityListeners.push(listener);
      return () => unsubscribed.push('visibility');
    },
  };

  const init = () =>
    useDownloadsStore.getState().init(db, {
      provider: (id) => (id === 'archive' ? provider : undefined),
      files,
      dir: 'file:///data/files/downloads/',
      now: () => 1_000,
      keepAlive,
      visibility,
      requestNotifications: async () => {
        permissionRequests += 1;
      },
    });

  const native = (event: KeepAliveStateEvent) => {
    for (const listener of stateListeners) listener(event);
  };

  beforeEach(async () => {
    db = openNodeDb();
    await migrate(db, MIGRATIONS);
    ids = (await storeTracks(db, [remote(1), remote(2), remote(3)], 1)).map((t) => t.id);
    useNetworkStore.setState({ status: { online: true, unmetered: true } });
    useSettingsStore.setState(useSettingsStore.getInitialState(), true);
    started = [];
    updates = [];
    stops = 0;
    stateListeners = [];
    unsubscribed = [];
    visible = true;
    visibilityListeners = [];
    permissionRequests = 0;
  });

  afterEach(async () => {
    // Stops the transfers of this test before its database closes.
    native({ state: 'cancel', reason: null, rescheduled: false });
    await settle();
    useDownloadsStore.getState().dispose();
    db.close();
  });

  it('clears a leftover keep-alive on start, then starts one for a user download', async () => {
    await init();
    expect(stops).toBe(1);
    expect(started).toHaveLength(0);

    await useDownloadsStore.getState().enqueue(ids);
    await settle();
    expect(permissionRequests).toBe(1);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      wifiOnly: true,
      content: { channelName: 'Downloads', title: 'Downloading 3 tracks', cancelLabel: 'Cancel' },
    });
  });

  it('starts transfers in the background only while the keep-alive runs', async () => {
    visible = false;
    await init();
    await useDownloadsStore.getState().enqueue(ids);
    await settle();
    expect(started).toHaveLength(0);
    expect(useDownloadsStore.getState().items.map((i) => i.status)).toEqual([
      'queued',
      'queued',
      'queued',
    ]);

    visible = true;
    for (const listener of visibilityListeners) listener(true);
    await settle();
    expect(started).toHaveLength(1);
    expect(
      useDownloadsStore.getState().items.filter((i) => i.status === 'downloading'),
    ).toHaveLength(2);
  });

  it('pauses on a system stop and resumes when the rescheduled job runs', async () => {
    await init();
    await useDownloadsStore.getState().enqueue(ids);
    await settle();
    native({ state: 'running', reason: null, rescheduled: false });
    for (const listener of visibilityListeners) listener(false);

    native({ state: 'stopped', reason: 'system', rescheduled: true });
    await settle();
    expect(useDownloadsStore.getState().items.map((i) => i.status)).toEqual([
      'paused',
      'paused',
      'queued',
    ]);

    native({ state: 'running', reason: null, rescheduled: false });
    await settle();
    expect(useDownloadsStore.getState().items.map((i) => i.status)).toEqual([
      'downloading',
      'downloading',
      'queued',
    ]);
  });

  it('holds and retries wait on the injected timer, which also runs in the background', async () => {
    const delays: number[] = [];
    const download = jest
      .spyOn(provider, 'download')
      .mockRejectedValue(new NetworkError('connection dropped'));
    await useDownloadsStore.getState().init(db, {
      provider: (id) => (id === 'archive' ? provider : undefined),
      files,
      dir: 'file:///data/files/downloads/',
      now: () => 1_000,
      keepAlive,
      visibility,
      delay: (ms) => {
        delays.push(ms);
        return new Promise<void>(() => undefined);
      },
    });
    await useDownloadsStore.getState().enqueue([ids[0] ?? 0]);
    await settle();
    expect(delays).toContain(RECONNECT_HOLD_MS);
    download.mockRestore();
  });

  it('Cancel in the notification cancels everything and stops the keep-alive', async () => {
    await init();
    await useDownloadsStore.getState().enqueue(ids);
    await settle();
    native({ state: 'running', reason: null, rescheduled: false });

    native({ state: 'cancel', reason: null, rescheduled: false });
    await settle();
    expect(useDownloadsStore.getState().items).toEqual([]);
    expect(stops).toBe(2);
    expect(started).toHaveLength(1);
  });

  it('init drops completed downloads whose file is gone before the list is first shown', async () => {
    await db.run(
      `INSERT INTO downloads (track_id, status, format, file_name, bytes_done, created_at, updated_at)
       VALUES (?, 'completed', 'mp3', 'restored', 1000, 1, 1)`,
      [ids[0] ?? 0],
    );
    await db.run('UPDATE tracks SET local_path = ?, file_size = 1000 WHERE id = ?', [
      'file:///data/files/downloads/restored.mp3',
      ids[0] ?? 0,
    ]);
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const seen: number[] = [];
    const unsubscribe = useDownloadsStore.subscribe((state) => seen.push(state.items.length));
    try {
      await init();
    } finally {
      unsubscribe();
      info.mockRestore();
    }
    expect(seen.every((n) => n === 0)).toBe(true);
    expect(useDownloadsStore.getState()).toMatchObject({ ready: true, items: [], usedBytes: 0 });
    const [track] = await getTracks(db, [ids[0] ?? 0]);
    expect(track?.localPath).toBeNull();
  });

  it('a second init drops the first one’s subscriptions', async () => {
    await init();
    await init();
    expect(unsubscribed).toEqual(['state', 'visibility']);
  });
});
