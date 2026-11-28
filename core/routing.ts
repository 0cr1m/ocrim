/** Worker 与批量路线预检的专用入口；应用查询通过主入口执行。 */
import { ensureRouteCore } from './runtime.ts';
import { findShortestPathOnRoute as calculateRoute } from './route.ts';
import type { PreparedRouteRuntime as InternalPreparedRouteRuntime } from './route.ts';
import { createRouteConnectivity, findDisconnectedRouteLeg } from './route-connectivity.ts';
import { owned } from './internal/runtime.ts';
import { cloneData, freezeData } from './internal/ownedData.ts';
import type { CoreRuntime, NodeId, ShortestPathResult, ReadonlyData } from './contracts.ts';

export type PreparedRouteRuntime = ReadonlyData<InternalPreparedRouteRuntime>;
/** 返回第一个确定不连通的相邻站点组下标；null 仍需进一步寻路。 */
export type RouteValidator = (stops: readonly (readonly NodeId[])[], highSpeed: 0 | 1 | boolean) => number | null;

/** 导出独立、可 structuredClone 的最小搜索数据；修改副本不影响核心实例。 */
export function prepareRoute(runtime: CoreRuntime): PreparedRouteRuntime {
  const core = owned(runtime).core;
  return cloneData({ rail: {
    nodesArray: core.rail.nodesArray,
    waysMap: new Map(Array.from(core.rail.waysMap, ([id, way]) => [id, { len: way.len }])),
    stationNodes: core.rail.stationNodes,
  }, route: ensureRouteCore(core) });
}

/** 读取调用方准备的搜索数据，不修改图；返回只读路线，不可达返回 null。 */
export function findShortestPathOnRoute(input: PreparedRouteRuntime, stops: readonly (readonly NodeId[])[], highSpeed: 0 | 1 | boolean): ShortestPathResult | null {
  return freezeData(calculateRoute(input as unknown as InternalPreparedRouteRuntime, stops.map((group) => [...group]), highSpeed));
}

/** 创建可复用的按车型连通性预检函数；索引被闭包持有，不发布内部图结构。 */
export function createRouteValidator(runtime: CoreRuntime): RouteValidator {
  const connectivity = createRouteConnectivity(ensureRouteCore(owned(runtime).core));
  return (stops, highSpeed) => findDisconnectedRouteLeg(connectivity, stops, highSpeed);
}
