interface StationIdentityLike {
  readonly id: string;
  readonly name: string;
}

interface ResolvedStationReference<T extends StationIdentityLike> {
  id: string;
  name: string;
  station: T;
}

function normalizeIdentityText(value: unknown): string {
  return String(value ?? '').trim();
}

/**
 * 功能：用运营网络与站名创建时刻表和 OSM 共用的唯一站点 ID。
 * 边界：网络或站名为空时抛错，避免生成无法定位的发布数据。
 * 副作用：无。
 */
export function createStationId(networkId: string, name: string): string {
  const normalizedNetworkId = normalizeIdentityText(networkId);
  const normalizedName = normalizeIdentityText(name);
  if (!normalizedNetworkId || !normalizedName) {
    throw new Error('创建站点 ID 时 networkId 和 name 均不能为空');
  }
  return `${normalizedNetworkId}:${normalizedName}`;
}

/**
 * 功能：校验并标准化发布数据中的站点身份字段。
 * 边界：不补全旧字段；id 必须非空，name 必须是字符串但允许为空。
 * 副作用：无。
 */
export function normalizeStationIdentity<T extends StationIdentityLike>(station: T): T {
  const id = normalizeIdentityText(station.id);
  if (!id || typeof station.name !== 'string') {
    throw new Error('站点数据必须包含非空 id 和字符串 name');
  }
  return { ...station, id, name: station.name };
}

/**
 * 功能：按唯一 ID 或展示名解析全部站点。
 * 说明：名称允许重复，因此名称查询可能返回多个结果。
 * 副作用：无。
 */
export function resolveStationReferences<T extends StationIdentityLike>(
  stationsById: ReadonlyMap<string, T>,
  reference: string,
): Array<ResolvedStationReference<T>> {
  const normalizedReference = normalizeIdentityText(reference);
  if (!normalizedReference) return [];

  const exactStation = stationsById.get(normalizedReference);
  if (exactStation) {
    return [{ id: exactStation.id, name: exactStation.name, station: exactStation }];
  }

  return Array.from(stationsById.values())
    .filter((station) => station.name === normalizedReference)
    .map((station) => ({ id: station.id, name: station.name, station }));
}

/**
 * 功能：按唯一 ID 或唯一展示名解析一个站点。
 * 边界：同名站超过一个时返回 undefined，防止误把不同站点合并。
 * 副作用：无。
 */
export function resolveStationReference<T extends StationIdentityLike>(
  stationsById: ReadonlyMap<string, T>,
  reference: string,
): ResolvedStationReference<T> | undefined {
  const matches = resolveStationReferences(stationsById, reference);
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * 功能：比较两个站点引用；有对象时只比较唯一 ID，否则比较原始名称。
 * 副作用：无。
 */
export function areStationReferencesEquivalent(
  left: string | StationIdentityLike | null | undefined,
  right: string | StationIdentityLike | null | undefined,
): boolean {
  if (left !== null && typeof left === 'object') {
    return right !== null && typeof right === 'object' && left.id === right.id;
  }
  if (right !== null && typeof right === 'object') return false;
  const leftName = normalizeIdentityText(left);
  return Boolean(leftName) && leftName === normalizeIdentityText(right);
}
