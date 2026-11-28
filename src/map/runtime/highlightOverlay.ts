import type { FocusHighlightOptions } from '../ports.ts';
import { isEmpty as extentIsEmpty } from 'ol/extent.js';
import Feature from 'ol/Feature.js';
import LineString from 'ol/geom/LineString.js';
// TEMP_RAILGO_GEOMETRY：临时参考线样式；移除同名功能时同时移除此两项导入。
import Style from 'ol/style/Style.js';
import Stroke from 'ol/style/Stroke.js';
import Point from 'ol/geom/Point.js';
import CircleStyle from 'ol/style/Circle.js';
import Fill from 'ol/style/Fill.js';
import type { TemporaryRailgoComparison } from '../../presentation/temporaryRailgoComparison.ts';

import { getDetailedLineHighlightFeatures } from '../layers/layerRuntime.ts';
import { debugLog } from '../../shared/logger.ts';
import type { Coord2D } from '../../../core/index.ts';
import type { LayerCoreRuntime } from '../layers/layerTypes.ts';
import type OLMap from 'ol/Map.js';
import type { Extent } from 'ol/extent.js';
import type { MapStyleFactory } from '../styles/styleFactory.ts';

interface HighlightLayerSource {
  removeFeature: (feature: Feature) => void;
  addFeature: (feature: Feature) => void;
  addFeatures: (features: Feature[]) => void;
  clear: () => void;
  getExtent: () => Extent | null;
}

interface HighlightLayer {
  getSource: () => HighlightLayerSource | null;
}

const HIGHLIGHT_ROLE_PROPERTY = 'ocrimHighlightRole';
const HIGHLIGHT_COLOR_PROPERTY = 'ocrimHighlightColor';
const HIGHLIGHT_WIDTH_PROPERTY = 'ocrimHighlightWidth';
const LINE_HIGHLIGHT_ROLE = 'line';
export const HIGHLIGHT_STATION_ID_PROPERTY = 'ocrimHighlightStationId';

export interface HighlightOverlayRuntime {
  layerState?: { featureMap?: { DL?: Map<number, Feature[]>; P?: Map<string, Feature> } } | null;
  core?: LayerCoreRuntime | null;
  CF: MapStyleFactory;
  viewportSize?: [number, number];
  clonedFeatures: Feature[];
  highlightLayer: HighlightLayer;
  contextHighlightFeatures?: Feature[];
  contextHighlightLayer?: HighlightLayer;
  trainController?: { clearHighlightedTrain?: () => void } | null;
  highlight: boolean;
  ArrowFeatures?: Feature[];
  setArrowSelection: () => void;
  olmap?: OLMap;
}

type FocusHighlightRuntime = HighlightOverlayRuntime & {
  olmap: OLMap;
  CF: MapStyleFactory;
  viewportSize?: [number, number];
};

type ViewPadding = [number, number, number, number];

const DESKTOP_CONTENT_WIDTH_OFFSET = 330;
const DESKTOP_LEFT_UI_INSET = 360;
const MOBILE_TOP_UI_INSET = 50;
const MOBILE_HORIZONTAL_MARGIN_MIN = 24;
const MIN_FOCUS_CONTENT_SIZE = 80;

/**
 * 功能：清空强高亮层以及只属于强高亮状态的箭头、站名和列车强调。
 * 副作用：修改强高亮 source 和 map runtime 状态；不影响柔化线路上下文层。
 */
function clearPrimaryHighlightOverlay(mapRuntime: HighlightOverlayRuntime): void {
  const source = mapRuntime.highlightLayer.getSource();
  mapRuntime.clonedFeatures.forEach((clonedFeature) => {
    source?.removeFeature(clonedFeature);
  });
  source?.clear();
  mapRuntime.clonedFeatures = [];
  mapRuntime.highlight = false;
  mapRuntime.setArrowSelection();
  mapRuntime.ArrowFeatures = [];
  mapRuntime.trainController?.clearHighlightedTrain?.();
}

/**
 * 功能：清除柔化线路上下文，并返回清除前是否存在浅色高亮。
 * 副作用：清空上下文高亮 source 与对应运行时缓存。
 */
export function clearContextHighlightOverlay(mapRuntime: HighlightOverlayRuntime): boolean {
  const hadContext = (mapRuntime.contextHighlightFeatures?.length || 0) > 0;
  mapRuntime.contextHighlightLayer?.getSource()?.clear();
  mapRuntime.contextHighlightFeatures = [];
  return hadContext;
}

/**
 * 功能：在优先保留 UI 硬占位的前提下约束单轴留白，避免可绘制区域为零或负数。
 * 副作用：无。
 * @param {number} size
 * @param {number} startMargin
 * @param {number} endMargin
 * @param {number} startInset
 * @param {number} endInset
 * @returns {[number, number]}
 */
function constrainAxisPadding(
  size: number,
  startMargin: number,
  endMargin: number,
  startInset: number,
  endInset: number
): [number, number] {
  const contentSize = Math.min(MIN_FOCUS_CONTENT_SIZE, size);
  const paddingBudget = Math.max(0, size - contentSize);
  const insetTotal = startInset + endInset;
  if (insetTotal >= paddingBudget) {
    const insetScale = insetTotal > 0 ? paddingBudget / insetTotal : 0;
    return [startInset * insetScale, endInset * insetScale];
  }

  const marginTotal = startMargin + endMargin;
  const marginBudget = paddingBudget - insetTotal;
  const marginScale = marginTotal > marginBudget && marginTotal > 0
    ? marginBudget / marginTotal
    : 1;
  return [
    startInset + startMargin * marginScale,
    endInset + endMargin * marginScale,
  ];
}

/**
 * 功能：按当前地图尺寸、终端布局和 UI 占位计算高亮视口留白。
 * 副作用：无。
 * @param {readonly number[] | undefined} mapSize
 * @param {FocusHighlightOptions} options
 * @returns {[number, number, number, number]}
 */
export function resolveFocusHighlightPadding(
  mapSize: readonly number[] | undefined,
  options: FocusHighlightOptions
): ViewPadding {
  const width = Math.max(0, Number(mapSize?.[0]) || 0);
  const height = Math.max(0, Number(mapSize?.[1]) || 0);
  const insets = options.insets || {};
  const topInset = Math.max(0, Number(insets.top) || 0);
  const rightInset = Math.max(0, Number(insets.right) || 0);
  const bottomInset = Math.max(0, Number(insets.bottom) || 0);
  const leftInset = Math.max(0, Number(insets.left) || 0);

  if (options.isMobile) {
    const horizontalMargin = Math.max(MOBILE_HORIZONTAL_MARGIN_MIN, Math.min(32, width * 0.08));
    const verticalMargin = Math.max(24, height * 0.025);
    const [left, right] = constrainAxisPadding(
      width,
      Math.max(0, horizontalMargin - leftInset),
      Math.max(4, horizontalMargin - rightInset),
      leftInset,
      rightInset,
    );
    const [top, bottom] = constrainAxisPadding(
      height,
      verticalMargin,
      verticalMargin,
      MOBILE_TOP_UI_INSET + topInset,
      bottomInset,
    );
    return [top, right, bottom, left];
  }

  const horizontalMargin = Math.max(24, (width - DESKTOP_CONTENT_WIDTH_OFFSET) * 0.06);
  const verticalMargin = Math.max(24, height * 0.04);
  const [left, right] = constrainAxisPadding(
    width,
    horizontalMargin,
    Math.max(8, horizontalMargin - rightInset),
    DESKTOP_LEFT_UI_INSET + leftInset,
    rightInset,
  );
  const [top, bottom] = constrainAxisPadding(
    height,
    verticalMargin,
    verticalMargin,
    topInset,
    bottomInset,
  );
  return [top, right, bottom, left];
}

/**
 * 功能：清空高亮图层、箭头覆盖与列车高亮状态。
 * 副作用：直接修改高亮层 source 与 map runtime 的高亮字段。
 * @param {{
 *   highlightLayer: import('ol/layer/Vector').default,
 *   clonedFeatures: import('ol/Feature').default[],
 *   setArrowSelection: () => void,
 *   ArrowFeatures: import('ol/Feature').default[],
 *   trainController?: { clearHighlightedTrain?: () => void } | null,
 *   highlight: boolean,
 * }} mapRuntime
 * @returns {void}
 */
export function resetHighlightOverlay(mapRuntime: HighlightOverlayRuntime): void {
  clearPrimaryHighlightOverlay(mapRuntime);
  clearContextHighlightOverlay(mapRuntime);
}

/**
 * 功能：把当前强高亮线路降级为信息面板存续期间的柔化地图上下文。
 * 输出：是否生成了新的线路上下文。
 * 副作用：替换柔化层内容，并清除强高亮中的线路、站名、箭头和列车强调。
 * 边界：当前没有线路强高亮时保留已有上下文，便于连续点击空白地图。
 */
export function softenHighlightOverlay(mapRuntime: HighlightOverlayRuntime): boolean {
  const contextSource = mapRuntime.contextHighlightLayer?.getSource();
  const contextFeatures = contextSource
    ? mapRuntime.clonedFeatures
      .filter((feature) => feature.get(HIGHLIGHT_ROLE_PROPERTY) === LINE_HIGHLIGHT_ROLE)
      .map((feature) => {
        const contextFeature = feature.clone();
        // TEMP_RAILGO_GEOMETRY：参考线柔化后仍保持细实线，不套用普通线路的宽描边。
        if (feature.get('TEMP_RAILGO_GEOMETRY') || feature.get('TEMP_RAILGO_DIFFERENCE')) {
          contextFeature.setStyle(feature.getStyle());
          return contextFeature;
        }
        const color = feature.get(HIGHLIGHT_COLOR_PROPERTY);
        const width = feature.get(HIGHLIGHT_WIDTH_PROPERTY);
        contextFeature.setStyle(mapRuntime.CF.contextLineStyle(
          typeof color === 'string' ? color : undefined,
          typeof width === 'number' ? width : undefined,
        ));
        return contextFeature;
      })
    : [];

  if (contextSource && contextFeatures.length > 0) {
    contextSource.clear();
    contextSource.addFeatures(contextFeatures);
    mapRuntime.contextHighlightFeatures = contextFeatures;
  }

  clearPrimaryHighlightOverlay(mapRuntime);
  return contextFeatures.length > 0;
}

/**
 * 功能：复制指定线路要素到高亮层，并允许按需覆盖颜色与层级。
 * 副作用：向高亮图层写入克隆要素，并打开高亮状态。
 * @param {{
 *   layerState?: { featureMap?: { DL?: Map<number, import('ol/Feature').default[]> } } | null,
 *   core?: import('../layers/layerRuntime.ts').LayerCoreRuntime | null,
 *   CF: import('../styles/styleFactory.ts').MapStyleFactory,
 *   clonedFeatures: import('ol/Feature').default[],
 *   highlightLayer: import('ol/layer/Vector').default,
 *   highlight: boolean,
 * }} mapRuntime
 * @param {Map<number, import('ol/Feature').default[]>} featureMap
 * @param {number} featureId
 * @param {string} [color]
 * @param {number} [width=4]
 * @param {number} [zIndex=50]
 * @returns {void}
 */
export function highlightLineOverlay(
  mapRuntime: HighlightOverlayRuntime,
  featureMap: Map<number, Feature[]>,
  featureId: number,
  color?: string,
  width = 4,
  zIndex = 50
): void {
  const features = featureMap === mapRuntime.layerState?.featureMap?.DL
    ? mapRuntime.core && getDetailedLineHighlightFeatures(mapRuntime.core, mapRuntime.CF, featureId)
    : featureMap.get(featureId);
  if (!features) return;

  features.forEach((feature) => {
    const highlightedFeatureCopy = feature.clone();
    mapRuntime.clonedFeatures.push(highlightedFeatureCopy);
    highlightedFeatureCopy.set(HIGHLIGHT_ROLE_PROPERTY, LINE_HIGHLIGHT_ROLE, true);
    highlightedFeatureCopy.set(
      HIGHLIGHT_COLOR_PROPERTY,
      color || mapRuntime.CF.config.highlightcolors.line,
      true,
    );
    highlightedFeatureCopy.set(HIGHLIGHT_WIDTH_PROPERTY, width, true);
    highlightedFeatureCopy.setStyle(
      mapRuntime.CF.highlightLineStyle(
        color || mapRuntime.CF.config.highlightcolors.line,
        width,
        zIndex,
      ),
    );
    mapRuntime.highlightLayer.getSource()?.addFeature(highlightedFeatureCopy);
    mapRuntime.highlight = true;
  });
}

/**
 * 功能：复制站点要素到高亮层，并应用站名标签偏移样式。
 * 副作用：向高亮图层写入克隆要素，并打开高亮状态。
 * @param {{
 *   layerState?: { featureMap?: { P?: Map<string, import('ol/Feature').default> } } | null,
 *   CF: import('../styles/styleFactory.ts').MapStyleFactory,
 *   clonedFeatures: import('ol/Feature').default[],
 *   highlightLayer: import('ol/layer/Vector').default,
 *   highlight: boolean,
 * }} mapRuntime
 * @param {string} featureId
 * @param {[number, number]} direction
 * @param {string} [pointStrokeColor]
 * @returns {void}
 */
export function highlightPointOverlay(
  mapRuntime: HighlightOverlayRuntime,
  featureId: string,
  direction: Coord2D,
  pointStrokeColor?: string
): void {
  const station = mapRuntime.core?.rail?.stationsById.get(featureId);
  const feature = mapRuntime.layerState?.featureMap?.P?.get(featureId);
  if (!feature) return;

  const highlightedFeatureCopy = feature.clone();
  highlightedFeatureCopy.set(HIGHLIGHT_STATION_ID_PROPERTY, featureId, true);
  mapRuntime.clonedFeatures.push(highlightedFeatureCopy);
  highlightedFeatureCopy.setStyle(
    mapRuntime.CF.highlightNodeStyle(
      station?.name || '',
      direction,
      pointStrokeColor,
    ),
  );
  mapRuntime.highlightLayer.getSource()?.addFeature(highlightedFeatureCopy);
  mapRuntime.highlight = true;
}

/** 在高亮层连接换乘两端车站；几何仅含两个端点，随当前方案一起清除。 */
export function highlightConnectingLinesOverlay(
  mapRuntime: HighlightOverlayRuntime,
  lines: Array<[Coord2D, Coord2D]>,
): void {
  const source = mapRuntime.highlightLayer.getSource();
  if (!source || lines.length === 0) return;
  const style = mapRuntime.CF.connectionLineStyle();
  const features = lines.map((coordinates) => {
    const feature = new Feature(new LineString(coordinates));
    feature.setStyle(style);
    return feature;
  });
  mapRuntime.clonedFeatures.push(...features);
  source.addFeatures(features);
  mapRuntime.highlight = true;
}

// TEMP_RAILGO_GEOMETRY BEGIN：临时参考线，与 OSM 高亮共用清理和柔化生命周期。
export function highlightTemporaryRailgoGeometryOverlay(mapRuntime: HighlightOverlayRuntime, lines: Coord2D[][], comparison?: TemporaryRailgoComparison): void {
  const source = mapRuntime.highlightLayer.getSource();
  if (!source) return;
  const color = '#e11d48';
  const width = 1.6;
  const style = new Style({ stroke: new Stroke({ color, width }), zIndex: 90 });
  const features: Feature[] = lines.filter((line) => line.length > 1).map((line) => {
    const feature = new Feature(new LineString(line));
    feature.set(HIGHLIGHT_ROLE_PROPERTY, LINE_HIGHLIGHT_ROLE, true);
    feature.set(HIGHLIGHT_COLOR_PROPERTY, color, true);
    feature.set(HIGHLIGHT_WIDTH_PROPERTY, width, true);
    feature.set('TEMP_RAILGO_GEOMETRY', true, true);
    feature.setStyle(style);
    return feature;
  });
  // TEMP_RAILGO_GEOMETRY：红色片段及连线定位最大偏离处，点标记不改变线路和箭头。
  if (comparison && comparison.maxMeters > 1) {
    const { worst } = comparison;
    for (const coordinates of [worst.segment, [worst.point, worst.nearest]]) {
      const feature = new Feature(new LineString([...coordinates]));
      feature.setStyle(new Style({ stroke: new Stroke({ color: '#b91c1c', width }), zIndex: 91 }));
      feature.set(HIGHLIGHT_ROLE_PROPERTY, LINE_HIGHLIGHT_ROLE, true);
      feature.set(HIGHLIGHT_COLOR_PROPERTY, '#b91c1c', true);
      feature.set(HIGHLIGHT_WIDTH_PROPERTY, width, true);
      feature.set('TEMP_RAILGO_DIFFERENCE', true, true);
      features.push(feature);
    }
    const marker = new Feature(new Point(worst.point));
    marker.setStyle(new Style({ image: new CircleStyle({ radius: 5, fill: new Fill({ color: '#fff' }), stroke: new Stroke({ color: '#b91c1c', width: 2 }) }), zIndex: 92 }));
    marker.set('TEMP_RAILGO_DIFFERENCE', true, true);
    features.push(marker);
  }
  if (features.length === 0) return;
  mapRuntime.clonedFeatures.push(...features);
  source.addFeatures(features);
  mapRuntime.highlight = true;
}
// TEMP_RAILGO_GEOMETRY END

/**
 * 功能：用浅色圆点批量标记列车从当前查询站可到达的车站。
 * 输入：稳定车站 ID 列表；重复 ID 会被去重，不存在地图要素的 ID 会被忽略。
 * 输出：实际写入覆盖层的站点数量。
 * 副作用：向高亮覆盖层写入克隆要素，但不打开强高亮状态，因此不会降低其它图层透明度。
 */
export function highlightTrainArrivalRangeOverlay(
  mapRuntime: HighlightOverlayRuntime,
  stationIds: string[]
): number {
  const source = mapRuntime.highlightLayer.getSource();
  if (!source) return 0;

  const highlightedFeatures: Feature[] = [];
  new Set(stationIds).forEach((stationId) => {
    const feature = mapRuntime.layerState?.featureMap?.P?.get(stationId);
    if (!feature) return;

    const highlightedFeatureCopy = feature.clone();
    highlightedFeatureCopy.set(HIGHLIGHT_STATION_ID_PROPERTY, stationId, true);
    highlightedFeatureCopy.setStyle(mapRuntime.CF.trainArrivalRangeNodeStyle());
    highlightedFeatures.push(highlightedFeatureCopy);
  });

  if (highlightedFeatures.length === 0) return 0;
  mapRuntime.clonedFeatures.push(...highlightedFeatures);
  source.addFeatures(highlightedFeatures);
  return highlightedFeatures.length;
}

/**
 * 功能：按高亮图层范围调整地图视口。
 * 副作用：直接调用 OpenLayers `fit` 更新视角。
 * @param {{
 *   highlightLayer: import('ol/layer/Vector').default,
 *   olmap: import('ol/Map').default,
 * }} mapRuntime
 * @param {FocusHighlightOptions} options
 * @returns {void}
 */
export function focusHighlightOverlay(
  mapRuntime: FocusHighlightRuntime,
  options: FocusHighlightOptions
): void {
  const extent = mapRuntime.highlightLayer.getSource()?.getExtent();
  if (!extent || extentIsEmpty(extent)) {
    debugLog('highlightLayer 中没有要素或范围无效');
    return;
  }

  const mapSize = mapRuntime.olmap.getSize();
  const paddingSize = mapSize || (mapRuntime.viewportSize ?? [0, 0]);
  mapRuntime.olmap.getView().fit(extent, {
    size: mapSize,
    padding: resolveFocusHighlightPadding(paddingSize, options),
    maxZoom: 12,
  });
}
