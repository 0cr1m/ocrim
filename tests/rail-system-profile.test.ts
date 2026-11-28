import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, isValidTrainReference, isValidTrainServiceName, matchesTrainServiceFilter, createStationId, normalizeStationIdentity, resolveStationReference, resolveStationReferences } from '../core/rules.ts';

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createTrainServiceFilterPreset, getTrainServiceFilterGroups, TRAIN_SERVICE_FILTER_GROUPS, TRAIN_SERVICE_FILTER_OPTIONS,
} from '../src/presentation/trainService.ts';

import { getStationDisplayName, resolveStationQueryGroups } from '../src/presentation/stationQuery.ts';

test('train service catalog preserves the current system classification boundaries', () => {
  assert.deepEqual(classifyTrainService('D299', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 0,
    level: 'DJ',
    prefix: 'D',
    filterKeys: ['CR', 'D', 'DJ'],
    validationMaxSpeedKmh: 160,
    rolloverMaxSpeedKmh: 200,
  });
  assert.deepEqual(classifyTrainService('D300', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), {
    network: 'CR',
    highSpeed: 1,
    level: 'DC',
    prefix: 'D',
    filterKeys: ['CR', 'D', 'DC'],
    validationMaxSpeedKmh: 350,
    rolloverMaxSpeedKmh: 400,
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
});

test('generic train filtering consumes normalized filter keys without network branches', () => {
  const filter = createTrainServiceFilterPreset(true);
  const dFilter = filter.D;
  assert.ok(dFilter);
  dFilter.active = false;

  assert.equal(matchesTrainServiceFilter(classifyTrainService('D300', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), filter), false);
  assert.equal(matchesTrainServiceFilter(classifyTrainService('G1', { network: 'CR' }, CURRENT_RAIL_SYSTEM_PROFILE), filter), true);
  assert.equal(isValidTrainServiceName('0203', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainReference('THSR:0203', CURRENT_RAIL_SYSTEM_PROFILE), true);
  assert.equal(isValidTrainReference('THSR-0203', CURRENT_RAIL_SYSTEM_PROFILE), false);
  assert.equal(isValidTrainReference('THSR:12345', CURRENT_RAIL_SYSTEM_PROFILE), false);
});

test('current CR conventional train prefixes classify, validate and filter independently', () => {
  const codes = ['Z392', 'N48', 'V3089', 'Y711'];
  const profile = CURRENT_RAIL_SYSTEM_PROFILE;
  const filter = createTrainServiceFilterPreset(true);
  const services = codes.map(name => classifyTrainService(name, { network: 'CR' }, profile));
  assert.deepEqual(getTrainServiceFilterGroups(services)[0]!.rows[0]!.keys, ['G', 'D', 'C', 'S', 'Z', 'N', 'V', 'Y']);
  assert.equal(getTrainServiceFilterGroups(services)[0]!.rows.length, 2);

  for (const [index, service] of services.entries()) {
    const name = codes[index]!;
    const prefix = name[0]!;
    assert.deepEqual(service, {
      network: 'CR',
      highSpeed: 0,
      level: 'PS',
      prefix,
      filterKeys: ['CR', prefix, 'PS'],
      validationMaxSpeedKmh: 160,
      rolloverMaxSpeedKmh: 200,
    });
    assert.equal(isValidTrainServiceName(name, profile), true);
    assert.equal(isValidTrainReference(`CR:${name}`, profile), true);
    assert.equal(filter[prefix]?.label, prefix);
    filter[prefix]!.active = false;
    assert.deepEqual(services.filter(train => !matchesTrainServiceFilter(train, filter)), [service]);
    filter[prefix]!.active = true;
  }
});

test('historical CR prefixes remain searchable and appear when the loaded timetable uses them', () => {
  const codes = ['T1', 'K7105', '5801'];
  const profile = CURRENT_RAIL_SYSTEM_PROFILE;
  const services = codes.map(name => classifyTrainService(name, { network: 'CR' }, profile));
  assert.ok(codes.every(name => isValidTrainReference(`CR:${name}`, profile)));
  assert.deepEqual(services.map(train => [train.prefix, train.level]), [['T', 'PS'], ['K', 'PS'], ['O', 'PS']]);
  assert.deepEqual(
    getTrainServiceFilterGroups([services[1]!])[0]!.rows[1]!.keys,
    ['K'],
  );
  assert.deepEqual(getTrainServiceFilterGroups(services)[0]!.rows[1]!.keys, ['T', 'K', 'O']);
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
