/**
 * @jest-environment node
 */
import type {
  KeepAliveNotification,
  KeepAliveStartOptions,
  KeepAliveStartResult,
} from '../../../modules/download-keepalive';
import {
  KeepAliveController,
  notificationFor,
  SERVICE_WAIT_LIMIT_MS,
  summarize,
  UPDATE_INTERVAL_MS,
  type KeepAliveStrings,
  type WorkSummary,
} from '../keepAlive';

const STRINGS: KeepAliveStrings = {
  channel: 'Downloads',
  title: (count) => `Downloading ${count}`,
  waitingForWifi: 'Waiting for Wi-Fi',
  waitingForNetwork: 'Waiting for a connection',
  starting: 'Starting',
  cancel: 'Cancel',
};

const work = (overrides: Partial<WorkSummary> = {}): WorkSummary => ({
  unfinished: 2,
  gateOpen: true,
  wifiOnly: true,
  current: { title: 'Track 1', bytesDone: 250, bytesTotal: 1000 },
  remainingBytes: 1750,
  ...overrides,
});

describe('summarize', () => {
  it('counts unfinished rows, follows the running one and adds what is left', () => {
    const summary = summarize(
      [
        { status: 'completed', title: 'Done', bytesDone: 10, bytesTotal: 10 },
        { status: 'failed', title: 'Broken', bytesDone: 0, bytesTotal: null },
        { status: 'queued', title: 'Next', bytesDone: 0, bytesTotal: 500 },
        { status: 'downloading', title: 'Now', bytesDone: 300, bytesTotal: 1000 },
        { status: 'paused', title: 'Later', bytesDone: 100, bytesTotal: 200 },
      ],
      { gateOpen: true, wifiOnly: false },
    );
    expect(summary).toEqual({
      unfinished: 3,
      gateOpen: true,
      wifiOnly: false,
      current: { title: 'Now', bytesDone: 300, bytesTotal: 1000 },
      remainingBytes: 500 + 700 + 100,
    });
  });

  it('leaves the remaining size unknown when one size is unknown, and null without work', () => {
    const rows = [{ status: 'queued' as const, title: 'A', bytesDone: 0, bytesTotal: null }];
    expect(summarize(rows, { gateOpen: true, wifiOnly: true }).remainingBytes).toBeNull();
    expect(summarize([], { gateOpen: true, wifiOnly: true })).toMatchObject({
      unfinished: 0,
      current: null,
      remainingBytes: null,
    });
  });
});

describe('notificationFor', () => {
  it('shows the running track with its progress', () => {
    expect(notificationFor(work(), STRINGS)).toEqual({
      channelName: 'Downloads',
      title: 'Downloading 2',
      text: 'Track 1',
      progress: 25,
      cancelLabel: 'Cancel',
    });
  });

  it('explains a wait, and is indeterminate without a known size', () => {
    const waiting = work({ current: null, gateOpen: false });
    expect(notificationFor(waiting, STRINGS)).toMatchObject({
      text: 'Waiting for Wi-Fi',
      progress: null,
    });
    expect(notificationFor({ ...waiting, wifiOnly: false }, STRINGS).text).toBe(
      'Waiting for a connection',
    );
    expect(notificationFor(work({ current: null }), STRINGS).text).toBe('Starting');
    const unknown = work({ current: { title: 'T', bytesDone: 5, bytesTotal: null } });
    expect(notificationFor(unknown, STRINGS).progress).toBeNull();
  });
});

describe('KeepAliveController', () => {
  let now: number;
  let started: KeepAliveStartOptions[];
  let updates: KeepAliveNotification[];
  let stops: number;
  let startResult: KeepAliveStartResult;
  let scheduled: { run: () => void; at: number }[];
  let calls: string[];
  let cancelAll: () => Promise<void>;
  let onError: (error: unknown) => void;
  let throwOnStart: boolean;

  const create = (visible = true) =>
    new KeepAliveController(
      {
        native: {
          start: (options) => {
            if (throwOnStart) throw new Error('React context lost');
            started.push(options);
            return startResult;
          },
          update: (content) => {
            updates.push(content);
          },
          stop: () => {
            stops += 1;
          },
        },
        downloads: {
          pauseAll: async () => {
            calls.push('pauseAll');
          },
          cancelAll: () => cancelAll(),
          pump: async () => {
            calls.push('pump');
          },
        },
        strings: () => STRINGS,
        now: () => now,
        schedule: (run, ms) => {
          scheduled.push({ run, at: now + ms });
        },
        onError: (error) => onError(error),
      },
      visible,
    );

  /** Moves the clock and runs what was scheduled up to then. */
  const advance = (ms: number) => {
    now += ms;
    const due = scheduled.filter((s) => s.at <= now);
    scheduled = scheduled.filter((s) => s.at > now);
    for (const s of due) s.run();
  };

  beforeEach(() => {
    now = 10_000;
    started = [];
    updates = [];
    stops = 0;
    startResult = 'job';
    scheduled = [];
    calls = [];
    cancelAll = async () => {
      calls.push('cancelAll');
    };
    onError = (error) => {
      throw error;
    };
    throwOnStart = false;
  });

  it('starts while visible with unfinished downloads, with the network rule and size hint', () => {
    const controller = create();
    controller.onWork(work());
    expect(started).toEqual([
      {
        wifiOnly: true,
        estimatedBytes: 1750,
        content: notificationFor(work(), STRINGS),
      },
    ]);
    expect(controller.mode).toBe('pending');
    controller.onWork(work());
    expect(started).toHaveLength(1);
  });

  it('never starts from the background; the next app open starts it and pumps', () => {
    const controller = create(false);
    controller.onWork(work());
    expect(started).toHaveLength(0);
    expect(controller.mayRun()).toBe(false);

    controller.setVisible(true);
    expect(started).toHaveLength(1);
    expect(calls).toEqual(['pump']);
    expect(controller.mayRun()).toBe(true);
  });

  it('lets the manager run in the background only while the keep-alive runs', () => {
    const controller = create();
    controller.onWork(work());
    controller.setVisible(false);
    expect(controller.mayRun()).toBe(false);

    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    expect(controller.mode).toBe('running');
    expect(controller.mayRun()).toBe(true);
    expect(calls).toEqual(['pump']);
    // The native side already shows the content it was started with.
    expect(updates).toHaveLength(0);
  });

  it('stops when nothing is left to download', () => {
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.onWork(work({ unfinished: 0, current: null, remainingBytes: null }));
    expect(stops).toBe(1);
    expect(controller.mode).toBe('off');
    controller.onNative({ state: 'stopped', reason: 'app', rescheduled: false });
    expect(calls).toEqual(['pump']);
  });

  it('a system stop of the job pauses cleanly; the rescheduled job resumes the downloads', () => {
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.setVisible(false);

    controller.onNative({ state: 'stopped', reason: 'system', rescheduled: true });
    expect(calls).toEqual(['pump', 'pauseAll']);
    expect(controller.mode).toBe('pending');
    expect(controller.mayRun()).toBe(false);
    expect(stops).toBe(0);

    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    expect(controller.mayRun()).toBe(true);
    expect(calls).toEqual(['pump', 'pauseAll', 'pump']);
    expect(started).toHaveLength(1);
  });

  it('a timed-out service pauses and starts again only on the next app open', () => {
    startResult = 'service';
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.setVisible(false);

    controller.onNative({ state: 'stopped', reason: 'timeout', rescheduled: false });
    expect(calls).toEqual(['pump', 'pauseAll']);
    expect(controller.mode).toBe('off');
    controller.onWork(work());
    expect(started).toHaveLength(1);

    controller.setVisible(true);
    expect(started).toHaveLength(2);
  });

  it('Cancel in the notification cancels every download, then stops without restarting', async () => {
    let finishCancel = () => {};
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    cancelAll = () =>
      new Promise<void>((resolve) => {
        calls.push('cancelAll');
        finishCancel = resolve;
      });

    controller.onNative({ state: 'cancel', reason: null, rescheduled: false });
    expect(calls).toEqual(['pump', 'cancelAll']);
    // Rows disappear one by one while the app is visible: no new start, the process stays held.
    controller.onWork(work({ unfinished: 1 }));
    expect(started).toHaveLength(1);
    expect(stops).toBe(0);
    expect(controller.mode).toBe('running');

    controller.onWork(work({ unfinished: 0, current: null, remainingBytes: null }));
    expect(stops).toBe(1);
    finishCancel();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toHaveLength(1);
    expect(controller.mode).toBe('off');
  });

  it('after a failed cancel it reconciles again', async () => {
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    cancelAll = async () => {
      throw new Error('database closed');
    };
    const errors: unknown[] = [];
    onError = (error) => errors.push(error);
    controller.onNative({ state: 'cancel', reason: null, rescheduled: false });
    await new Promise((resolve) => setImmediate(resolve));
    expect(errors).toHaveLength(1);
    expect(controller.mode).toBe('running');
    expect(stops).toBe(0);
  });

  it('a service refused after starting is not retried until the app is opened again', () => {
    startResult = 'service';
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'stopped', reason: 'refused', rescheduled: false });
    expect(controller.mode).toBe('off');
    controller.onWork(work({ unfinished: 3 }));
    expect(started).toHaveLength(1);
    controller.setVisible(false);
    controller.setVisible(true);
    expect(started).toHaveLength(2);
  });

  it('schedules a pending job again when the app is opened (lost reschedule)', () => {
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.onNative({ state: 'stopped', reason: 'system', rescheduled: true });
    controller.setVisible(false);
    controller.setVisible(true);
    expect(started).toHaveLength(2);
    expect(controller.mode).toBe('pending');
  });

  it('a throwing native call is reported, not thrown into the store', () => {
    const errors: unknown[] = [];
    onError = (error) => errors.push(error);
    throwOnStart = true;
    const controller = create();
    expect(() => controller.onWork(work())).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(controller.mode).toBe('off');
  });

  it('does not retry a refused start until the app is opened again', () => {
    startResult = 'refused';
    const controller = create();
    controller.onWork(work());
    controller.onWork(work({ unfinished: 3 }));
    expect(started).toHaveLength(1);
    expect(controller.mode).toBe('off');

    startResult = 'job';
    controller.setVisible(false);
    controller.setVisible(true);
    expect(started).toHaveLength(2);
    expect(controller.mode).toBe('pending');
  });

  it('reschedules the job when Wi-Fi only changes, but only while visible', () => {
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.setVisible(false);
    controller.onWork(work({ wifiOnly: false }));
    expect(started).toHaveLength(1);

    controller.setVisible(true);
    expect(stops).toBe(1);
    expect(started.map((s) => s.wifiOnly)).toEqual([true, false]);
  });

  it('a pending job opened with another Wi-Fi rule is scheduled again with it', () => {
    const controller = create();
    controller.onWork(work());
    controller.setVisible(false);
    controller.onWork(work({ wifiOnly: false }));
    controller.setVisible(true);
    expect(started.map((s) => s.wifiOnly)).toEqual([true, false]);
  });
  it('ignores a running report when it was not started', () => {
    const controller = create(false);
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    expect(controller.mode).toBe('off');
    expect(calls).toEqual([]);
  });

  it('stops a service that waits for the network longer than the limit', () => {
    startResult = 'service';
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.setVisible(false);
    controller.onWork(work({ gateOpen: false, current: null }));
    advance(SERVICE_WAIT_LIMIT_MS - 1);
    expect(stops).toBe(0);
    advance(1);
    expect(stops).toBe(1);
    expect(controller.mode).toBe('off');
  });

  it('a service whose network returns in time keeps running', () => {
    startResult = 'service';
    const controller = create();
    controller.onWork(work());
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    controller.onWork(work({ gateOpen: false, current: null }));
    advance(60_000);
    controller.onWork(work());
    advance(SERVICE_WAIT_LIMIT_MS);
    expect(stops).toBe(0);
    expect(controller.mode).toBe('running');
  });

  it('sends notification changes at most once per interval, then the latest one', () => {
    expect(UPDATE_INTERVAL_MS).toBeGreaterThanOrEqual(2000);
    expect(UPDATE_INTERVAL_MS).toBeLessThanOrEqual(3000);
    const at = (bytesDone: number) =>
      work({ current: { title: 'Track 1', bytesDone, bytesTotal: 1000 } });
    const controller = create();
    controller.onWork(at(250));
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    // The start counts as an update: the native side posts the content it was started with.
    expect(updates).toHaveLength(0);

    // Progress every 100 ms for 10 s: at most one update per interval.
    const sentAt: number[] = [];
    for (let i = 1; i <= 100; i += 1) {
      controller.onWork(at(250 + i * 7));
      advance(100);
      while (sentAt.length < updates.length) sentAt.push(now);
    }
    expect(updates.length).toBeGreaterThanOrEqual(3);
    expect(updates.length).toBeLessThanOrEqual(Math.ceil(10_000 / UPDATE_INTERVAL_MS));
    for (let i = 1; i < sentAt.length; i += 1) {
      expect(sentAt[i]! - sentAt[i - 1]!).toBeGreaterThanOrEqual(UPDATE_INTERVAL_MS);
    }

    // The latest content goes out after the interval; unchanged content is not re-sent.
    const count = updates.length;
    controller.onWork(at(990));
    advance(UPDATE_INTERVAL_MS);
    expect(updates).toHaveLength(count + 1);
    expect(updates[count]?.progress).toBe(99);
    controller.onWork(at(990));
    advance(UPDATE_INTERVAL_MS);
    expect(updates).toHaveLength(count + 1);
  });

  it('does not send the start content again when the keep-alive starts running', () => {
    const controller = create();
    controller.onWork(work());
    advance(60_000);
    controller.onNative({ state: 'running', reason: null, rescheduled: false });
    expect(updates).toHaveLength(0);
    controller.onWork(work({ current: { title: 'Track 1', bytesDone: 500, bytesTotal: 1000 } }));
    expect(updates).toHaveLength(1);
    expect(updates[0]?.progress).toBe(50);
  });
});
