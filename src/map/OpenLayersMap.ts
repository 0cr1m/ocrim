import olMap from 'ol/Map.js';
import olView from 'ol/View.js';
import { fromLonLat } from 'ol/proj.js';
import VectorLayer from 'ol/layer/Vector.js';
import VectorSource from 'ol/source/Vector.js';
import Feature from 'ol/Feature.js';
import type BaseLayer from 'ol/layer/Base.js';
import { defaults as defaultControls } from 'ol/control.js';
import ScaleLine from 'ol/control/ScaleLine.js';

import type { ArrowGroup, FocusHighlightOptions, MapPresentationPort, WayHighlightOptions } from './ports.ts';
import type { RoutePathSelection } from '../presentation/routeTypes.ts';
import { collectUniqueWayIds } from '../presentation/route.ts';
import {
  clearContextHighlightOverlay,
  focusHighlightOverlay,
  highlightConnectingLinesOverlay,
  highlightTemporaryRailgoGeometryOverlay, // TEMP_RAILGO_GEOMETRY：临时参考线。
  highlightLineOverlay,
  highlightTrainArrivalRangeOverlay,
  resetHighlightOverlay,
  softenHighlightOverlay,
} from './runtime/highlightOverlay.ts';
import {
  refreshMapLayers,
} from './runtime/layerRefresh.ts';
import {
  placeTextLabels,
  refreshTextLabels as refreshPlacedTextLabels,
} from './runtime/textPlacement.ts';
import type { HighlightTextPlacementStop } from './runtime/textPlacement.ts';
import type { MapStyleFactory } from './styles/styleFactory.ts';
import type { Coord2D } from '../../core/index.ts';
import type { CoreRuntime } from '../../core/index.ts';
import type { LayerRuntimeState } from './layers/layerTypes.ts';
import { updateFeatureStyle } from './layers/layerRuntime.ts';

interface MapAttachedController {
  getLayer: () => BaseLayer;
  attachToMap: (map: olMap) => void;
}

interface TrainMapController extends MapAttachedController {
  clearHighlightedTrain: () => void;
}

export class OLMap implements MapPresentationPort {
  CF: MapStyleFactory;
  viewportSize: [number, number];
  core: CoreRuntime | null;
  layerState: LayerRuntimeState | null;
  highlight: boolean;
  clonedFeatures: Feature[];
  contextHighlightFeatures: Feature[];
  ArrowLineGroups: ArrowGroup[];
  ArrowFeatures: Feature[];
  TextPlacementStops: HighlightTextPlacementStop[];
  TextPlacementNodes: Coord2D[];
  compressed_Linelayers: VectorLayer[] | null;
  Pointlayers: VectorLayer[] | null;
  nonPassengerRailwayPointLayer: VectorLayer | null;
  isRebuildingStyleLayers: boolean;
  handleDetailedLineBatch: () => void;
  trainController: TrainMapController | null;
  locationController: MapAttachedController | null;
  baseLayer: ReturnType<MapStyleFactory['getBaseLayer']>;
  contextHighlightLayer: VectorLayer<VectorSource>;
  highlightLayer: VectorLayer<VectorSource>;
  olmap: olMap;

  /**
   * @param {import('./styles/styleFactory.ts').MapStyleFactory} CF
   * @param {{
   *   trainController?: { getLayer: () => import('ol/layer/Vector').default, attachToMap: (map: import('ol/Map').default) => void, clearHighlightedTrain: () => void } | null,
   *   locationController?: { getLayer: () => import('ol/layer/Vector').default, attachToMap: (map: import('ol/Map').default) => void } | null,
   * }} [options]
   */
  constructor(CF: MapStyleFactory, options: {
    viewportSize?: [number, number];
    trainController?: TrainMapController | null,
    locationController?: MapAttachedController | null,
  } = {}) {
    this.CF = CF;
    this.viewportSize = options.viewportSize ?? [0, 0];
    this.core = null;
    this.layerState = null;
    this.highlight = false;
    this.clonedFeatures = [];
    this.contextHighlightFeatures = [];
    this.ArrowLineGroups = [];
    this.ArrowFeatures = [];
    this.TextPlacementStops = [];
    this.TextPlacementNodes = [];
    this.compressed_Linelayers = null;
    this.Pointlayers = null;
    this.nonPassengerRailwayPointLayer = null;
    this.isRebuildingStyleLayers = false;
    this.handleDetailedLineBatch = () => this.refresh();
    this.trainController = options.trainController || null;
    this.locationController = options.locationController || null;

    this.baseLayer = this.CF.getBaseLayer();

    this.contextHighlightLayer = new VectorLayer({
      source: new VectorSource(),
      zIndex: 18,
      opacity: 0.38,
      renderBuffer: 24,
      className: 'ol-layer ocrim-route-context-layer',
    });
    this.contextHighlightLayer.set('interactive', false);

    this.highlightLayer = new VectorLayer({
      source: new VectorSource(),
      zIndex: 50,
    });

    const runtimeLayers: BaseLayer[] = [
      this.baseLayer,
      this.contextHighlightLayer,
      this.highlightLayer,
    ];
    const trainLayer = this.trainController?.getLayer();
    const locationLayer = this.locationController?.getLayer();
    if (trainLayer) runtimeLayers.push(trainLayer);
    if (locationLayer) runtimeLayers.push(locationLayer);

    const scaleSlot = document.querySelector<HTMLElement>('[data-map-scale-slot]');

    this.olmap = new olMap({
      target: 'map',
      layers: runtimeLayers,
      view: new olView({
        center: fromLonLat([115, 31]),
        zoom: 6,
        enableRotation: false,
      }),
      controls: defaultControls({
        zoom: false,
        attributionOptions: {
          collapsible: true, collapsed: true, tipLabel: '数据来源',
          target: document.querySelector<HTMLElement>('[data-map-attribution-slot]') || undefined,
        },
      }).extend([
        new ScaleLine({
          units: 'metric',
          minWidth: 64,
          maxWidth: 112,
          ...(scaleSlot ? { target: scaleSlot } : {}),
        }),
      ]),
    });

    this.trainController?.attachToMap(this.olmap);
    this.locationController?.attachToMap(this.olmap);
  }

  /**
   * 功能：按当前缩放与高亮状态刷新图层显隐、透明度和箭头覆盖。
   * 副作用：直接修改图层可见性与样式状态。
   * @returns {void}
   */
  refresh() {
    refreshMapLayers(this);
  }

  /** 后台计算在拖拽、缩放和视图动画期间优先让出一次绘制。 */
  hasActiveInteraction(): boolean {
    const view = this.olmap?.getView();
    return Boolean(view && (view.getInteracting() || view.getAnimating()));
  }

  /**
   * 功能：按当前配置重新应用已加载线路的样式，无参数、无返回值。
   * 副作用与边界：更新简化与详细线路 feature 样式并刷新地图；图层未就绪时跳过。
   */
  refreshLineStyles(): void {
    if (!this.layerState) return;
    updateFeatureStyle(this.CF, this.layerState.featureMap.SL);
    updateFeatureStyle(this.CF, this.layerState.featureMap.DL);
    this.refresh();
  }

  /**
   * 功能：把已装配好的 core runtime 绑定到地图适配器。
   * 副作用：替换当前实例持有的 `core` 引用。
   * @param {import('../../core/index.ts').CoreRuntime | null} core
   * @returns {void}
   */
  attachCore(core: CoreRuntime | null): void {
    this.core = core || null;
  }

  /**
   * 功能：把图层运行时状态绑定到地图适配器。
   * 副作用：替换当前实例持有的 `layerState` 引用。
   * @param {ReturnType<typeof createLayerRuntime> | null} layerState
   * @returns {void}
   */
  attachLayerState(layerState: LayerRuntimeState | null): void {
    this.layerState = layerState || null;
  }

  /**
   * 功能：写入当前高亮路径的箭头渲染数据。
   * 输入：按独立路径分组的箭头节点，省略时清空；输出：无。
   * 副作用：替换当前实例持有的 `ArrowLineGroups`，不复制路径几何。
   * 边界与异常：空数组清空选择，无额外异常。
   * @param {import('./ports.ts').ArrowGroup[]} [groups=[]]
   * @returns {void}
   */
  setArrowSelection(groups: ArrowGroup[] = []): void {
    this.ArrowLineGroups = groups;
  }

  /**
   * 功能：清除当前挂载的样式图层引用。
   * 副作用：重置线路与点位图层引用字段。
   * @returns {void}
   */
  clearStyleLayerRefs() {
    this.compressed_Linelayers = null;
    this.Pointlayers = [];
    this.nonPassengerRailwayPointLayer = null;
  }

  /**
   * 功能：写入当前线路图层引用。
   * 副作用：替换 `compressed_Linelayers`。
   * @param {VectorLayer[] | null} layers
   * @returns {void}
   */
  setLineLayers(layers: VectorLayer[] | null): void {
    this.compressed_Linelayers = Array.isArray(layers) ? layers : null;
  }

  /**
   * 功能：写入当前站点图层引用。
   * 副作用：替换 `Pointlayers`。
   * @param {VectorLayer[] | null} layers
   * @returns {void}
   */
  setPointLayers(layers: VectorLayer[] | null): void {
    this.Pointlayers = Array.isArray(layers) ? layers : [];
  }

  /**
   * 功能：写入当前非客运点图层引用。
   * 副作用：替换 `nonPassengerRailwayPointLayer`。
   * @param {VectorLayer | null} layer
   * @returns {void}
   */
  setNonPassengerRailwayPointLayer(layer: VectorLayer | null): void {
    this.nonPassengerRailwayPointLayer = layer || null;
  }

  /**
   * 功能：清空高亮图层、箭头覆盖与列车高亮状态。
   * 副作用：修改高亮层 source 与相关高亮字段。
   * @returns {void}
   */
  resetHighlight() {
    resetHighlightOverlay(this);
    this.TextPlacementStops = [];
    this.TextPlacementNodes = [];
  }

  /**
   * 功能：仅清除地图上的柔化线路上下文，不影响当前强高亮。
   * 副作用：清空浅色高亮图层并刷新其运行时缓存。
   * @returns {boolean} 清除前是否存在浅色高亮
   */
  clearContextHighlight(): boolean {
    return clearContextHighlightOverlay(this);
  }

  /**
   * 功能：将当前强高亮降级为低层级柔化线路，并恢复普通地图显示。
   * 副作用：更新强高亮层、柔化上下文层和列车强调状态。
   * @returns {boolean} 是否生成了新的柔化线路上下文
   */
  softenHighlight(): boolean {
    const softened = softenHighlightOverlay(this);
    this.TextPlacementStops = [];
    this.TextPlacementNodes = [];
    return softened;
  }

  /**
   * 功能：按线路 ID 高亮；输入为领域 ID 和可选外观，输出无。
   * 副作用：在地图内部查找或构建线路要素，并写入高亮层；图层未装配时忽略。
   */
  highlightWay(wayId: number, options: WayHighlightOptions = {}): void {
    const features = this.layerState?.featureMap.DL;
    if (!features) return;
    highlightLineOverlay(this, features, wayId, options.color, options.width, options.zIndex);
  }

  /**
   * 功能：应用路径选择，按箭头、线路、缩放、标注的顺序更新地图。
   * 输入：查询提供的普通展示数据及可选视口信息；输出无。
   * 副作用：绘图并刷新；仅含步行时仍在标注产生站点高亮后刷新。
   */
  presentSelection(selection: RoutePathSelection, options: { focus?: FocusHighlightOptions } = {}): void {
    this.setArrowSelection(selection.arrowGroups);
    selection.highlightGroups.forEach((group, index) => {
      const appearance: WayHighlightOptions = { width: 4, zIndex: group.zIndex ?? (50 + index) };
      if (group.color !== undefined) appearance.color = group.color;
      collectUniqueWayIds(group.paths).forEach((wayId) => this.highlightWay(wayId, appearance));
    });
    if (selection.connectingLines?.length) highlightConnectingLinesOverlay(this, selection.connectingLines);
    // TEMP_RAILGO_GEOMETRY：必须先加入高亮层再 fit，让视口同时覆盖参考路径。
    if (selection.temporaryRailgoLines?.length) highlightTemporaryRailgoGeometryOverlay(this, selection.temporaryRailgoLines, selection.temporaryRailgoComparison);
    if (options.focus) this.focusHighlightLayer(options.focus);
    this.placeTexts(selection.labeledStops, selection.expandedNodes);
    this.refresh();
  }

  /**
   * 功能：按最佳偏移方向把站点文字高亮写入高亮层。
   * 副作用：向高亮图层新增站点标签要素。
   * @param {Array<{ id: string, name: string, centroid: Coord2D, pointStrokeColor?: string }>} stops
   * @param {Coord2D[]} nodes
   * @returns {void}
   */
  placeTexts(stops: Array<{ id: string, name: string, centroid: Coord2D, pointStrokeColor?: string }>, nodes: Coord2D[]): void {
    this.TextPlacementStops = stops.map((stop) => ({ ...stop }));
    this.TextPlacementNodes = nodes.map((node) => [node[0], node[1]]);
    placeTextLabels(this, stops, nodes);
  }

  /**
   * 功能：按当前视口像素重新安排现有高亮站名。
   * 副作用：更新高亮站点要素样式。
   */
  refreshTextLabels(): void {
    refreshPlacedTextLabels(this, this.TextPlacementStops, this.TextPlacementNodes);
  }

  /**
   * 功能：用浅色圆点标出列车可从当前查询站到达的车站。
   * 输入：稳定车站 ID 列表。
   * 输出：实际显示的标记数量。
   * 副作用：更新高亮覆盖层，但保持普通地图图层的可见性和透明度。
   */
  highlightTrainArrivalRange(stationIds: string[]): number {
    return highlightTrainArrivalRangeOverlay(this, stationIds);
  }

  /**
   * 功能：按高亮图层范围调整地图视口。
   * 副作用：直接调用 OpenLayers `fit` 更新视角。
   * @param {FocusHighlightOptions} options
   * @returns {void}
   */
  focusHighlightLayer(options: FocusHighlightOptions): void {
    focusHighlightOverlay(this, options);
  }

  /**
   * 功能：释放地图适配器持有的高亮层和 OpenLayers 目标节点。
   * 副作用：会清空高亮图层并解绑地图目标节点。
   * @returns {Promise<void>}
   */
  async destroy() {
    this.resetHighlight();
    this.clearStyleLayerRefs();
    this.attachCore(null);
    this.attachLayerState(null);
    this.contextHighlightLayer.getSource()?.clear(true);
    this.highlightLayer.getSource()?.clear(true);
    this.olmap.setTarget(undefined);
    this.trainController = null;
    this.locationController = null;
  }
}
