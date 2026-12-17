import type { RailSystemProfile, TrainNamePrefixRule } from './railSystemProfile.ts';

export interface TrainClassifierInput {
  readonly network: string;
  readonly type?: string;
}

interface TrainFilterItemLike {
  readonly active: boolean;
  readonly label?: string;
}

type TrainFilterMapLike = Readonly<Record<string, TrainFilterItemLike>>;

export interface ClassifiedTrainLike {
  readonly network?: string;
  readonly level?: string;
  readonly prefix?: string;
  readonly filterKeys?: readonly string[];
}

export interface TrainServiceClass {
  network: string;
  highSpeed: 0 | 1;
  level: string;
  prefix?: string;
  filterKeys: string[];
  validationMaxSpeedKmh: number;
  rolloverMaxSpeedKmh: number;
}

function uniqueFilterKeys(...keys: Array<string | undefined>): string[] {
  return [...new Set(keys.filter((key): key is string => Boolean(key)))];
}

function normalizeClassificationDate(date: string): string {
  const trimmed = date.trim();
  const isoDate = /^\d{8}$/.test(trimmed)
    ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`
    : trimmed;
  if (!isValidInstanceDateSuffix(isoDate)) {
    throw new RangeError(`无效的车次开行日期: ${date}`);
  }
  return isoDate;
}

function resolveDefaultNetworkPrefixRules(
  defaultNetwork: RailSystemProfile['trainServices']['defaultNetwork'],
  isoDate?: string,
): Readonly<Record<string, TrainNamePrefixRule>> {
  if (isoDate === undefined) return defaultNetwork.prefixRules;
  const datedRules = defaultNetwork.datedPrefixRules;
  if (!datedRules || datedRules.length === 0) {
    return defaultNetwork.prefixRules;
  }
  let baselineRules: Readonly<Record<string, TrainNamePrefixRule>> | undefined;
  let matchedEffectiveFrom: string | undefined;
  let matchedRules: Readonly<Record<string, TrainNamePrefixRule>> | undefined;

  for (const entry of datedRules) {
    if (entry.effectiveFrom === undefined) {
      baselineRules ??= entry.prefixRules;
      continue;
    }
    if (
      entry.effectiveFrom <= isoDate
      && (matchedEffectiveFrom === undefined || entry.effectiveFrom >= matchedEffectiveFrom)
    ) {
      matchedEffectiveFrom = entry.effectiveFrom;
      matchedRules = entry.prefixRules;
    }
  }
  return matchedRules ?? baselineRules ?? defaultNetwork.prefixRules;
}

/**
 * 功能：根据车次展示名、系统服务目录及可选开行日期（YYYY-MM-DD 或 YYYYMMDD）推断标准化服务属性。
 * 说明：缺省 date 时使用 profile.trainServices.defaultNetwork.prefixRules（最新规则）。
 * 副作用：无。
 */
export function classifyTrainService(
  trainName: string,
  train: TrainClassifierInput,
  profile: RailSystemProfile,
  date?: string,
): TrainServiceClass {
  const isoDate = date !== undefined ? normalizeClassificationDate(date) : undefined;
  const code0 = trainName.split('/')[0] || '';
  const typeText = String(train?.type || '');
  const serviceCatalog = profile.trainServices;

  for (const networkRule of serviceCatalog.networks) {
    if (train.network !== networkRule.network) continue;
    const typeLevelRule = networkRule.typeLevelRules?.find((rule) =>
      rule.includes.some((keyword) => typeText.includes(keyword))
    );
    const level = typeLevelRule?.level || networkRule.defaultLevel;
    return {
      network: networkRule.network,
      highSpeed: networkRule.highSpeed,
      level,
      filterKeys: uniqueFilterKeys(networkRule.network, level),
      validationMaxSpeedKmh: networkRule.validationMaxSpeedKmh,
      rolloverMaxSpeedKmh: networkRule.rolloverMaxSpeedKmh,
    };
  }

  const defaultNetwork = serviceCatalog.defaultNetwork;
  if (train.network !== defaultNetwork.network) {
    throw new Error(`未配置的车次网络: ${train.network}`);
  }
  const activePrefixRules = resolveDefaultNetworkPrefixRules(defaultNetwork, isoDate);
  const candidatePrefix = code0.charAt(0);
  const prefixRule = activePrefixRules[candidatePrefix];
  const prefix = prefixRule ? candidatePrefix : defaultNetwork.fallbackPrefix;
  let level = prefixRule?.level || defaultNetwork.defaultLevel;

  if (
    prefixRule?.numericAtLeast !== undefined
    && prefixRule.numericAtLeastLevel
  ) {
    const number = Number.parseInt(code0.slice(1), 10);
    if (Number.isFinite(number) && number >= prefixRule.numericAtLeast) {
      level = prefixRule.numericAtLeastLevel;
    }
  }

  const highSpeed = defaultNetwork.highSpeedLevels.includes(level) ? 1 : 0;
  return {
    network: defaultNetwork.network,
    highSpeed,
    level,
    prefix,
    filterKeys: uniqueFilterKeys(defaultNetwork.network, prefix, level),
    validationMaxSpeedKmh: highSpeed
      ? defaultNetwork.validationMaxSpeedKmh.highSpeed
      : defaultNetwork.validationMaxSpeedKmh.conventional,
    rolloverMaxSpeedKmh: highSpeed
      ? defaultNetwork.rolloverMaxSpeedKmh.highSpeed
      : defaultNetwork.rolloverMaxSpeedKmh.conventional,
  };
}

/**
 * 功能：读取列车标准化后的全部筛选键；旧数据缺少 filterKeys 时按标准字段补全。
 * 副作用：无。
 */
export function getTrainServiceFilterKeys(train: ClassifiedTrainLike): string[] {
  if (Array.isArray(train.filterKeys) && train.filterKeys.length > 0) {
    return uniqueFilterKeys(...train.filterKeys);
  }
  return uniqueFilterKeys(train.network, train.prefix, train.level);
}

/**
 * 功能：用标准化筛选键判断列车是否通过当前筛选器。
 * 说明：筛选器未包含的维度不参与判断，可同时服务于基础筛选和含网络筛选。
 * 副作用：无。
 */
export function matchesTrainServiceFilter(
  train: ClassifiedTrainLike,
  filterMap: TrainFilterMapLike,
): boolean {
  const filterKeys = getTrainServiceFilterKeys(train);
  if (filterKeys.length === 0) return false;
  return filterKeys.every((key) =>
    filterMap[key] === undefined || filterMap[key]?.active === true
  );
}

/**
 * 功能：按当前系统服务目录校验车次展示名。
 * 副作用：无。
 */
export function isValidTrainServiceName(
  trainName: string,
  profile: RailSystemProfile,
): boolean {
  return new RegExp(profile.trainServices.codePattern).test(trainName);
}

function isValidInstanceDateSuffix(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

/**
 * 功能：校验车次展示名或由 network/name（及可选 `@YYYY-MM-DD` 始发日实例后缀）组成的内部唯一引用。
 * 边界：只接受当前服务目录中声明的网络，不接受旧式展示前缀。
 * 副作用：无。
 */
export function isValidTrainReference(
  reference: string,
  profile: RailSystemProfile,
): boolean {
  if (isValidTrainServiceName(reference, profile)) return true;
  const separatorIndex = reference.indexOf(':');
  if (separatorIndex <= 0) return false;
  const network = reference.slice(0, separatorIndex);
  const rest = reference.slice(separatorIndex + 1);
  const atIndex = rest.indexOf('@');
  const name = atIndex >= 0 ? rest.slice(0, atIndex) : rest;
  if (atIndex >= 0 && !isValidInstanceDateSuffix(rest.slice(atIndex + 1))) {
    return false;
  }
  const networkIds = new Set([
    profile.trainServices.defaultNetwork.network,
    ...profile.trainServices.networks.map((rule) => rule.network),
  ]);
  return networkIds.has(network) && isValidTrainServiceName(name, profile);
}
