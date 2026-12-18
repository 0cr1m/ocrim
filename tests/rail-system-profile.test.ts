import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, isValidTrainReference, isValidTrainServiceName, matchesTrainServiceFilter, createStationId, normalizeStationIdentity, resolveStationReference, resolveStationReferences } from '../core/rules.ts';

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildStationTrainFilterLayout,
  createTrainServiceFilterPreset, getTrainServiceFilterGroups, getTrainServiceLabel,
  getTrainServiceOptionLabel,
  isLegacyCrFilterDate,
  isStationTrainFilterTierActive,
  reconcileTrainServiceFilterForEra,
  resolveCrFilterEra,
  toggleStationTrainFilterPrefix,
  toggleStationTrainFilterTier,
  toggleTrainServiceFilterKey,
  TRAIN_SERVICE_FILTER_GROUPS, TRAIN_SERVICE_FILTER_OPTIONS,
} from '../src/presentation/trainService.ts';

import { getStationDisplayName, resolveStationQueryGroups } from '../src/presentation/stationQuery.ts';

test('train service catalog defaults to >=2026-12-28 rules and stays compatible with earlier dates', () => {
  // 默认（未传日期）按 2026-12-28 起最新规则：高速 X/G/T/K/C/S，普速 D/Z/N/V/Y 及无前缀，无 DJ。
  assert.deepEqual(classifyTrainService('X1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 1,
    level: 'DC',
    prefix: 'X',
    filterKeys: ['CR', 'X', 'DC'],
    validationMaxSpeedKmh: 350,
    rolloverMaxSpeedKmh: 400,
  });
  assert.deepEqual(classifyTrainService('T103', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 1,
    level: 'DC',
    prefix: 'T',
    filterKeys: ['CR', 'T', 'DC'],
    validationMaxSpeedKmh: 350,
    rolloverMaxSpeedKmh: 400,
  });
  assert.deepEqual(classifyTrainService('K1046', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 1,
    level: 'DC',
    prefix: 'K',
    filterKeys: ['CR', 'K', 'DC'],
    validationMaxSpeedKmh: 350,
    rolloverMaxSpeedKmh: 400,
  });
  assert.deepEqual(classifyTrainService('C109', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 1,
    level: 'DC',
    prefix: 'C',
    filterKeys: ['CR', 'C', 'DC'],
    validationMaxSpeedKmh: 350,
    rolloverMaxSpeedKmh: 400,
  });
  assert.deepEqual(classifyTrainService('D299', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 0,
    level: 'PS',
    prefix: 'D',
    filterKeys: ['CR', 'D', 'PS'],
    validationMaxSpeedKmh: 160,
    rolloverMaxSpeedKmh: 200,
  });
  assert.deepEqual(classifyTrainService('D300', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 0,
    level: 'PS',
    prefix: 'D',
    filterKeys: ['CR', 'D', 'PS'],
    validationMaxSpeedKmh: 160,
    rolloverMaxSpeedKmh: 200,
  });
  assert.deepEqual(classifyTrainService('1', { network: 'TR', type: '普悠瑪自強號' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'TR',
    highSpeed: 0,
    level: 'ZQ',
    filterKeys: ['TR', 'ZQ'],
    validationMaxSpeedKmh: 130,
    rolloverMaxSpeedKmh: 200,
  });
  assert.deepEqual(classifyTrainService('0203', { network: 'THSR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'THSR',
    highSpeed: 1,
    level: 'THSR',
    filterKeys: ['THSR'],
    validationMaxSpeedKmh: 300,
    rolloverMaxSpeedKmh: 400,
  });

  // 阶段 1（< 2026-11-25）：高速 G/D(>=300)/C(>=1000)/S，动集 D(<300)/C(<1000)，普速 Z/T/K/Y 及无前缀。
  for (const date of ['2026-11-24', '20250601']) {
    assert.deepEqual(classifyTrainService('D299', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date), {
      network: 'CR', highSpeed: 0, level: 'DJ', prefix: 'D', filterKeys: ['CR', 'D', 'DJ'],
      validationMaxSpeedKmh: 160, rolloverMaxSpeedKmh: 200,
    });
    assert.equal(classifyTrainService('D300', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DC');
    assert.equal(classifyTrainService('C999', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DJ');
    assert.equal(classifyTrainService('C1000', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DC');
    for (const code of ['Z1', 'T1', 'K7105', 'Y711']) {
      const result = classifyTrainService(code, { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date);
      assert.equal(result.highSpeed, 0);
      assert.equal(result.level, 'PS');
      assert.equal(result.prefix, code[0]);
    }
    assert.equal(classifyTrainService('5801', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).prefix, 'O');
  }

  // 阶段 2（2026-11-25 至 2026-12-27）：普速切换为 Z/N/V/Y 及无前缀，动集仍保留 D(<300)/C(<1000)。
  for (const date of ['2026-11-25', '2026-12-24', '2026-12-27', '20261217']) {
    assert.equal(classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DC');
    assert.equal(classifyTrainService('S101', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DC');
    assert.equal(classifyTrainService('D299', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DJ');
    assert.equal(classifyTrainService('D300', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DC');
    assert.equal(classifyTrainService('C999', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DJ');
    assert.equal(classifyTrainService('C1000', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).level, 'DC');
    for (const code of ['Z392', 'N48', 'V3089', 'Y711']) {
      const result = classifyTrainService(code, { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date);
      assert.equal(result.highSpeed, 0);
      assert.equal(result.level, 'PS');
      assert.equal(result.prefix, code[0]);
    }
    assert.equal(classifyTrainService('5801', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date).prefix, 'O');
  }

  // 阶段 3（>= 2026-12-28）：高速 X/G/T/K/C/S，普速 D/Z/N/V/Y 及无前缀。
  for (const date of ['2026-12-28', '20261228', '2027-01-15']) {
    for (const code of ['X1', 'G1', 'T103', 'K1046', 'C109', 'C1200', 'S101']) {
      const result = classifyTrainService(code, { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date);
      assert.equal(result.highSpeed, 1, `${code}@${date}`);
      assert.equal(result.level, 'DC', `${code}@${date}`);
      assert.equal(result.prefix, code[0], `${code}@${date}`);
    }
    for (const code of ['D299', 'D300', 'Z392', 'N48', 'V3089', 'Y711']) {
      const result = classifyTrainService(code, { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date);
      assert.equal(result.highSpeed, 0, `${code}@${date}`);
      assert.equal(result.level, 'PS', `${code}@${date}`);
      assert.equal(result.prefix, code[0], `${code}@${date}`);
    }
    const unprefixed = classifyTrainService('5801', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, date);
    assert.equal(unprefixed.highSpeed, 0);
    assert.equal(unprefixed.level, 'PS');
    assert.equal(unprefixed.prefix, 'O');
  }

  assert.throws(() => classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, '2026-02-30'), RangeError);
  assert.throws(() => classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, 'invalid'), RangeError);
  assert.throws(() => classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE, ''), RangeError);
});

test('generic train filtering consumes normalized filter keys without network branches', () => {
  const filter = createTrainServiceFilterPreset(true);
  const dFilter = filter.D;
  assert.ok(dFilter);
  dFilter.active = false;

  assert.equal(matchesTrainServiceFilter(classifyTrainService('D300', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), filter), false);
  assert.equal(matchesTrainServiceFilter(classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), filter), true);
  assert.equal(isValidTrainServiceName('X101/X102', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainReference('CR:X1@2026-12-25', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainServiceName('0203', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainReference('THSR:0203', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainReference('THSR-0203', CURRENT_RAIL_SYSTEM_PROFILE), false);
  assert.equal(isValidTrainReference('THSR:12345', CURRENT_RAIL_SYSTEM_PROFILE), false);
});

test('current >=2026-12-25 CR prefixes classify, validate and filter in two-tier UI layout', () => {
  const highSpeedCodes = ['X1', 'G1', 'T103', 'K1046', 'C109', 'S101'];
  const conventionalCodes = ['D321', 'Z392', 'N48', 'V3089', 'Y711'];
  const allCodes = [...highSpeedCodes, ...conventionalCodes];
  const profile = CURRENT_RAIL_SYSTEM_PROFILE;
  const filter = createTrainServiceFilterPreset(true);
  const services = allCodes.map(name => classifyTrainService(name, { network: 'CR' }, profile));

  const crGroup = getTrainServiceFilterGroups(services, '2026-12-28')[0]!;
  assert.equal(crGroup.rows.length, 2);
  assert.equal(crGroup.rows[0]!.groupKey, 'DC');
  assert.deepEqual(crGroup.rows[0]!.keys, ['X', 'G', 'T', 'K', 'C', 'S']);
  assert.equal(crGroup.rows[1]!.groupKey, 'PS');
  assert.deepEqual(crGroup.rows[1]!.keys, ['D', 'Z', 'N', 'V', 'Y']);
  assert.equal(filter.DC?.label, '高速');
  assert.equal(filter.DJ?.label, '动集');
  assert.equal(filter.PS?.label, '普速');
  assert.equal(getTrainServiceLabel({ level: 'DC' }, {}, '2026-12-28'), '高速');
  assert.equal(getTrainServiceLabel({ level: 'DC' }, {}, '2026-12-27'), '动车');
  assert.equal(getTrainServiceLabel({ level: 'PS' }), '普速');
  assert.equal(getTrainServiceLabel({ level: 'DJ' }), '动集');

  for (const [index, service] of services.entries()) {
    const name = allCodes[index]!;
    const prefix = name[0]!;
    const isHighSpeed = highSpeedCodes.includes(name);
    assert.deepEqual(service, {
      network: 'CR',
      highSpeed: isHighSpeed ? 1 : 0,
      level: isHighSpeed ? 'DC' : 'PS',
      prefix,
      filterKeys: ['CR', prefix, isHighSpeed ? 'DC' : 'PS'],
      validationMaxSpeedKmh: isHighSpeed ? 350 : 160,
      rolloverMaxSpeedKmh: isHighSpeed ? 400 : 200,
    });
    assert.equal(isValidTrainServiceName(name, profile), true);
    assert.equal(isValidTrainReference(`CR:${name}`, profile), true);
    assert.equal(filter[prefix]?.label, prefix);
    filter[prefix]!.active = false;
    assert.deepEqual(services.filter(train => !matchesTrainServiceFilter(train, filter)), [service]);
    filter[prefix]!.active = true;
  }
});

test('unprefixed CR trains remain searchable and append the "-" button only when present', () => {
  const profile = CURRENT_RAIL_SYSTEM_PROFILE;
  const unprefixed = classifyTrainService('5801', { network: 'CR' }, profile);
  assert.equal(isValidTrainReference('CR:5801', profile), true);
  assert.deepEqual([unprefixed.prefix, unprefixed.level, unprefixed.highSpeed], ['O', 'PS', 0]);
  assert.deepEqual(
    getTrainServiceFilterGroups([unprefixed])[0]!.rows[1]!.keys,
    ['D', 'Z', 'N', 'V', 'Y', 'O'],
  );
  assert.deepEqual(
    getTrainServiceFilterGroups([classifyTrainService('G1', { network: 'CR' }, profile)])[0]!.rows[1]!.keys,
    ['D', 'Z', 'N', 'V', 'Y'],
  );
});

test('three-level CR filter toggles cascade between CR, tiers (高速/普速) and prefixes', () => {
  const filter = createTrainServiceFilterPreset(true);
  const defaultGroups = getTrainServiceFilterGroups();

  // 点灭高速 -> 自动点灭 X G T K C S，普速与 CR 保持点亮
  toggleTrainServiceFilterKey(filter, 'DC', defaultGroups);
  assert.equal(filter.DC?.active, false);
  for (const key of ['X', 'G', 'T', 'K', 'C', 'S']) assert.equal(filter[key]?.active, false, key);
  assert.equal(filter.PS?.active, true);
  assert.equal(filter.CR?.active, true);

  // 高速全灭时点亮单个 G -> 自动点亮高速和 CR，其余高速前缀仍保持熄灭
  toggleTrainServiceFilterKey(filter, 'G', defaultGroups);
  assert.equal(filter.G?.active, true);
  assert.equal(filter.DC?.active, true);
  assert.equal(filter.CR?.active, true);
  for (const key of ['X', 'T', 'K', 'C', 'S']) assert.equal(filter[key]?.active, false, key);

  // 熄灭最后一个可见高速前缀 G -> 自动熄灭高速
  toggleTrainServiceFilterKey(filter, 'G', defaultGroups);
  assert.equal(filter.G?.active, false);
  assert.equal(filter.DC?.active, false);
  assert.equal(filter.CR?.active, true);

  // 点亮高速 -> 自动点亮 X G T K C S
  toggleTrainServiceFilterKey(filter, 'DC', defaultGroups);
  assert.equal(filter.DC?.active, true);
  for (const key of ['X', 'G', 'T', 'K', 'C', 'S']) assert.equal(filter[key]?.active, true, key);

  // 点灭普速 -> 自动点灭 D Z N V Y O；再点亮普速 -> 全部恢复点亮
  toggleTrainServiceFilterKey(filter, 'PS', defaultGroups);
  assert.equal(filter.PS?.active, false);
  for (const key of ['D', 'Z', 'N', 'V', 'Y', 'O']) assert.equal(filter[key]?.active, false, key);
  toggleTrainServiceFilterKey(filter, 'PS', defaultGroups);
  assert.equal(filter.PS?.active, true);
  for (const key of ['D', 'Z', 'N', 'V', 'Y', 'O']) assert.equal(filter[key]?.active, true, key);

  // 未展示 `-`（O）时，逐个熄灭 D Z N V Y 也会自动熄灭普速与隐藏的 O
  for (const key of ['D', 'Z', 'N', 'V', 'Y']) toggleTrainServiceFilterKey(filter, key, defaultGroups);
  assert.equal(filter.PS?.active, false);
  assert.equal(filter.O?.active, false);

  // 存在无前缀车次时，`-`（O）可见：单独熄灭 D Z N V Y 时普速仍点亮，再熄灭 O 后普速熄灭
  const unprefixed = classifyTrainService('5801', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE);
  const groupsWithUnprefixed = getTrainServiceFilterGroups([unprefixed]);
  toggleTrainServiceFilterKey(filter, 'PS', groupsWithUnprefixed);
  for (const key of ['D', 'Z', 'N', 'V', 'Y']) toggleTrainServiceFilterKey(filter, key, groupsWithUnprefixed);
  assert.equal(filter.O?.active, true);
  assert.equal(filter.PS?.active, true);
  toggleTrainServiceFilterKey(filter, 'O', groupsWithUnprefixed);
  assert.equal(filter.PS?.active, false);

  // 点击 CR 一级开关会同步切换全部 CR 下级
  toggleTrainServiceFilterKey(filter, 'CR', groupsWithUnprefixed);
  for (const key of ['CR', 'DC', 'PS', 'X', 'G', 'T', 'K', 'C', 'S', 'D', 'Z', 'N', 'V', 'Y', 'O']) {
    assert.equal(filter[key]?.active, false, key);
  }
  toggleTrainServiceFilterKey(filter, 'CR', groupsWithUnprefixed);
  for (const key of ['CR', 'DC', 'PS', 'X', 'G', 'T', 'K', 'C', 'S', 'D', 'Z', 'N', 'V', 'Y', 'O']) {
    assert.equal(filter[key]?.active, true, key);
  }
});

test('station train filter layout splits CR prefixes into high-speed and conventional rows with linked toggles', () => {
  const preset = createTrainServiceFilterPreset(false);
  const filters = {
    prefix: {
      G: preset.G!,
      C: preset.C!,
      D: preset.D!,
      Z: preset.Z!,
      O: preset.O!,
    },
    level: {
      DC: preset.DC!,
      PS: preset.PS!,
      ZQ: preset.ZQ!,
    },
  };

  const layout = buildStationTrainFilterLayout(filters);
  assert.deepEqual(layout.tierRows, [
    { key: 'DC', levelKey: 'DC', prefixKeys: ['G', 'C'] },
    { key: 'PS', levelKey: 'PS', prefixKeys: ['D', 'Z', 'O'] },
  ]);
  assert.deepEqual(layout.extraPrefixKeys, []);
  assert.deepEqual(layout.otherLevelKeys, ['ZQ']);

  // 点灭高速 -> 自动点灭该站高速前缀 G / C
  toggleStationTrainFilterTier(filters, layout.tierRows[0]!);
  assert.equal(filters.level.DC.active, false);
  assert.equal(filters.prefix.G.active, false);
  assert.equal(filters.prefix.C.active, false);
  assert.equal(filters.level.PS.active, true);

  // 单独点亮 G -> 自动点亮高速，C 保持熄灭
  toggleStationTrainFilterPrefix(filters, layout.tierRows[0]!, 'G');
  assert.equal(filters.prefix.G.active, true);
  assert.equal(filters.level.DC.active, true);
  assert.equal(filters.prefix.C.active, false);

  // 再熄灭 G -> 高速自动熄灭
  toggleStationTrainFilterPrefix(filters, layout.tierRows[0]!, 'G');
  assert.equal(filters.prefix.G.active, false);
  assert.equal(filters.level.DC.active, false);

  // 点亮高速 -> 该站高速前缀全部恢复点亮
  toggleStationTrainFilterTier(filters, layout.tierRows[0]!);
  assert.equal(filters.level.DC.active, true);
  assert.equal(filters.prefix.G.active, true);
  assert.equal(filters.prefix.C.active, true);

  // 即使历史日期下 level 字典暂缺 PS（如仅出现 D 前缀），普速分组按钮仍可按前缀联动切换
  const legacyPrefixOnly = {
    prefix: { D: { label: 'D', active: true } },
    level: {},
  };
  const legacyLayout = buildStationTrainFilterLayout(legacyPrefixOnly);
  assert.deepEqual(legacyLayout.tierRows, [{ key: 'PS', levelKey: null, prefixKeys: ['D'] }]);
  assert.equal(isStationTrainFilterTierActive(legacyPrefixOnly, legacyLayout.tierRows[0]!), true);
  toggleStationTrainFilterTier(legacyPrefixOnly, legacyLayout.tierRows[0]!);
  assert.equal(legacyPrefixOnly.prefix.D.active, false);
  assert.equal(isStationTrainFilterTierActive(legacyPrefixOnly, legacyLayout.tierRows[0]!), false);
});

test('dates before 2026-12-28 preserve the original two-level CR filter scheme across search and station cards', () => {
  const profile = CURRENT_RAIL_SYSTEM_PROFILE;
  assert.equal(resolveCrFilterEra('2026-11-24'), 'legacy-pre-1125');
  assert.equal(resolveCrFilterEra('2026-11-25'), 'legacy-1125');
  assert.equal(resolveCrFilterEra('2026-12-27'), 'legacy-1125');
  assert.equal(resolveCrFilterEra('2026-12-28'), 'current');
  assert.equal(resolveCrFilterEra(null), 'current');
  assert.equal(isLegacyCrFilterDate('2026-12-18'), true);
  assert.equal(isLegacyCrFilterDate('2026-12-28'), false);

  const trains1218 = [
    classifyTrainService('G1', { network: 'CR' }, profile, '2026-12-18'),
    classifyTrainService('D160', { network: 'CR' }, profile, '2026-12-18'),
    classifyTrainService('5801', { network: 'CR' }, profile, '2026-12-18'),
  ];
  const groups1218 = getTrainServiceFilterGroups(trains1218, '2026-12-18');
  const cr1218 = groups1218[0]!;
  assert.equal(cr1218.rows.length, 3);
  assert.equal(cr1218.rows[0]!.groupKey, undefined);
  assert.deepEqual(cr1218.rows[0]!.keys, ['G', 'D', 'C', 'S', 'Z', 'N', 'V', 'Y']);
  assert.deepEqual(cr1218.rows[1]!.keys, ['O']);
  assert.deepEqual(cr1218.rows[2]!.keys, ['DC', 'DJ', 'PS']);

  const groups1001 = getTrainServiceFilterGroups([classifyTrainService('G1', { network: 'CR' }, profile, '2026-10-01')], '2026-10-01');
  assert.deepEqual(groups1001[0]!.rows[0]!.keys, ['G', 'D', 'C', 'S', 'Z', 'T', 'K', 'Y']);
  assert.deepEqual(groups1001[0]!.rows[1]!.keys, ['DC', 'DJ', 'PS']);

  // 原版二级方案下，CR / 前缀 / 动车动集普速按钮彼此独立切换，不跨行联动
  const filter = createTrainServiceFilterPreset(true);
  assert.equal(getTrainServiceOptionLabel('DC', '2026-12-18', filter), '动车');
  assert.equal(getTrainServiceOptionLabel('DC', '2026-12-28', filter), '高速');
  toggleTrainServiceFilterKey(filter, 'DC', groups1218);
  assert.equal(filter.DC?.active, false);
  assert.equal(filter.G?.active, true, 'legacy 2-level DC toggle must not turn off prefix G');
  assert.equal(filter.CR?.active, true);
  toggleTrainServiceFilterKey(filter, 'DJ', groups1218);
  assert.equal(filter.DJ?.active, false);
  assert.equal(filter.D?.active, true);

  // 车站信息卡在 <12-28 也恢复原版两行（前缀行 + 动车/动集/普速行）
  const stationFilters = {
    prefix: { G: filter.G!, D: filter.D!, Z: filter.Z! },
    level: { DC: filter.DC!, DJ: filter.DJ!, PS: filter.PS! },
  };
  const legacyStationLayout = buildStationTrainFilterLayout(stationFilters, '2026-12-18');
  assert.deepEqual(legacyStationLayout.tierRows, []);
  assert.deepEqual(legacyStationLayout.extraPrefixKeys, ['G', 'D', 'Z']);
  assert.deepEqual(legacyStationLayout.otherLevelKeys, ['DC', 'DJ', 'PS']);

  // 从 <12-28 切到 >=12-28 时自动协调三级状态：DC=false 同步关闭 X G T K C S
  reconcileTrainServiceFilterForEra(filter, '2026-12-28', getTrainServiceFilterGroups(undefined, '2026-12-28'));
  for (const key of ['DC', 'X', 'G', 'T', 'K', 'C', 'S']) {
    assert.equal(filter[key]?.active, false, `reconcile should turn off ${key} when DC is off`);
  }
  assert.equal(filter.PS?.active, true);
  assert.equal(filter.CR?.active, true);
});

test('a new operator can be classified by network identity only', () => {
  const profile = {
    ...CURRENT_RAIL_SYSTEM_PROFILE,
    trainServices: {
      ...CURRENT_RAIL_SYSTEM_PROFILE.trainServices,
      networks: [
        {
          network: 'NX',
          highSpeed: 0 as const,
          defaultLevel: 'LOCAL',
          validationMaxSpeedKmh: 120,
          rolloverMaxSpeedKmh: 180,
        },
        ...CURRENT_RAIL_SYSTEM_PROFILE.trainServices.networks,
      ],
    },
  };
  const before = JSON.stringify(profile);

  assert.deepEqual(classifyTrainService('42', { network: 'NX' }, profile), {
    network: 'NX',
    highSpeed: 0,
    level: 'LOCAL',
    filterKeys: ['NX', 'LOCAL'],
    validationMaxSpeedKmh: 120,
    rolloverMaxSpeedKmh: 180,
  });
  assert.equal(JSON.stringify(profile), before);
});

test('domain defaults and presentation constants are deeply immutable while filter state is independent', () => {
  const services = CURRENT_RAIL_SYSTEM_PROFILE.trainServices;
  assert.equal('filterOptions' in services, false);
  assert.equal('filterGroups' in services, false);
  assert.equal(Reflect.set(services.defaultNetwork.prefixRules.G!, 'level', 'PS'), false);
  assert.equal(Reflect.set(services.defaultNetwork.prefixRules, 'G', { level: 'PS' }), false);
  assert.throws(() => Array.prototype.push.call(services.defaultNetwork.highSpeedLevels, 'PS'), TypeError);
  assert.equal(Reflect.set(services.networks[0]!.typeLevelRules![0]!.includes, '0', '其他'), false);
  assert.equal(Reflect.set(TRAIN_SERVICE_FILTER_OPTIONS[0], 'label', '其他'), false);
  assert.equal(Reflect.set(TRAIN_SERVICE_FILTER_OPTIONS[0].dimensions, '0', 'service'), false);
  assert.equal(Reflect.set(TRAIN_SERVICE_FILTER_GROUPS[0].rows[0].keys, '0', '其他'), false);
  const first = createTrainServiceFilterPreset(true);
  const second = createTrainServiceFilterPreset(true);
  first.G!.active = false;
  first.G!.label = '其他';
  assert.deepEqual(second.G, { label: 'G', active: true });
  assert.equal(classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE).level, 'DC');
});

test('station identity keeps unique IDs separate from duplicate display names', () => {
  const identity = normalizeStationIdentity({ id: 'TR:臺北', name: '臺北' });
  assert.deepEqual(identity, {
    id: 'TR:臺北',
    name: '臺北',
  });
  assert.equal(createStationId('TR', '臺北'), 'TR:臺北');
  assert.equal(getStationDisplayName(identity), '臺北');
  assert.equal(getStationDisplayName('  原样名称  '), '  原样名称  ');
  assert.equal(normalizeStationIdentity({ id: 'OSM:empty', name: '' }).name, '');

  const stations = new Map([
    ['TR:臺北', identity],
    ['THSR:臺北', normalizeStationIdentity({ id: 'THSR:臺北', name: '臺北' })],
  ]);
  assert.equal(resolveStationReference(stations, 'TR:臺北')?.name, '臺北');
  assert.equal(resolveStationReference(stations, '臺北'), undefined);
  assert.deepEqual(resolveStationReferences(stations, '臺北').map((item) => item.id), [
    'TR:臺北',
    'THSR:臺北',
  ]);

  const query = resolveStationQueryGroups([['臺北']], stations);
  assert.deepEqual(query.stations, [['TR:臺北', 'THSR:臺北']]);
  assert.equal(query.name, '臺北');
});
