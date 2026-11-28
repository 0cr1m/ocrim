/** 查询、预览与历史恢复共同消费的展示能力；不包含 UI 状态或地图实现。 */
import type { Coord2D, WayId } from '../../core/index.ts';
import type { RoutePathItem } from '../../core/index.ts';
import type { RoutePathSelection } from './routeTypes.ts';

export interface PathSelectionRequest {
  trainId?: string;
  stops: string[];
  paths: readonly (readonly RoutePathItem[])[];
  showDirectionArrow?: boolean;
  highlightGroups?: RoutePathSelection['highlightGroups'];
  stopColorMap?: Record<string, string>;
  stationConnections?: Array<[string, string]>;
}

export interface SelectionOptions { zoom?: boolean; reset?: boolean }

export interface WaySelection {
  wayIds: WayId[];
  labeledStops?: RoutePathSelection['labeledStops'];
  expandedNodes?: Coord2D[];
}

export interface SelectionPresentation {
  presentPath: (request: PathSelectionRequest, options?: SelectionOptions) => boolean;
  presentPathSelection: (selection: RoutePathSelection, options?: SelectionOptions) => boolean;
  presentWays: (selection: WaySelection) => boolean;
  clearSelection: () => void;
}
