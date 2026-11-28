/** 地图对应用功能公开的普通数据契约；不暴露 OpenLayers、图层或页面状态。 */
import type { GeolocationAdapterErrorCode } from '../platform/geolocationContracts.ts';
import type { Coord2D } from '../../core/index.ts';
import type { RoutePathSelection } from '../presentation/routeTypes.ts';

/** 地图点击转换后的功能动作。 */
export type MapFeatureAction =
  | { kind: 'none' }
  | { kind: 'rail'; id: string }
  | { kind: 'way'; id: number }
  | { kind: 'station'; id: string }
  | { kind: 'train'; trainId: string };

/** UI 从地图各边缘向内形成的遮挡宽度。 */
export interface FocusHighlightInsets {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

/** 自动缩放时由应用提供当前布局信息。 */
export interface FocusHighlightOptions {
  isMobile: boolean;
  insets?: FocusHighlightInsets;
}

/** 路线方向箭头的坐标组。 */
export interface ArrowGroup { nodes: Coord2D[] }

/** 线路高亮外观；省略字段时使用当前地图默认值。 */
export interface WayHighlightOptions { color?: string; width?: number; zIndex?: number }

/** 功能模块只提交选择和标注数据，地图自行持有要素索引及绘图状态。 */
export interface MapPresentationPort {
  presentSelection: (selection: RoutePathSelection, options?: { focus?: FocusHighlightOptions }) => void;
  highlightWay: (wayId: number, options?: WayHighlightOptions) => void;
  highlightTrainArrivalRange: (stationIds: string[]) => number;
  softenHighlight: () => boolean;
  refresh: () => void;
  placeTexts: (stops: RoutePathSelection['labeledStops'], expandedNodes: Coord2D[]) => void;
  resetHighlight: () => void;
}

export type LocationErrorCode = GeolocationAdapterErrorCode
  | 'invalid-position'
  | 'start-failed'
  | 'stop-failed';

export interface LocationErrorState {
  code: LocationErrorCode;
  message: string;
  occurredAt: number;
}

export type LocationMode = 'off' | 'tracking' | 'free';

export interface LocationControllerState {
  isLocating: boolean;
  isTracking: boolean;
  mode: LocationMode;
  lastError: LocationErrorState | null;
}

/** 当前已启用配色的图例项；UI 不创建地图配色实例。 */
export interface ColorLegendEntry { lineType: string; description: string; color: string }
