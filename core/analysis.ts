/** 铁路拓扑、车次方向、直达范围与数值统计；显式接收数据，不持有实例或展示状态。 */
export { buildRailNodeConnectionIndex, findRailWayIdsByName, analyzeRailwayTopology } from './analysis/railTopology.ts';
export type { RailNodeConnection, RailwayTopologyNode, RailwayTopology, RailwayTopologyInput } from './analysis/railTopology.ts';
export { analyzeStationTrainDirections, analyzeStationTrainMovements, collectTrainArrivalRangeStationIds,
  collectTrainArrivalRangeWayIds } from './analysis/stationTrainAnalysis.ts';
export type { StationDirectionKey, StationTrainVisit, StationTrainDirection, StationTrainMovement } from './analysis/stationTrainAnalysis.ts';
export { calculateTrainScheduleStats } from './analysis/trainScheduleStats.ts';
export type { TrainScheduleSegmentStats, TrainScheduleStats } from './analysis/trainScheduleStats.ts';
export { analyzeTrainStatistics } from './analysis/trainStatistics.ts';
export type { TrainStatisticMetric, TrainStatisticEntry, TrainStatisticRanking, TrainStatisticsGroup,
  TrainNetworkStatistics, StationTrainCount, TrainStatistics, TrainStatisticsOptions } from './analysis/trainStatistics.ts';
