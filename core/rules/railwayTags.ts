/** 可用于判断线路名称语义的最小标签结构。 */
export interface RailwayNameTags {
  readonly name?: string | number | boolean;
  readonly service?: string | number | boolean;
}

/**
 * 功能：判断线路是否应按无名线路处理，而不改写原始名称。
 * 输入：包含可选 name/service 的线路标签。
 * 输出：名称为空或属于联络渡线时返回 true。
 * 副作用：无。
 */
export function isUnnamedRailway(tags: RailwayNameTags | undefined): boolean {
  const name = String(tags?.name || '');
  return name === '' || tags?.service === 'crossover';
}

/**
 * 功能：读取可参与线路匹配和寻路的名称。
 * 输入：包含可选 name/service 的线路标签。
 * 输出：具名普通线路返回原名称；无名线路返回 undefined。
 * 副作用：无。
 */
export function getNamedRailwayName(tags: RailwayNameTags | undefined): string | undefined {
  return isUnnamedRailway(tags) ? undefined : String(tags?.name);
}
