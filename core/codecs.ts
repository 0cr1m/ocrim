/** 发布数据格式编解码与资源路径校验；不执行下载、Brotli 解压或平台 I/O。 */
export { OSM_WAY_DEFAULTS_ENCODING, getOsmWayDefaultsEncoding, hasCanonicalOsmWayDefaults,
  encodeOsmWayDefaults, decodeOsmWayDefaults } from './codecs/osmWayEncoding.ts';
export type { OsmWayDefaultsEncoding } from './codecs/osmWayEncoding.ts';
export { TRAIN_ROUTE_PATH_ENCODING, getTrainRouteEncoding, encodeTrainRoutePaths,
  decodeTrainRoutePaths, collectTrainRoutePathDirections } from './codecs/trainRouteEncoding.ts';
export type { TrainRouteEncoding, TrainRoutePathTuple, PublishedTrainRoutePaths } from './codecs/trainRouteEncoding.ts';
export { TRAIN_ROUTE_SEGMENT_ENCODING, prepareTrainRoutes, decodeTrainRoute,
  collectTrainRouteDirections, encodeTrainRouteSegmentDictionary } from './codecs/trainRouteSegments.ts';
export type { PublishedTrainRouteSegment, DecodedTrainRoute, TrainRouteData } from './codecs/trainRouteSegments.ts';
export { TRAIN_SERVICE_CALENDAR_ENCODING, isValidIsoDate, shiftIsoDate, diffIsoDays, isValidTrainScheduleEntryKey,
  isPatternActiveAtIndex, doPatternsOverlap, encodeServiceBitmap, decodeServiceBitmapDates,
  prepareTrainServiceCalendar, isTrainActiveOnDate, encodeTrainServiceCalendar } from './codecs/trainServiceCalendar.ts';
export type { PublishedServiceCalendar, TrainServiceCalendarData,
  EncodeTrainServiceCalendarOptions } from './codecs/trainServiceCalendar.ts';
export { OSM_HYBRID_MAGIC, isOsmHybrid, encodeOsmHybrid, decodeOsmHybrid } from './codecs/osmHybridEncoding.ts';
export { decodePublishedData } from './codecs/publishedDataEncoding.ts';
export { isVersionedDataAssetPath } from './codecs/versionedDataAssets.ts';
