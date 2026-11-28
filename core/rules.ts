/** 身份、分类、距离与名称匹配规则；显式接收输入，不读取实例状态或执行 I/O。 */
export { CURRENT_RAIL_SYSTEM_PROFILE } from './rules/railSystemProfile.ts';
export type { RailSystemProfile } from './rules/railSystemProfile.ts';
export { classifyTrainService, getTrainServiceFilterKeys, matchesTrainServiceFilter,
  isValidTrainServiceName, isValidTrainReference } from './rules/trainClassifier.ts';
export type { TrainClassifierInput, ClassifiedTrainLike, TrainServiceClass } from './rules/trainClassifier.ts';
export { createStationId, normalizeStationIdentity, resolveStationReferences,
  resolveStationReference, areStationReferencesEquivalent } from './rules/stationIdentity.ts';
export { createTrainId, normalizeTrainIdentity, getTrainDisplayName, getTrainSearchNames } from './rules/trainIdentity.ts';
export { calculateWebMercatorDistanceKm, calculateCoordDistanceKm } from './rules/geo.ts';
export { isUnnamedRailway, getNamedRailwayName } from './rules/railwayTags.ts';
export type { RailwayNameTags } from './rules/railwayTags.ts';
