import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, isValidTrainReference, isValidTrainServiceName, matchesTrainServiceFilter, createStationId, normalizeStationIdentity, resolveStationReference, resolveStationReferences } from '../core/rules.ts';

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createTrainServiceFilterPreset, getTrainServiceFilterGroups, getTrainServiceLabel,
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

  const crGroup = getTrainServiceFilterGroups(services)[0]!;
  assert.equal(crGroup.rows.length, 3);
  assert.deepEqual(crGroup.rows[0]!.keys, ['X', 'G', 'T', 'K', 'C', 'S']);
  assert.deepEqual(crGroup.rows[1]!.keys, ['D', 'Z', 'N', 'V', 'Y']);
  assert.deepEqual(crGroup.rows[2]!.keys, ['DC', 'PS']);
  assert.equal('DJ' in filter, false);
  assert.equal(filter.DC?.label, '高速');
  assert.equal(filter.PS?.label, '普速');
  assert.equal(getTrainServiceLabel({ level: 'DC' }), '高速');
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
