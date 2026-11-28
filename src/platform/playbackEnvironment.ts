/** 播放控制只需要时钟、页面显隐与周期调度，不依赖地图或 DOM 控件。 */
export interface PlaybackClock {
  now: () => number;
  localTimeMinutes: () => number;
}
export interface PageVisibility {
  isHidden: () => boolean;
  subscribe: (listener: () => void) => () => void;
}
export interface IntervalScheduler {
  repeat: (callback: () => void, intervalMs: number) => () => void;
}
export interface PlaybackEnvironment {
  clock: PlaybackClock;
  visibility: PageVisibility;
  scheduler: IntervalScheduler;
}

/** 默认浏览器适配；构造时不读取全局状态，每次调用读取当前平台值。 */
export function createBrowserPlaybackEnvironment(): PlaybackEnvironment {
  return {
    clock: {
      now: () => performance.now(),
      localTimeMinutes: () => {
        const time = new Date();
        return time.getHours() * 60 + time.getMinutes() + time.getSeconds() / 60;
      },
    },
    visibility: {
      isHidden: () => typeof document !== 'undefined' && document.hidden,
      subscribe: (listener) => {
        document.addEventListener('visibilitychange', listener);
        return () => document.removeEventListener('visibilitychange', listener);
      },
    },
    scheduler: {
      repeat: (callback, intervalMs) => {
        const id = window.setInterval(callback, intervalMs);
        return () => window.clearInterval(id);
      },
    },
  };
}
