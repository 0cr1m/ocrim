interface TrainIdentityLike {
  readonly id: string;
  readonly name: string;
  readonly network: string;
}

function normalizeIdentityPart(value: unknown): string {
  return String(value ?? '').trim();
}

/**
 * 功能：用运营网络与车次展示名生成唯一车次 ID。
 * 边界：运营网络或车次名为空时抛错。
 * 副作用：无。
 */
export function createTrainId(network: string, name: string): string {
  const normalizedNetwork = normalizeIdentityPart(network);
  const normalizedName = normalizeIdentityPart(name);
  if (!normalizedNetwork || !normalizedName) {
    throw new Error('创建车次 ID 时 network 和 name 均不能为空');
  }
  return `${normalizedNetwork}:${normalizedName}`;
}

/**
 * 功能：校验车次身份字段，同时保持 name 的原始展示文本。
 * 边界：不从旧字典 key 或前缀推导身份。
 * 副作用：无。
 */
export function normalizeTrainIdentity<T extends TrainIdentityLike>(train: T): T {
  const id = normalizeIdentityPart(train.id);
  const network = normalizeIdentityPart(train.network);
  if (!id || !network || typeof train.name !== 'string' || !train.name.trim()) {
    throw new Error('车次数据必须包含非空 id、name 和 network');
  }
  const expectedId = createTrainId(network, train.name);
  if (id !== expectedId) {
    throw new Error(`车次 id 与 network/name 不一致: ${id} !== ${expectedId}`);
  }
  return { ...train, id, name: train.name, network };
}

/** 完整车次号只参与展示，不用于重建唯一 ID。 */
export function getTrainDisplayName(name: string, numberFull?: readonly string[]): string {
  return numberFull?.length ? numberFull.join('/') : name;
}

/**
 * 功能：返回车次可搜索的主名、完整名称和斜杠分隔子名称。
 * 副作用：无。
 */
export function getTrainSearchNames(name: string, numberFull?: readonly string[]): string[] {
  const fullName = normalizeIdentityPart(name);
  if (!fullName) return [];
  return [...new Set([
    fullName,
    ...fullName.split('/').map(normalizeIdentityPart).filter(Boolean),
    ...(numberFull?.length ? [numberFull.join('/'), ...numberFull] : []),
  ])];
}
