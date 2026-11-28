/* 图层运行时契约：描述铁路输入、要素索引与详细线路分帧构建状态。 */
import type Feature from 'ol/Feature.js';
import type VectorSource from 'ol/source/Vector.js';
import type { MWay, NonPassengerRailwayPointRecord, StationRecord, WayId } from '../../../core/index.ts';

/** 按线路名和样式分组的地图简化线；不属于铁路核心契约。 */
export type SimplifiedWayReference = [wayId: WayId, reversed: number, firstSegment?: number, endSegment?: number];
export type SimplifiedRailwayLineMap = Record<string, { ways: Array<{ lineType: string; ways: SimplifiedWayReference[][] }> }>;

export type LayerExtent = [number, number, number, number];

export type DetailedSegmentRecord = {
  key: string;
  wayId: number;
  segmentIndex: number;
  lineType: string;
  extent: LayerExtent;
};
interface LayerFeatureMap {
  SL: Map<string, Feature[]>;
  DL: Map<number, Feature[]>;
  P: Map<string, Feature>;
}

export interface LayerRuntimeState {
  signal?: AbortSignal;
  releaseCancellation?: () => void;
  detailedBuildGeneration: number;
  simplifiedRailwaysMap: SimplifiedRailwayLineMap | null;
  featureMap: LayerFeatureMap;
  detailedLineSource: VectorSource | null;
  detailedSegmentGrid: Map<string, DetailedSegmentRecord[]> | null;
  detailedBuiltSegmentKeys: Set<string>;
  detailedBuildQueue: DetailedSegmentRecord[];
  detailedBuildQueueKeys: Set<string>;
  detailedBuildFrameId: ReturnType<typeof setTimeout> | number | null;
  detailedBuildCallbacks: Set<() => void>;
}

export interface LayerCoreRuntime {
  rail: {
    data: { ways: readonly MWay[] };
    waysMap: ReadonlyMap<WayId, MWay>;
    nodesArray: readonly (readonly [number, number])[];
    stationsById: ReadonlyMap<string, StationRecord>;
    nonPassengerRailwayPoints?: Record<string, NonPassengerRailwayPointRecord>;
  };
}
