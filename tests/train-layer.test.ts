/** 列车要素绘制、播放时钟、后台暂停和清理。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Icon from 'ol/style/Icon.js';
import Style from 'ol/style/Style.js';
import Text from 'ol/style/Text.js';
import { createCoreFromOsmData, replaceTrainsAsync, type CoreRuntime } from '../core/index.ts';
import { MapStyleFactory } from '../src/map/styles/styleFactory.ts';
import { computeTrainMarkerScale, resolveTrainMarkerSpec } from '../src/map/styles/trainMarkerStyles.ts';
import { TrainLayerController } from '../src/map/controllers/trainLayerController.ts';
import { createBrowserPlaybackEnvironment } from '../src/platform/playbackEnvironment.ts';
import { createTrainLayerTicker } from '../src/map/runtime/trainLayerTicker.ts';

// 要素更新
/** 构造两站、单日与多日车次；所有位置运算使用真实领域核心，无网络请求。 */
async function createTrainLayerCore(): Promise<CoreRuntime> {
  const core = createCoreFromOsmData({
    ways: [{
      tags: { name: '测试线' }, len: 1, endpos: [[0, 0], [1, 180]],
      ways: [{ nodes: [0, 0, 10000, 0] }],
    }],
    stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [0] },
      'CR:乙': { id: 'CR:乙', name: '乙', pos: [1000, 0], nodes: [1] },
      'TR:台北': { id: 'TR:台北', name: '台北', pos: [0, 0], nodes: [0] },
      'TR:板桥': { id: 'TR:板桥', name: '板桥', pos: [1000, 0], nodes: [1] },
      'THSR:台北': { id: 'THSR:台北', name: '台北', pos: [0, 0], nodes: [0] },
      'THSR:板桥': { id: 'THSR:板桥', name: '板桥', pos: [1000, 0], nodes: [1] },
    },
  });
  const records: Array<[string, number, number, string?, ('CR' | 'TR' | 'THSR')?]> = [
    ['CR:G1', 0, 100],
    ['CR:G2', 200, 300, 'CR400BF-Z'],
    ['CR:D5', 200, 300, 'CR200J'],
    ['CR:Z4', 200, 300, '25T'],
    ['TR:408', 200, 300, '新自強', 'TR'],
    ['THSR:0123', 200, 300, '700T', 'THSR'],
    ['CR:K3', 0, 3 * 1440 + 100],
  ];
  await replaceTrainsAsync(core, Object.fromEntries(records.map(([id, from, to, type, network = 'CR']) => {
    const startStation = network === 'CR' ? { id: 'CR:甲', name: '甲' } : { id: `${network}:台北`, name: '台北' };
    const endStation = network === 'CR' ? { id: 'CR:乙', name: '乙' } : { id: `${network}:板桥`, name: '板桥' };
    return [id, {
      id,
      name: id.slice(id.indexOf(':') + 1),
      network,
      ...(type ? { type } : {}),
      labelPrefix: `${id} ${startStation.name} -> ${endStation.name}\n`,
      stops: [
        { stationId: startStation.id, station: startStation.name, arrive: from, leave: from },
        { stationId: endStation.id, station: endStation.name, arrive: to, leave: to },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]] as const, dists: [1] },
    }];
  })));
  return core;
}

/** 仅跳过 DOM 时间控件构造，刷新方法仍使用真实 OL 图层、要素、样式和 source。 */
async function createTrainLayerHarness(core?: CoreRuntime, clock = createBrowserPlaybackEnvironment().clock): Promise<TrainLayerController> {
  core ??= await createTrainLayerCore();
  const config = new MapStyleFactory({
    showBridgeAndTunnel: true, simplifiedLayerEnableZoomLevel: 9, lineWidth: 2,
    highlightcolors: { line: 'blue', point: { fill: 'white', stroke: 'blue' }, text: { fill: 'black', stroke: 'white' } },
    pointcolors: { node: 'black', station: { fill: 'blue', stroke: 'white' }, text: { fill: 'black', stroke: 'white' } },
  });
  config.createTrainStyleBundle = () => {
    const arrowIcon = new Icon({ img: { width: 15, height: 21 } as HTMLCanvasElement });
    const labelText = new Text();
    const style = new Style({ image: arrowIcon, text: labelText });
    return { arrowIcon, labelText, compactStyles: [style], expandedStyles: [style] };
  };
  return Object.assign(Object.create(TrainLayerController.prototype) as TrainLayerController, {
    clock,
    isPageHidden: () => false,
    CF: config, core, map: null, layer: new VectorLayer({ source: new VectorSource() }),
    trainFeatures: new Map(), trainHighLight: null,
  });
}

test('highlighted trains use exact lookup without scanning unrelated trains and keep all daily positions', async () => {
  const core = await createTrainLayerCore();
  const controller = await createTrainLayerHarness(core);
  controller.setHighlightedTrain('CR:K3');
  controller.updateTrainFeatures(50);
  assert.deepEqual([...controller.trainFeatures.keys()], ['CR:K3@0', 'CR:K3@1', 'CR:K3@2', 'CR:K3@3']);
  assert.equal(controller.layer.getSource()?.getFeatures().length, 4);
  assert.ok([...controller.trainFeatures.values()].every((state) => (
    !state.hidden && state.lastText.includes('甲 → 乙')
  )));
});

test('unknown highlighted IDs hide prior features and clearing the filter restores all active trains', async () => {
  const controller = await createTrainLayerHarness();
  controller.setHighlightedTrain('CR:G1');
  controller.updateTrainFeatures(50);
  assert.equal(controller.trainFeatures.size, 1);
  controller.setHighlightedTrain('CR:不存在');
  controller.updateTrainFeatures(50);
  assert.ok([...controller.trainFeatures.values()].every((state) => state.hidden));
  controller.clearHighlightedTrain();
  controller.updateTrainFeatures(50);
  assert.deepEqual([...controller.trainFeatures].filter(([, state]) => !state.hidden).map(([id]) => id), [
    'CR:G1@0', 'CR:K3@0', 'CR:K3@1', 'CR:K3@2', 'CR:K3@3',
  ]);
});

test('inactive trains do not construct labels while CR XGTKCSD and all TR train labels insert model type and THSR omits it', async () => {
  const core = await createTrainLayerCore();
  const controller = await createTrainLayerHarness(core);
  controller.updateTrainFeatures(50);
  assert.equal(controller.trainFeatures.get('CR:G1@0')?.lastText, 'G1\n甲 → 乙\n[乙 01:40到]');
  assert.equal(controller.trainFeatures.get('CR:K3@0')?.lastText, 'K3\n甲 → 乙\n[乙 01:40到]');
  assert.equal(controller.trainFeatures.has('CR:G2@0'), false);
  assert.equal(controller.trainFeatures.size, 5);

  controller.updateTrainFeatures(250);
  assert.equal(controller.trainFeatures.get('CR:G2@0')?.lastText, 'G2\n甲 → 乙\nCR400BF-Z\n[乙 05:00到]');
  assert.equal(controller.trainFeatures.get('CR:D5@0')?.lastText, 'D5\n甲 → 乙\nCR200J\n[乙 05:00到]');
  assert.equal(controller.trainFeatures.get('CR:Z4@0')?.lastText, 'Z4\n甲 → 乙\n[乙 05:00到]');
  assert.equal(controller.trainFeatures.get('TR:408@0')?.lastText, '408\n台北 → 板桥\n新自強\n[板桥 05:00到]');
  assert.equal(controller.trainFeatures.get('THSR:0123@0')?.lastText, '0123\n台北 → 板桥\n[板桥 05:00到]');
});

test('beacon train marker specs distinguish service speed, running state, zoom and highlight scaling', () => {
  const hsRun = resolveTrainMarkerSpec({ highSpeed: true, running: true, highlighted: false });
  const localRun = resolveTrainMarkerSpec({ highSpeed: false, running: true, highlighted: false });
  const hsStop = resolveTrainMarkerSpec({ highSpeed: true, running: false, highlighted: false });
  const localStop = resolveTrainMarkerSpec({ highSpeed: false, running: false, highlighted: false });

  assert.equal(hsRun.src, 'img/train-markers/beacon-hs-run.png');
  assert.equal(localRun.src, 'img/train-markers/beacon-local-run.png');
  assert.equal(hsStop.src, 'img/train-markers/beacon-hs-stop.png');
  assert.equal(localStop.src, 'img/train-markers/beacon-local-stop.png');

  const lowZoomScale = computeTrainMarkerScale(hsRun.baseScale, 6, false);
  const midZoomScale = computeTrainMarkerScale(hsRun.baseScale, 8.5, false);
  const highZoomScale = computeTrainMarkerScale(hsRun.baseScale, 13, false);
  const highlightedScale = computeTrainMarkerScale(hsRun.baseScale, 8.5, true);
  assert.ok(lowZoomScale < midZoomScale && midZoomScale < highZoomScale);
  assert.ok(highlightedScale > midZoomScale);
});


test('train feature retention expires against the injected monotonic clock', async () => {
  let now = 0;
  const controller = await createTrainLayerHarness(await createTrainLayerCore(), { now: () => now, localTimeMinutes: () => 720 });
  controller.setHighlightedTrain('CR:G1');
  controller.updateTrainFeatures(50);
  const original = controller.trainFeatures.get('CR:G1@0')!.feature;
  controller.updateTrainFeatures(350);
  assert.equal(controller.trainFeatures.get('CR:G1@0')!.hidden, true);
  now = 14_999;
  controller.updateTrainFeatures(350);
  assert.equal(controller.trainFeatures.get('CR:G1@0')!.feature, original);
  now = 15_000;
  controller.updateTrainFeatures(350);
  assert.equal(controller.trainFeatures.size, 0);
  assert.equal(controller.layer.getSource()?.getFeatures().length, 0);
});

// 播放调度
/**
 * 功能：使用真实 controller 时钟逻辑和确定的浏览器显隐/interval 驱动测试。
 * 输入：图层初始显隐；输出：ticker、controller、可控时钟、timer 与清理方法。
 * 副作用：按实例注入时钟、显隐与调度；restore 清除本实例 timer 和监听。
 */
function createTickerHarness(visible = true) {
  const clock = { now: 1000, localTimeMinutes: 720 };
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const page = Object.assign(new EventTarget(), { hidden: false });
  const addListener = page.addEventListener.bind(page);
  const removeListener = page.removeEventListener.bind(page);
  page.addEventListener = (type, listener, options) => {
    if (type === 'visibilitychange' && listener) listeners.add(listener);
    addListener(type, listener, options);
  };
  page.removeEventListener = (type, listener, options) => {
    if (type === 'visibilitychange' && listener) listeners.delete(listener);
    removeListener(type, listener, options);
  };
  const environment = {
    clock: { now: () => clock.now, localTimeMinutes: () => clock.localTimeMinutes },
    visibility: {
      isHidden: () => page.hidden,
      subscribe: (listener: () => void) => {
        page.addEventListener('visibilitychange', listener);
        return () => page.removeEventListener('visibilitychange', listener);
      },
    },
    scheduler: {
      repeat: (callback: () => void) => {
        const id = ++nextTimer;
        timers.set(id, callback);
        return () => { timers.delete(id); };
      },
    },
  };
  const frames: number[] = [];

  /** 构造时间控件的最小 DOM 边界；tick、显隐和时钟恢复均执行真实 controller 方法。 */
  const createController = (isVisible: boolean): TrainLayerController => {
    const layer = new VectorLayer({ source: new VectorSource() });
    layer.setVisible(isVisible);
    return Object.assign(Object.create(TrainLayerController.prototype) as TrainLayerController, {
      clock: environment.clock, isPageHidden: environment.visibility.isHidden,
      layer, trainLayerVisible: isVisible, trainLayerTime: 720, trainLayerTimeFactorLevel: 1,
      trainLayerTimeFactorMap: [0, 1, 2, 5, 10, 20, 50, 100, 200, 500],
      lastUpdateTime: clock.now, lastRenderedTrainLayerTime: null, lastRenderedTrainHighLight: null,
      trainHighLight: null, visibilityChangeListener: null,
      timeLabel: { innerText: '' },
      timeSlider: { value: '720', style: { display: 'none' }, setAttribute: () => {} },
      timeSliderToggleButton: { setAttribute: () => {}, title: '' },
      timeControlsContainer: { style: { display: 'none' } },
      controlElement: { style: { display: 'none' } }, controlHostElement: null,
      updateTrainFeatures: (time: number) => { frames.push(time); },
    });
  };
  let controller = createController(visible);
  const ticker = createTrainLayerTicker({ environment, trainLayerService: { get: () => controller } });

  return {
    ticker, clock, timers, listeners, page, frames,
    get controller() { return controller; },
    replaceController: (nextVisible: boolean) => { controller = createController(nextVisible); },
    setPageHidden: (hidden: boolean) => {
      page.hidden = hidden;
      page.dispatchEvent(new Event('visibilitychange'));
    },
    runTimer: () => { [...timers.values()].forEach((callback) => callback()); },
    restore: () => {
      ticker.disposeTrainLayerTicker();
    },
  };
}

test('background pages keep no train timer and catch up once when visible again', () => {
  const env = createTickerHarness();
  try {
    env.ticker.startTrainLayerTicker();
    env.controller.tick(true, 720);
    env.frames.length = 0;
    assert.equal(env.timers.size, 1);
    const queuedCallback = [...env.timers.values()][0]!;
    env.setPageHidden(true);
    assert.equal(env.timers.size, 0);
    assert.equal(env.ticker.isTrainLayerTickerRunning(), true);
    env.clock.now += 60000;
    queuedCallback();
    assert.deepEqual(env.frames, []);
    assert.equal(env.controller.getCurrentTime(), 720);
    env.setPageHidden(false);
    assert.deepEqual(env.frames, [721]);
    assert.equal(env.controller.getCurrentTime(), 721);
    assert.equal(env.timers.size, 1);
    env.setPageHidden(false);
    assert.deepEqual(env.frames, [721]);
    assert.equal(env.timers.size, 1);
  } finally {
    env.restore();
  }
});

test('closed train layers keep no timer and reopening resets to the injected wall clock', () => {
  const env = createTickerHarness(false);
  try {
    env.ticker.startTrainLayerTicker();
    assert.equal(env.timers.size, 0);
    assert.deepEqual(env.frames, []);
    env.controller.toggleVisibility();
    assert.equal(env.timers.size, 1);
    env.controller.tick(true, 720);
    env.controller.trainLayerTimeFactorLevel = 3;
    env.controller.toggleVisibility();
    assert.equal(env.timers.size, 0);
    env.clock.now += 2 * 60 * 60000;
    env.clock.localTimeMinutes += 120;
    env.runTimer();
    assert.equal(env.controller.getCurrentTime(), 720);
    env.controller.toggleVisibility();
    assert.equal(env.controller.getCurrentTime(), env.clock.localTimeMinutes);
    assert.equal(env.controller.trainLayerTimeFactor(), 1);
    assert.equal(env.timers.size, 1);
  } finally {
    env.restore();
  }
});

test('explicit stops disable automatic recovery and exclude only their own pause duration', () => {
  const env = createTickerHarness();
  try {
    env.ticker.startTrainLayerTicker();
    env.controller.tick(true, 720);
    env.controller.trainLayerTimeFactorLevel = 2;
    env.frames.length = 0;
    env.setPageHidden(true);
    env.clock.now += 60000;
    env.ticker.stopTrainLayerTicker();
    env.clock.now += 5000;
    env.ticker.stopTrainLayerTicker();
    env.clock.now += 5000;
    env.setPageHidden(false);
    assert.equal(env.timers.size, 0);
    assert.equal(env.ticker.isTrainLayerTickerRunning(), false);
    assert.deepEqual(env.frames, []);
    env.ticker.resumeTrainLayerTicker();
    assert.equal(env.controller.getCurrentTime(), 722, '后台一分钟应保留，显式停止十秒应排除');
    assert.equal(env.controller.trainLayerTimeFactor(), 2);
    assert.deepEqual(env.frames, [722]);
    assert.equal(env.timers.size, 1);
  } finally {
    env.restore();
  }
});

test('paused playback avoids position recalculation while sliders, highlights and reverse speed still work', () => {
  const env = createTickerHarness();
  try {
    env.ticker.startTrainLayerTicker();
    env.controller.tick(true, 720.123456);
    env.controller.trainLayerTimeFactorLevel = 0;
    env.frames.length = 0;
    env.clock.now += 60000;
    env.runTimer();
    assert.equal(env.controller.getCurrentTime(), 720.123456);
    assert.deepEqual(env.frames, []);
    env.controller.tick(true, 750);
    assert.deepEqual(env.frames, [750]);
    env.controller.setHighlightedTrain('CR:G1');
    env.clock.now += 100;
    env.runTimer();
    assert.deepEqual(env.frames, [750, 750]);
    env.controller.trainLayerTimeFactorLevel = -2;
    env.clock.now += 60000;
    env.runTimer();
    assert.equal(env.controller.getCurrentTime(), 748);
  } finally {
    env.restore();
  }
});

test('forced background refreshes advance the clock and preserve highlights without drawing', () => {
  const env = createTickerHarness();
  try {
    env.ticker.startTrainLayerTicker();
    env.controller.tick(true, 720);
    env.controller.trainLayerTimeFactorLevel = 2;
    env.frames.length = 0;
    env.setPageHidden(true);
    env.clock.now += 60000;
    env.controller.setHighlightedTrain('CR:G1');
    env.controller.refreshCurrentFrame();
    assert.equal(env.controller.getCurrentTime(), 722);
    assert.deepEqual(env.frames, []);
    env.clock.now += 60000;
    env.setPageHidden(false);
    assert.equal(env.controller.getCurrentTime(), 724);
    assert.equal(env.controller.trainHighLight, 'CR:G1');
    assert.deepEqual(env.frames, [724]);
  } finally {
    env.restore();
  }
});

test('ticker disposal releases old listeners and retry binds only the replacement controller', () => {
  const env = createTickerHarness();
  try {
    env.ticker.startTrainLayerTicker();
    env.ticker.startTrainLayerTicker();
    const oldController = env.controller;
    assert.equal(env.timers.size, 1);
    assert.equal(env.listeners.size, 1);
    env.setPageHidden(true);
    env.ticker.disposeTrainLayerTicker();
    assert.equal(env.timers.size, 0);
    assert.equal(env.listeners.size, 0);
    assert.equal(oldController.visibilityChangeListener, null);
    env.setPageHidden(false);
    assert.equal(env.timers.size, 0);
    env.replaceController(true);
    env.ticker.startTrainLayerTicker();
    assert.equal(env.timers.size, 1);
    assert.equal(env.listeners.size, 1);
    assert.ok(env.controller.visibilityChangeListener);
    assert.equal(oldController.visibilityChangeListener, null);
  } finally {
    env.restore();
  }
});

test('concurrent playback runtimes own independent clocks, page visibility and timer cleanup', () => {
  const first = createTickerHarness();
  const second = createTickerHarness();
  const platformClock = globalThis.performance;
  try {
    first.ticker.startTrainLayerTicker(); second.ticker.startTrainLayerTicker();
    assert.equal(first.controller.getCurrentTime(), 720, 'initial time comes from the injected local clock');
    first.clock.now += 60_000; first.runTimer();
    assert.equal(first.controller.getCurrentTime(), 721);
    assert.equal(second.controller.getCurrentTime(), 720);
    first.setPageHidden(true);
    assert.equal(first.timers.size, 0); assert.equal(second.timers.size, 1);
    first.restore();
    assert.equal(first.listeners.size, 0); assert.equal(second.listeners.size, 1);
    second.clock.now += 120_000; second.runTimer();
    assert.equal(second.controller.getCurrentTime(), 722);
    assert.equal(globalThis.performance, platformClock);
  } finally { first.restore(); second.restore(); }
});
