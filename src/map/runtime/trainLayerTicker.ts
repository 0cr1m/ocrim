import { TRAIN_LAYER_FRAME_INTERVAL_MS } from '../config/runtimeConfig.ts';
import { createBrowserPlaybackEnvironment, type PlaybackEnvironment } from '../../platform/playbackEnvironment.ts';

interface TickerTrainController {
  tick: (resetClock: boolean, timestamp: number | null) => void;
  isVisible: () => boolean;
  setVisibilityChangeListener: (listener: (() => void) | null) => void;
  shiftUpdateClock: (milliseconds: number) => void;
}

interface TrainLayerTickerParams {
  environment?: Omit<PlaybackEnvironment, 'clock'> & { clock: Pick<PlaybackEnvironment['clock'], 'now'> };
  trainLayerService: {
    get: () => TickerTrainController | null;
  };
}

/**
 * 功能：管理列车刷新生命周期，仅前台且图层可见时保留定时器。
 * 输入：列车服务；输出：启动、恢复、停止和销毁接口。
 * 副作用：维护 interval、页面显隐监听及图层显隐回调。
 * 边界：后台自动挂起保留时钟；显式停止禁用自动恢复，销毁清理全部监听。
 * @returns {{
 *   startTrainLayerTicker: () => void,
 *   resumeTrainLayerTicker: () => void,
 *   stopTrainLayerTicker: () => void,
 *   isTrainLayerTickerRunning: () => boolean,
 *   disposeTrainLayerTicker: () => void,
 * }}
 */
export function createTrainLayerTicker(params: TrainLayerTickerParams) {
  const { trainLayerService } = params;
  const { clock, visibility, scheduler } = params.environment ?? createBrowserPlaybackEnvironment();
  let cancelTimer: (() => void) | null = null;
  let tickerEnabled = false;
  let stoppedAt: number | null = null;
  let unsubscribeVisibility: (() => void) | null = null;
  let listeningController: TickerTrainController | null = null;

  /**
   * 功能：读取刷新生命周期是否已启用，后台或关闭图层的临时挂起仍返回 true。
   * 副作用：无。
   * @returns {boolean}
   */
  const isTrainLayerTickerRunning = (): boolean => tickerEnabled;

  /** 清除当前 interval，不改变生命周期和播放时钟，无返回值。 */
  const clearTrainLayerTimer = (): void => {
    cancelTimer?.();
    cancelTimer = null;
  };

  /**
   * 功能：按显式启用、页面和图层显隐同步实际 timer。
   * 输入：无；输出：无；副作用：恢复时补一次时间并按需启动 interval，挂起时清 timer。
   */
  const syncTrainLayerTimer = (): void => {
    const controller = trainLayerService.get();
    if (!tickerEnabled || visibility.isHidden() || !controller?.isVisible()) {
      clearTrainLayerTimer();
      return;
    }
    if (cancelTimer !== null) return;
    controller.tick(false, null);
    cancelTimer = scheduler.repeat(() => {
      const currentController = trainLayerService.get();
      if (!tickerEnabled || visibility.isHidden() || !currentController?.isVisible()) {
        clearTrainLayerTimer();
        return;
      }
      currentController.tick(false, null);
    }, TRAIN_LAYER_FRAME_INTERVAL_MS);
  };

  /** 绑定当前 controller 和页面显隐监听；重复启动不累积监听，无返回值。 */
  const bindVisibilityListeners = (): void => {
    if (unsubscribeVisibility === null) unsubscribeVisibility = visibility.subscribe(syncTrainLayerTimer);
    const controller = trainLayerService.get();
    if (listeningController === controller) return;
    listeningController?.setVisibilityChangeListener(null);
    listeningController = controller;
    listeningController?.setVisibilityChangeListener(syncTrainLayerTimer);
  };

  /**
   * 功能：启动列车图层轮询刷新定时器。
   * 副作用：初始化系统播放时刻，绑定监听，并按当前显隐启动 timer。
   * @returns {void}
   */
  const startTrainLayerTicker = (): void => {
    const trainController = trainLayerService.get();
    if (!trainController) return;
    clearTrainLayerTimer();
    tickerEnabled = true;
    stoppedAt = null;
    bindVisibilityListeners();
    trainController.tick(true, null);
    syncTrainLayerTimer();
  };

  /**
   * 功能：在不重置当前列车时间的情况下恢复列车图层轮询。
   * 副作用：排除显式停止的时长，保留此前后台时长，恢复监听和前台 timer。
   * @returns {void}
   */
  const resumeTrainLayerTicker = (): void => {
    const trainController = trainLayerService.get();
    if (!trainController) return;
    if (stoppedAt !== null) trainController.shiftUpdateClock(clock.now() - stoppedAt);
    stoppedAt = null;
    tickerEnabled = true;
    bindVisibilityListeners();
    syncTrainLayerTimer();
  };

  /**
   * 功能：停止列车图层轮询刷新定时器。
   * 副作用：禁用显隐变化的自动恢复并清 timer，不重置播放时刻。
   * @returns {void}
   */
  const stopTrainLayerTicker = (): void => {
    if (tickerEnabled) stoppedAt = clock.now();
    tickerEnabled = false;
    clearTrainLayerTimer();
  };

  /**
   * 功能：释放 timer、页面监听和旧 controller 回调，供卸载及失败后重试。
   * 输入：无；输出：无；副作用：结束当前生命周期，下次 start 可绑定新 controller。
   */
  const disposeTrainLayerTicker = (): void => {
    stopTrainLayerTicker();
    unsubscribeVisibility?.();
    unsubscribeVisibility = null;
    listeningController?.setVisibilityChangeListener(null);
    listeningController = null;
    stoppedAt = null;
  };

  return {
    startTrainLayerTicker,
    resumeTrainLayerTicker,
    stopTrainLayerTicker,
    isTrainLayerTickerRunning,
    disposeTrainLayerTicker,
  };
}
