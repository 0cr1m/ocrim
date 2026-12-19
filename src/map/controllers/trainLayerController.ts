import { getTrainDisplayName } from '../../../core/rules.ts';
import { Control } from 'ol/control.js';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import { intersects, wrapAndSliceX, type Extent } from 'ol/extent.js';
import type Projection from 'ol/proj/Projection.js';
import { getTrainPositions } from '../../../core/index.ts';
import type OLMap from 'ol/Map.js';
import type { TrainStyles } from '../styles/styleContracts.ts';
import type { CoreRuntime } from '../../../core/index.ts';
import type { TrainPosition } from '../../../core/index.ts';
import { TRAIN_LAYER_FRAME_INTERVAL_MS } from '../config/runtimeConfig.ts';
import { createBrowserPlaybackEnvironment, type PlaybackClock } from '../../platform/playbackEnvironment.ts';
import { formatChineseWeekday, formatIsoDateShort } from '../../shared/formatters.ts';
import type { TrainMarkerState } from '../styles/trainMarkerStyles.ts';
const TRAIN_LAYER_FEATURE_RETENTION_MS = 15 * 1000;
const TRAIN_MODEL_LABEL_PREFIXES = new Set(['X', 'G', 'T', 'K', 'C', 'S', 'D']);

function shouldShowTrainModelInLabel(train: { name: string; network?: string }): boolean {
  if (train.network === 'TR') return true;
  if (train.network === 'THSR') return false;
  const firstCode = train.name.split('/')[0]?.trim() ?? '';
  return firstCode.length > 0 && TRAIN_MODEL_LABEL_PREFIXES.has(firstCode.charAt(0).toUpperCase());
}

/** 列车点位频繁移动，绘制时一次性筛选视口范围，省去每个点的空间索引更新。 */
class TrainPositionSource extends VectorSource {
  constructor() {
    super({ useSpatialIndex: false });
  }

  override getFeaturesInExtent(extent: Extent, projection?: Projection): Feature[] {
    const extents = projection?.canWrapX() && this.getWrapX()
      ? wrapAndSliceX(extent, projection)
      : [extent];
    return this.getFeaturesCollection()!.getArray().filter((feature) => {
      const bounds = feature.getGeometry()?.getExtent();
      return bounds && extents.some((box) => intersects(box, bounds));
    });
  }
}

/**
 * 功能：将列车图层的分钟数格式化为时分秒。
 * 副作用：无。
 * @param {number} minutes
 * @returns {string}
 */
function formatTrainLayerTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.floor(minutes % 60);
  const s = Math.floor(minutes * 60 % 60);
  const hh = h < 10 ? '0' + h : String(h);
  const mm = m < 10 ? '0' + m : String(m);
  const ss = s < 10 ? '0' + s : String(s);
  return `${hh}:${mm}:${ss}`;
}

export interface TrainLayerDateInfo {
  activeDate: string | null;
  isCustomDate?: boolean;
  interactive?: boolean;
}

interface TrainLayerControllerParams {
  CF: TrainStyles;
  clock?: PlaybackClock;
  isPageHidden?: () => boolean;
}

interface TrainFeatureState {
  feature: Feature<Point>;
  styleBundle: ReturnType<TrainStyles['createTrainStyleBundle']>;
  visited: boolean;
  hidden: boolean;
  lastAngle: number;
  lastText: string;
  lastMarkerKey: string;
  lastSeenAt: number;
  hiddenAt: number | null;
}

interface ActiveTrainState {
  x: number;
  y: number;
  angle: number;
  text: string;
  markerState: TrainMarkerState;
  markerKey: string;
}

/**
 * 功能：管理列车图层状态、时间控件与列车要素刷新。
 * 副作用：
 * - 创建并维护 OpenLayers 列车图层与时间控件；
 * - 读写列车要素缓存；
 * - 在地图上显示/隐藏列车图层。
 */
export class TrainLayerController {
  CF: TrainStyles;
  readonly clock: PlaybackClock;
  readonly isPageHidden: () => boolean;
  map: OLMap | null;
  core: CoreRuntime | null;
  trainLayerVisible: boolean;
  trainFeatures: Map<string, TrainFeatureState>;
  trainLayerTime: number;
  trainLayerTimeFactorLevel: number;
  trainHighLight: string | null;
  lastUpdateTime: number;
  lastRenderedTrainLayerTime: number | null;
  lastRenderedTrainHighLight: string | null;
  controlHostElement: HTMLElement | null;
  isMountedAsOlControl: boolean;
  trainLayerTimeFactorMap: number[];
  layer: VectorLayer;
  controlElement: HTMLDivElement;
  timeControlsContainer: HTMLDivElement;
  timeSlider: HTMLInputElement;
  timeSliderToggleButton: HTMLButtonElement;
  speedLabel: HTMLSpanElement;
  dateButton: HTMLButtonElement;
  dateTextLabel: HTMLSpanElement;
  dateWeekdayLabel: HTMLSpanElement;
  timeLabel: HTMLSpanElement;
  control: Control;
  visibilityChangeListener: (() => void) | null;
  dateClickHandler: (() => void) | null;
  midnightCrossHandler: ((deltaDays: 1 | -1) => void) | null;

  /**
   * @param {TrainLayerControllerParams} params 样式能力与可选播放时钟、页面显隐读取。
   */
  constructor(params: TrainLayerControllerParams) {
    this.CF = params.CF;
    const environment = createBrowserPlaybackEnvironment();
    this.clock = params.clock ?? environment.clock;
    this.isPageHidden = params.isPageHidden ?? environment.visibility.isHidden;
    this.map = null;
    this.core = null;
    this.trainLayerVisible = false;
    this.trainFeatures = new Map();
    this.trainLayerTime = 0;
    this.trainLayerTimeFactorLevel = 1;
    this.trainHighLight = null;
    this.lastUpdateTime = 0;
    this.lastRenderedTrainLayerTime = null;
    this.lastRenderedTrainHighLight = null;
    this.controlHostElement = null;
    this.isMountedAsOlControl = false;
    this.visibilityChangeListener = null;
    this.dateClickHandler = null;
    this.midnightCrossHandler = null;
    this.trainLayerTimeFactorMap = [0, 1, 2, 5, 10, 20, 50, 100, 200, 500];

    this.layer = new VectorLayer({
      source: new TrainPositionSource(),
      zIndex: 60,
    });
    this.layer.setVisible(false);

    this.controlElement = document.createElement('div');
    this.controlElement.className = 'ol-unselectable ol-control-time-container';
    this.controlElement.style.display = 'none';

    this.timeControlsContainer = document.createElement('div');
    this.timeControlsContainer.className = 'ol-unselectable ol-control-time-subcontainer';
    this.timeControlsContainer.setAttribute('data-map-occlusion', '');
    this.timeControlsContainer.style.display = 'none';

    const scaleContainer = document.createElement('div');
    scaleContainer.id = 'scale-container';

    this.timeSlider = document.createElement('input');
    this.timeSlider.type = 'range';
    this.timeSlider.id = 'train-layer-time-slider';
    this.timeSlider.className = 'ol-control-time-slider';
    this.timeSlider.setAttribute('data-map-occlusion', '');
    this.timeSlider.min = '0';
    this.timeSlider.max = '1440';
    this.timeSlider.value = '720';
    this.timeSlider.step = '1';
    this.timeSlider.setAttribute('aria-label', '列车图层时间');
    this.timeSlider.setAttribute('aria-valuetext', formatTrainLayerTime(Number(this.timeSlider.value)));
    this.timeSlider.style.display = 'none';
    this.timeSlider.addEventListener('input', (event) => {
      const target = event.currentTarget;
      if (!(target instanceof HTMLInputElement)) return;
      const nextTime = Number.parseInt(target.value, 10);
      this.tick(true, nextTime);
    });

    this.speedLabel = document.createElement('span');
    this.speedLabel.className = 'ol-control-time-speed';
    this.speedLabel.innerText = '1x';

    const divider = document.createElement('span');
    divider.className = 'ol-control-time-divider';
    divider.setAttribute('aria-hidden', 'true');

    const clockGroup = document.createElement('div');
    clockGroup.className = 'ol-control-time-clock-group';

    this.dateButton = document.createElement('button');
    this.dateButton.type = 'button';
    this.dateButton.className = 'ol-control-time-date-btn';
    this.dateButton.setAttribute('data-date-picker-trigger', 'train');
    this.dateButton.setAttribute('aria-controls', 'date-picker-panel');
    this.dateButton.setAttribute('aria-expanded', 'false');
    this.dateButton.setAttribute('aria-label', '切换列车图层日期');
    this.dateButton.style.display = 'none';
    const dateSwap = document.createElement('span');
    dateSwap.className = 'ol-control-time-date-swap';
    this.dateTextLabel = document.createElement('span');
    this.dateTextLabel.className = 'ol-control-time-date-primary';
    this.dateWeekdayLabel = document.createElement('span');
    this.dateWeekdayLabel.className = 'ol-control-time-date-weekday';
    this.dateWeekdayLabel.setAttribute('aria-hidden', 'true');
    dateSwap.appendChild(this.dateTextLabel);
    dateSwap.appendChild(this.dateWeekdayLabel);
    this.dateButton.appendChild(dateSwap);
    this.dateButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this.dateClickHandler?.();
    });

    this.timeSliderToggleButton = document.createElement('button');
    this.timeSliderToggleButton.type = 'button';
    this.timeSliderToggleButton.className = 'ol-control-time-text-btn';
    this.timeSliderToggleButton.setAttribute('aria-controls', this.timeSlider.id);
    this.timeSliderToggleButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const isVisible = this.timeSlider.style.display === 'none';
      this.timeSlider.style.display = isVisible ? '' : 'none';
      this.syncTimeSliderToggleButton(isVisible);
    });

    this.timeLabel = document.createElement('span');
    this.timeLabel.className = 'ol-control-time-text';
    this.timeLabel.innerText = '--:--:--';
    this.timeSliderToggleButton.appendChild(this.timeLabel);
    this.syncTimeSliderToggleButton(false);

    clockGroup.appendChild(this.dateButton);
    clockGroup.appendChild(this.timeSliderToggleButton);

    const buttonL = this.createControlButton('rewind.svg', '减慢列车回放', () => {
      this.trainLayerTimeFactorLevel = Math.max(
        this.trainLayerTimeFactorLevel - 1,
        -(this.trainLayerTimeFactorMap.length - 1),
      );
    });
    const buttonM = this.createControlButton('pause.svg', '暂停列车回放', () => {
      this.trainLayerTimeFactorLevel = 0;
    });
    const buttonR = this.createControlButton('fast-forward.svg', '加快列车回放', () => {
      this.trainLayerTimeFactorLevel = Math.min(
        this.trainLayerTimeFactorLevel + 1,
        this.trainLayerTimeFactorMap.length - 1,
      );
    });

    this.controlElement.appendChild(this.timeSlider);
    this.controlElement.appendChild(this.timeControlsContainer);
    this.controlElement.appendChild(scaleContainer);

    this.timeControlsContainer.appendChild(buttonL);
    this.timeControlsContainer.appendChild(buttonM);
    this.timeControlsContainer.appendChild(buttonR);
    this.timeControlsContainer.appendChild(this.speedLabel);
    this.timeControlsContainer.appendChild(divider);
    this.timeControlsContainer.appendChild(clockGroup);

    this.control = new Control({ element: this.controlElement });
  }

  /**
   * 功能：同步时间控件容器与外部 slot 的显隐。
   * 副作用：修改 DOM display，避免关闭列车图层后底部浮层仍保留空白间距。
   * @returns {void}
   */
  syncControlVisibility() {
    const display = this.trainLayerVisible ? '' : 'none';
    this.controlElement.style.display = display;
    if (this.controlHostElement) {
      this.controlHostElement.style.display = display;
    }
  }

  /**
   * 功能：创建时间控制区按钮。
   * 副作用：创建 DOM 元素并绑定点击事件。
   * @param {string} iconName
   * @param {string} ariaLabel
   * @param {() => void} onClick
   * @returns {HTMLButtonElement}
   */
  createControlButton(iconName: string, ariaLabel: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', ariaLabel);
    button.title = ariaLabel;
    button.style.setProperty('mask-image', `url('img/${iconName}')`);
    button.style.setProperty('-webkit-mask-image', `url('img/${iconName}')`);
    button.addEventListener('click', onClick);
    return button;
  }

  /**
   * 功能：同步时间滑块开关按钮的可访问状态与名称。
   * 副作用：更新按钮的 aria-expanded、aria-label 与 title。
   * @param {boolean} isVisible
   * @returns {void}
   */
  syncTimeSliderToggleButton(isVisible: boolean): void {
    const label = isVisible ? '隐藏时间滑块' : '显示时间滑块';
    this.timeSliderToggleButton.setAttribute('aria-expanded', String(isVisible));
    this.timeSliderToggleButton.setAttribute('aria-label', label);
    this.timeSliderToggleButton.title = label;
    this.timeSliderToggleButton.classList?.toggle('is-open', isVisible);
  }

  /**
   * 功能：返回列车图层实例，供地图适配器挂载。
   * 副作用：无。
   * @returns {VectorLayer}
   */
  getLayer() {
    return this.layer;
  }

  /**
   * 功能：将 controller 绑定到地图实例并挂载时间控件。
   * 副作用：优先向 Vue 底部控件 slot 挂载时间控件，缺少 slot 时回退到 OpenLayers control。
   * @param {import('ol/Map').default} map
   * @returns {void}
   */
  attachToMap(map: OLMap): void {
    if (this.map && this.control && this.isMountedAsOlControl) {
      this.map.removeControl(this.control);
    }
    if (this.controlElement.parentElement) {
      this.controlElement.parentElement.removeChild(this.controlElement);
    }
    this.map = map;
    this.isMountedAsOlControl = false;
    this.controlHostElement = document.querySelector<HTMLElement>('[data-train-time-control-slot]');
    if (this.controlHostElement) {
      this.controlHostElement.appendChild(this.controlElement);
      this.syncControlVisibility();
      return;
    }

    this.map.addControl(this.control);
    this.isMountedAsOlControl = true;
    this.syncControlVisibility();
  }

  /**
   * 功能：设置列车图层依赖的 core runtime。
   * 副作用：更新内部引用。
   * @param {import('../../../core/index.ts').CoreRuntime | null} core
   * @returns {void}
   */
  setCore(core: CoreRuntime | null): void {
    this.core = core;
  }

  /**
   * 功能：读取列车图层当前是否可见。
   * 副作用：无。
   * @returns {boolean}
   */
  isVisible() {
    return this.trainLayerVisible;
  }

  /**
   * 功能：设置 ticker 使用的唯一显隐监听，移除时传 null。
   * 输入：显隐变化回调；输出：无；副作用：替换旧回调，不立即触发。
   */
  setVisibilityChangeListener(listener: (() => void) | null): void {
    this.visibilityChangeListener = listener;
  }

  /**
   * 功能：切换列车图层可见性，并同步时间控件状态。
   * 副作用：更新图层、控件显隐，并可能触发一次重绘。
   * @returns {boolean}
   */
  toggleVisibility() {
    if (this.trainLayerVisible) {
      this.layer.setVisible(false);
      this.trainLayerVisible = false;
      this.timeControlsContainer.style.display = 'none';
      this.timeSlider.style.display = 'none';
      this.syncTimeSliderToggleButton(false);
      this.syncControlVisibility();
      this.visibilityChangeListener?.();
      return this.trainLayerVisible;
    }

    this.trainLayerTimeFactorLevel = 1;
    this.layer.setVisible(true);
    this.trainLayerVisible = true;
    this.timeControlsContainer.style.display = '';
    this.syncControlVisibility();
    this.tick(true, null);
    this.visibilityChangeListener?.();
    return this.trainLayerVisible;
  }

  /**
   * 功能：设置列车图层底部日期胶囊文案与交互态。
   * 副作用：更新日期按钮的文案、显示状态与可访问属性。
   */
  setDateInfo(info: TrainLayerDateInfo): void {
    if (!this.dateButton) return;
    if (!info.activeDate) {
      this.dateButton.style.display = 'none';
      if (this.dateTextLabel) this.dateTextLabel.textContent = '';
      if (this.dateWeekdayLabel) this.dateWeekdayLabel.textContent = '';
      this.dateButton.removeAttribute('data-active-date');
      this.dateButton.classList.remove('has-custom-date', 'has-weekday');
      return;
    }
    const shortLabel = formatIsoDateShort(info.activeDate);
    const weekdayLabel = formatChineseWeekday(info.activeDate);
    this.dateButton.style.display = '';
    if (this.dateTextLabel) this.dateTextLabel.textContent = shortLabel;
    if (this.dateWeekdayLabel) this.dateWeekdayLabel.textContent = weekdayLabel;
    this.dateButton.setAttribute('data-active-date', info.activeDate);
    this.dateButton.classList.toggle('has-custom-date', Boolean(info.isCustomDate));
    this.dateButton.classList.toggle('has-weekday', Boolean(weekdayLabel));
    const interactive = info.interactive !== false;
    this.dateButton.disabled = !interactive;
    const dateWithWeekday = weekdayLabel ? `${info.activeDate} ${weekdayLabel}` : info.activeDate;
    const tooltip = interactive
      ? `切换开行日期（当前：${dateWithWeekday}）`
      : `当前开行日期：${dateWithWeekday}`;
    this.dateButton.title = tooltip;
    this.dateButton.setAttribute('aria-label', tooltip);
  }

  /**
   * 功能：同步底部日期按钮的日期浮层展开态。
   * 副作用：更新按钮 `aria-expanded` 与激活样式。
   */
  setDatePickerOpen(open: boolean): void {
    if (open && this.timeSlider && this.timeSlider.style.display !== 'none') {
      this.timeSlider.style.display = 'none';
      this.syncTimeSliderToggleButton(false);
    }
    if (!this.dateButton) return;
    this.dateButton.setAttribute('aria-expanded', String(open));
    this.dateButton.classList.toggle('is-open', open);
  }

  /**
   * 功能：注册点击底部日期按钮的回调，传入 null 解绑。
   * 副作用：替换内部回调引用。
   */
  setDateClickHandler(handler: (() => void) | null): void {
    this.dateClickHandler = handler;
  }

  /**
   * 功能：注册回放跨过午夜（00:00 / 24:00）时的切日回调，传入 null 解绑。
   * 副作用：替换内部回调引用。
   */
  setMidnightCrossHandler(handler: ((deltaDays: 1 | -1) => void) | null): void {
    this.midnightCrossHandler = handler;
  }

  /**
   * 功能：读取当前高亮过滤的车次 ID。
   * 副作用：无。
   */
  getHighlightedTrain(): string | null {
    return this.trainHighLight;
  }

  /**
   * 功能：设置列车高亮过滤车次。
   * 副作用：更新内部高亮状态。
   * @param {string | null | undefined} trainId
   * @returns {void}
   */
  setHighlightedTrain(trainId: string | null | undefined): void {
    this.trainHighLight = trainId || null;
  }

  /**
   * 功能：清空列车高亮过滤条件。
   * 副作用：更新内部高亮状态。
   * @returns {void}
   */
  clearHighlightedTrain() {
    this.trainHighLight = null;
  }

  /**
   * 功能：读取当前列车图层时间。
   * 副作用：无。
   * @returns {number}
   */
  getCurrentTime() {
    return this.trainLayerTime;
  }

  /**
   * 功能：从播放时钟中排除显式停止 ticker 的时长，保留此前的后台时长。
   * 输入：非负的停止时长（毫秒）；输出：无；副作用：平移 lastUpdateTime。
   * 边界：停止期间滑块重设了时钟时，参考点不超过恢复时刻。
   * @returns {void}
   */
  shiftUpdateClock(milliseconds: number): void {
    this.lastUpdateTime = Math.min(this.clock.now(), this.lastUpdateTime + milliseconds);
  }

  /**
   * 功能：按当前时间强制刷新一次列车图层。
   * 副作用：触发列车要素重绘。
   * @returns {void}
   */
  refreshCurrentFrame() {
    this.tick(false, null, true);
  }

  /**
   * 功能：清空列车图层缓存的 feature 和样式包，释放长生命周期对象。
   * 副作用：会清空 `layer` 的 source，并重置相关缓存字段。
   * @returns {void}
   */
  clearFeatures() {
    const source = this.layer?.getSource?.();
    this.trainFeatures.forEach((trainFeature) => {
      trainFeature?.feature?.setStyle?.(undefined);
    });
    this.trainFeatures.clear();
    source?.clear?.(true);
    this.lastRenderedTrainLayerTime = null;
    this.lastRenderedTrainHighLight = null;
  }

  /**
   * 功能：计算当前列车图层的时间倍率。
   * 副作用：无。
   * @returns {number}
   */
  trainLayerTimeFactor() {
    const factor = this.trainLayerTimeFactorLevel < 0
      ? this.trainLayerTimeFactorMap[-this.trainLayerTimeFactorLevel]
      : this.trainLayerTimeFactorMap[this.trainLayerTimeFactorLevel];
    return (this.trainLayerTimeFactorLevel < 0 ? -1 : 1) * (factor ?? 1);
  }

  /**
   * 功能：按当前时钟推进列车图层，并在需要时重绘。
   * 副作用：更新 `trainLayerTime/lastUpdateTime`，并可能重绘列车要素。
   * @param {boolean} init
   * @param {number | null} initTime
   * @param {boolean} [forceRefresh=false] 强制刷新时保留播放时钟；后台仍不绘制。
   * @returns {void}
   */
  tick(init: boolean, initTime: number | null, forceRefresh = false): void {
    const formatScale = (factor: number | null | undefined): string => {
      let label = factor === null || factor === undefined ? '' : String(factor);
      if (label.length < 4) label = label.padStart(4, ' ');
      return label + 'x';
    };

    const now = this.clock.now();

    if (init) {
      if (initTime === null || initTime === undefined) {
        this.trainLayerTime = this.clock.localTimeMinutes();
      } else {
        this.trainLayerTime = initTime;
      }
    } else {
      if (!forceRefresh && now - this.lastUpdateTime < TRAIN_LAYER_FRAME_INTERVAL_MS) return;
      if (!this.trainLayerVisible) return;

      const factor = this.trainLayerTimeFactor();
      if (factor !== 0) {
        const deltaMinutes = factor * (now - this.lastUpdateTime) / 60000;
        const rawNext = this.trainLayerTime + deltaMinutes;
        const crossedDays = rawNext >= 1440 ? 1 : rawNext < 0 ? -1 : 0;
        this.trainLayerTime = (rawNext % 1440 + 1440) % 1440;
        if (crossedDays !== 0) {
          this.midnightCrossHandler?.(crossedDays);
        }
      }
    }

    const shouldCheckRefresh = init || forceRefresh || (now - this.lastUpdateTime >= TRAIN_LAYER_FRAME_INTERVAL_MS);
    this.lastUpdateTime = now;
    const scaleText = `${this.trainLayerTimeFactor()}x`;
    const clockText = formatTrainLayerTime(this.trainLayerTime);
    if (this.speedLabel) {
      this.speedLabel.innerText = scaleText;
      this.timeLabel.innerText = clockText;
    } else {
      this.timeLabel.innerText = `${formatScale(this.trainLayerTimeFactor())} ${clockText}`;
    }
    this.timeSlider.value = String(this.trainLayerTime);
    this.timeSlider.setAttribute('aria-valuetext', formatTrainLayerTime(this.trainLayerTime));
    if (!this.trainLayerVisible || this.isPageHidden()) {
      return;
    }
    const shouldRefresh = shouldCheckRefresh && (
      init
      || forceRefresh
      || this.lastRenderedTrainLayerTime !== this.trainLayerTime
      || this.lastRenderedTrainHighLight !== this.trainHighLight
    );
    if (shouldRefresh) {
      this.updateTrainFeatures(this.trainLayerTime);
      this.lastRenderedTrainLayerTime = this.trainLayerTime;
      this.lastRenderedTrainHighLight = this.trainHighLight;
    }
  }

  /**
   * 功能：按给定时间刷新列车要素位置与标签。
   * 副作用：更新/新增/删除列车要素与样式。
   * @param {number} time
   * @returns {void}
   */
  updateTrainFeatures(time: number): void {
    const time2text = (value: number | null | undefined): string => {
      if (value === undefined || value === null) return '--:--';
      const h = Math.floor(value % 1440 / 60);
      const m = Math.floor(value % 60);
      const hh = h < 10 ? '0' + h : String(h);
      const mm = m < 10 ? '0' + m : String(m);
      return `${hh}:${mm}`;
    };

    const now = this.clock.now();
    const trainLayerSource = this.layer.getSource();
    const newFeatures: Feature[] = [];
    const stationTrains: Record<string, Array<{ id: string, text: string, val: string }>> = {};
    const activeTrainStates = new Map<string, ActiveTrainState>();

    const core = this.core;
    const trainsMap = core?.trains?.trainsMap;
    if (!trainsMap) return;

    const isSingleHighlighted = Boolean(this.trainHighLight);

    const highlightedTrain = this.trainHighLight ? trainsMap.get(this.trainHighLight) : null;
    const trainEntries = this.trainHighLight
      ? highlightedTrain ? [[this.trainHighLight, highlightedTrain] as const] : []
      : trainsMap.entries();
    for (const [trainId, train] of trainEntries) {
      const positions = getTrainPositions(core, trainId, time);
      if (positions.length === 0) continue;
      const schedule = train.stops;
      if (schedule.length === 0) continue;
      const firstStop = schedule[0]!;
      const lastStop = schedule[schedule.length - 1]!;
      const isHighSpeed = train.highSpeed === 1;
      const trainModelText = shouldShowTrainModelInLabel(train) && typeof train.type === 'string'
        ? train.type.trim()
        : '';
      const trainModelLine = trainModelText ? `${trainModelText}\n` : '';
      const labelPrefix = `${getTrainDisplayName(train.name, train.numberFull)}\n${firstStop.station} → ${lastStop.station}\n${trainModelLine}`;

      positions.forEach((position: TrainPosition) => {
        const id = `${trainId}@${position.date}`;
        const isRunning = position.status === 'r';
        const markerState: TrainMarkerState = {
          highSpeed: isHighSpeed,
          running: isRunning,
          highlighted: isSingleHighlighted,
        };
        const markerKey = `${isHighSpeed ? 1 : 0}:${isRunning ? 1 : 0}:${isSingleHighlighted ? 1 : 0}`;
        const trainState: ActiveTrainState = {
          x: position.x,
          y: position.y,
          angle: Math.PI / 2 - position.arg,
          text: '',
          markerState,
          markerKey,
        };

        let text2: string;
        let val: string;
        const currentStop = schedule[position.nextStation];
        if (!currentStop) return;
        if (position.status === 'r') {
          text2 = `[${currentStop.station} ${time2text(currentStop.arrive) + '到'}]`;
          trainState.text = labelPrefix + text2;
        } else {
          if (position.nextStation === schedule.length - 1) {
            text2 = '终到';
            val = '00:00';
          } else {
            const nextStop = schedule[position.nextStation + 1];
            if (!nextStop) return;
            text2 = `[${nextStop.station} ${time2text(currentStop.leave) + '发'}]`;
            val = time2text(currentStop.leave);
          }

          if (!stationTrains[currentStop.station]) {
            stationTrains[currentStop.station] = [];
          }
          stationTrains[currentStop.station]!.push({
            id,
            text: labelPrefix + text2,
            val,
          });
        }

        activeTrainStates.set(id, trainState);
      });
    }

    Object.values(stationTrains).forEach((trains) => {
      trains.sort((left, right) => left.val.localeCompare(right.val));
      const firstTrain = trains[0];
      if (!firstTrain) return;
      const primaryTrain = activeTrainStates.get(firstTrain.id);
      if (primaryTrain) {
        primaryTrain.text = trains.map((item) => item.text).join('\n');
      }
    });

    let needsLayerRedraw = false;
    activeTrainStates.forEach((trainState, id) => {
      const existingTrain = this.trainFeatures.get(id);
      if (existingTrain) {
        existingTrain.visited = true;
        existingTrain.lastSeenAt = now;
        const { feature, styleBundle } = existingTrain;
        const wasHidden = existingTrain.hidden;
        if (wasHidden) {
          feature.set('hidden', false, true);
          existingTrain.hidden = false;
          existingTrain.hiddenAt = null;
        }
        const styleChanged = existingTrain.lastAngle !== trainState.angle
          || existingTrain.lastText !== trainState.text
          || existingTrain.lastMarkerKey !== trainState.markerKey;
        if (styleChanged) {
          this.CF.updateTrainStyleBundle(
            styleBundle,
            trainState.angle,
            trainState.text,
            trainState.markerState,
          );
          existingTrain.lastAngle = trainState.angle;
          existingTrain.lastText = trainState.text;
          existingTrain.lastMarkerKey = trainState.markerKey;
        }

        const geometry = feature.getGeometry();
        const coordinates = geometry?.getFlatCoordinates();
        // 坐标变化会通知图层；仅样式或显隐变化时合并到帧末单次触发图层重绘，避免上千次独立事件风暴。
        if (geometry && (coordinates?.[0] !== trainState.x || coordinates?.[1] !== trainState.y)) {
          geometry.setCoordinates([trainState.x, trainState.y]);
        } else if (wasHidden || styleChanged) {
          needsLayerRedraw = true;
        }
        return;
      }

      const styleBundle = this.CF.createTrainStyleBundle(trainState.markerState);
      this.CF.updateTrainStyleBundle(
        styleBundle,
        trainState.angle,
        trainState.text,
        trainState.markerState,
      );
      const feature = new Feature({
        geometry: new Point([trainState.x, trainState.y]),
        type: 'train',
        id,
        hidden: false,
      });
      feature.setStyle(this.CF.trainStyle(
        styleBundle,
        9,
        () => this.map?.getView()?.getZoom() ?? 0,
      ));

      this.trainFeatures.set(id, {
        feature,
        styleBundle,
        visited: true,
        hidden: false,
        lastAngle: trainState.angle,
        lastText: trainState.text,
        lastMarkerKey: trainState.markerKey,
        lastSeenAt: now,
        hiddenAt: null,
      });
      newFeatures.push(feature);
    });

    const staleTrainIds: string[] = [];
    this.trainFeatures.forEach((item, id) => {
      if (!item.visited) {
        if (!item.hidden) {
          item.feature.set('hidden', true, true);
          item.hidden = true;
          item.hiddenAt = now;
          item.feature.changed();
        }
        if (
          Number.isFinite(item.hiddenAt)
          && item.hiddenAt !== null
          && now - item.hiddenAt >= TRAIN_LAYER_FEATURE_RETENTION_MS
        ) {
          staleTrainIds.push(id);
        }
      } else {
        item.visited = false;
      }
    });

    staleTrainIds.forEach((id) => {
      const staleTrain = this.trainFeatures.get(id);
      if (!staleTrain) return;
      trainLayerSource?.removeFeature?.(staleTrain.feature);
      staleTrain.feature?.setStyle?.(undefined);
      this.trainFeatures.delete(id);
    });

    if (newFeatures.length > 0) {
      trainLayerSource?.addFeatures?.(newFeatures);
    } else if (needsLayerRedraw) {
      this.layer.changed();
    }
  }

  /**
   * 功能：释放列车 controller 持有的图层、控件与缓存资源。
   * 副作用：会清空图层 source、移除时间控件 DOM 并断开地图引用。
   * @returns {Promise<void>}
   */
  async destroy() {
    this.trainLayerVisible = false;
    this.visibilityChangeListener?.();
    this.visibilityChangeListener = null;
    this.dateClickHandler = null;
    this.midnightCrossHandler = null;
    this.clearHighlightedTrain();
    this.clearFeatures();
    if (this.map && this.control && this.isMountedAsOlControl) {
      this.map.removeControl(this.control);
    }
    if (this.controlElement.parentElement) {
      this.controlElement.parentElement.removeChild(this.controlElement);
    }
    this.layer?.getSource?.()?.clear?.(true);
    this.layer?.setVisible?.(false);
    this.controlHostElement = null;
    this.isMountedAsOlControl = false;
    this.map = null;
  }
}
