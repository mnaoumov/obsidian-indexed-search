/**
 * @file
 *
 * Main-thread stalls during a task of the desktop performance suite: every long task Chromium reports, and the
 * largest gap between ticks of a short timer, which also catches a stall the long-task observer splits or misses.
 */

/* v8 ignore file -- Not unit tested: it observes Chromium's long tasks in the Electron renderer, which only a real renderer reports. */

/**
 * A main-thread long task seen during the task.
 */
export interface LongTask {
  /**
   * How long the main thread was blocked, in milliseconds.
   */
  readonly duration: number;
  /**
   * When it started, in whole seconds after the task began.
   */
  readonly second: number;
}

/**
 * The main-thread stalls seen during a task.
 */
export interface MainThreadStalls {
  /**
   * How many long tasks Chromium reported.
   */
  readonly count: number;
  /**
   * The longest of them, in milliseconds.
   */
  readonly longest: number;
  /**
   * The largest gap between two ticks of the timer, in milliseconds.
   */
  readonly maxTickGap: number;
  /**
   * How many lasted over 100 ms.
   */
  readonly over100: number;
  /**
   * How many lasted over 250 ms.
   */
  readonly over250: number;
  /**
   * The 15 longest.
   */
  readonly top: readonly LongTask[];
  /**
   * Their total, in milliseconds.
   */
  readonly total: number;
}

/**
 * The result of {@link withMainThreadStalls}.
 */
export interface WithMainThreadStallsResult<T> {
  /**
   * How long the task took, in milliseconds.
   */
  readonly durationInMilliseconds: number;
  /**
   * The task's result.
   */
  readonly result: T;
  /**
   * The stalls seen while it ran.
   */
  readonly stalls: MainThreadStalls;
}

const LONG_TASK_MILLISECONDS = 100;
const MILLISECONDS_PER_SECOND = 1000;
const STALL_TASK_MILLISECONDS = 250;
const TICK_INTERVAL_IN_MILLISECONDS = 20;
const TOP_COUNT = 15;

/**
 * Runs a task while recording the main thread's long tasks and the largest gap between ticks of a 20 ms timer.
 *
 * @param task - The task.
 * @returns The task's result, its duration and the stalls seen.
 */
export async function withMainThreadStalls<T>(task: () => Promise<T>): Promise<WithMainThreadStallsResult<T>> {
  const longTasks: LongTask[] = [];
  const start = performance.now();
  // eslint-disable-next-line n/no-unsupported-features/node-builtins -- It runs in Electron's Chromium renderer, which has it; the Node version range does not apply.
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      longTasks.push({ duration: Math.round(entry.duration), second: Math.round((entry.startTime - start) / MILLISECONDS_PER_SECOND) });
    }
  });
  observer.observe({ type: 'longtask' });
  let lastTick = performance.now();
  let maxTickGap = 0;
  const tickTimer = window.setInterval(() => {
    const now = performance.now();
    maxTickGap = Math.max(maxTickGap, now - lastTick);
    lastTick = now;
  }, TICK_INTERVAL_IN_MILLISECONDS);
  let result: T;
  try {
    result = await task();
  } finally {
    window.clearInterval(tickTimer);
    observer.disconnect();
  }
  const durationInMilliseconds = performance.now() - start;
  const durations = longTasks.map((longTask) => longTask.duration);
  return {
    durationInMilliseconds,
    result,
    stalls: {
      count: longTasks.length,
      longest: Math.max(0, ...durations),
      maxTickGap: Math.round(maxTickGap),
      over100: durations.filter((duration) => duration > LONG_TASK_MILLISECONDS).length,
      over250: durations.filter((duration) => duration > STALL_TASK_MILLISECONDS).length,
      top: [...longTasks].sort((left, right) => right.duration - left.duration).slice(0, TOP_COUNT),
      total: durations.reduce((sum, duration) => sum + duration, 0)
    }
  };
}
