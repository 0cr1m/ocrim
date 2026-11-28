import { resolveStationQueryGroups } from '../src/presentation/stationQuery.ts';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildQueuedStationInput,
  classifyUnifiedSearchInput,
  isValidTrainReferenceInput,
  moveQueuedStation,
  removeQueuedStation,
} from '../src/features/search/stationSearchInput.ts';
import {
  buildUnifiedSearchSuggestions,
} from '../src/features/search/searchSuggestions.ts';

test('route and transfer candidates exclude trains before applying their result limit', () => {
  const core = {
    rail: { stationsById: new Map([
      ['s1', { id: 's1', name: 'G123站', cityName: 'G123城' }],
      ['s2', { id: 's2', name: 'G123东站', cityName: 'G123城' }],
    ]) },
    trains: { trainsMap: new Map([
      ['CR:G123', { id: 'CR:G123', name: 'G123', network: 'CR' }],
      ['CR:G1234', { id: 'CR:G1234', name: 'G1234', network: 'CR' }],
    ]) },
  };
  assert.deepEqual(
    buildUnifiedSearchSuggestions({ core, query: 'G123', limit: 2 }).map(({ type }) => type),
    ['city', 'train'],
  );
  assert.deepEqual(
    buildUnifiedSearchSuggestions({ core, query: 'G123', types: ['station'], limit: 2 })
      .map(({ type, value }) => ({ type, value })),
    [{ type: 'station', value: 'G123东站' }, { type: 'station', value: 'G123站' }],
  );
  const transferSuggestions = buildUnifiedSearchSuggestions({
    core, query: 'G123', types: ['station', 'city'], limit: 3,
  });
  assert.equal(transferSuggestions.length, 3);
  assert.equal(transferSuggestions.some(({ type }) => type === 'train'), false);
  assert.equal(transferSuggestions.find(({ type }) => type === 'city')?.inputValue, 'G123城+');
  assert.deepEqual(
    buildUnifiedSearchSuggestions({ core, query: 'G123站，G123', types: ['station'] })
      .map(({ inputValue }) => inputValue),
    ['G123站，G123东站'],
  );
});

test('RailGo secondary numbers find one suggestion with the stable primary train ID', () => {
  const core = { trains: { trainsMap: new Map([
    ['CR:K7105', { id: 'CR:K7105', name: 'K7105', network: 'CR', numberFull: ['K7105', 'K7108'] }],
  ]) } };
  for (const query of ['K7105', 'K7108', 'K7105/K7108']) {
    const suggestions = buildUnifiedSearchSuggestions({ core, query });
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0]!.trainId, 'CR:K7105');
    assert.equal(suggestions[0]!.value, 'K7105/K7108');
  }
});

test('station suggestions are committed with a separator for the next station', () => {
  assert.equal(buildQueuedStationInput('北京南'), '北京南，');
  assert.equal(buildQueuedStationInput('北京南,济南西'), '北京南,济南西，');
  assert.equal(buildQueuedStationInput('北京南，济南西，'), '北京南，济南西，');
  assert.equal(buildQueuedStationInput(''), '');
});

test('station reordering preserves drafts and shifts intervening stations in both directions', () => {
  assert.equal(moveQueuedStation('甲，乙，丙，', 0, 2), '乙，丙，甲，');
  assert.equal(moveQueuedStation('甲，乙，丙，', 2, 0), '丙，甲，乙，');
  assert.equal(moveQueuedStation('甲,乙，丙， 南', 1, 2), '甲，丙，乙， 南');
  assert.equal(moveQueuedStation('甲+，乙，甲+，', 2, 1), '甲+，甲+，乙，');
  assert.equal(moveQueuedStation('甲，乙，草稿', 0, 2), '甲，乙，草稿');
  assert.equal(moveQueuedStation('甲，乙，', -1, 1), '甲，乙，');
  assert.equal(moveQueuedStation('甲，乙，', 0.5, 1), '甲，乙，');
  assert.equal(moveQueuedStation('甲，', 0, 0), '甲，');
  assert.equal(moveQueuedStation('', 0, 1), '');
});

test('deleting after reordering removes the displayed station and retains the draft', () => {
  const reordered = moveQueuedStation('甲，乙，丙， 南', 0, 2);
  assert.equal(removeQueuedStation(reordered, 0), '丙，甲， 南');
  assert.equal(removeQueuedStation(reordered, 1), '乙，甲， 南');
  assert.equal(removeQueuedStation(reordered, 2), '乙，丙， 南');
  assert.equal(removeQueuedStation('甲， 南', 0), ' 南');
  assert.equal(removeQueuedStation('甲，', 0), '');
});

test('isValidTrainReferenceInput accepts display names and current unique train IDs only', () => {
  const validCodes = [
    '1',
    '1234',
    'G1',
    'K123/K124',
    'G1/D2/3',
    'N48',
    'V3089',
    'CR:Y711',
    'CR:N48/V3089/Y711',
    'TR:1',
    'THSR:0203',
  ];
  const invalidCodes = [
    '',
    'G12345',
    'K123abc',
    'G1/D2tail',
    'prefixTRA-123',
    'TRA-1',
    'THSR-0203',
    'T-123',
    '|-123',
    'TRA-12345',
    '/G1',
    'G1/',
    'G1//D2',
  ];

  validCodes.forEach((trainReference) => assert.equal(
    isValidTrainReferenceInput(trainReference),
    true,
    trainReference,
  ));
  invalidCodes.forEach((trainReference) => assert.equal(
    isValidTrainReferenceInput(trainReference),
    false,
    trainReference,
  ));
  assert.deepEqual(classifyUnifiedSearchInput('v3089'), { kind: 'train', trainReference: 'V3089' });
});

test('buildUnifiedSearchSuggestions limits unified search hints to 100 items', () => {
  const trainEntries = Array.from({ length: 120 }, (_, index) => {
    const name = `G${index + 1}`;
    const id = `CR:${name}`;
    return [id, { id, name, network: 'CR' }] as const;
  });
  const core = {
    rail: {
      stationsById: new Map(),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map(trainEntries),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: 'G',
    limit: 100,
  });

  assert.equal(suggestions.length, 100);
  assert.deepEqual(suggestions[0], {
    type: 'train',
    typeLabel: '车次',
    value: 'G1',
    inputValue: 'G1',
    trainId: 'CR:G1',
    description: 'CR',
  });
});

test('suggestion sorting preserves numeric names, duplicate identity order, and prefix rank', () => {
  const trainIds = ['CR:G2', 'CR:G10', 'THSR:G2', 'CR:G1', 'CR:ZG2', 'CR:G02', 'CR:G20'];
  const core = {
    rail: { stationsById: new Map([
      ['station10', { id: 'station10', name: '甲站10' }],
      ['station2', { id: 'station2', name: '甲站2' }],
      ['station1', { id: 'station1', name: '甲站1' }],
    ]) },
    trains: { trainsMap: new Map(trainIds.map((id) => (
      [id, { id, name: id.split(':')[1]!, network: id.split(':')[0]! }]
    ))) },
  };
  assert.deepEqual(
    buildUnifiedSearchSuggestions({ core, query: 'G' }).map((suggestion) => suggestion.trainId),
    ['CR:G1', 'CR:G2', 'THSR:G2', 'CR:G02', 'CR:G10', 'CR:G20', 'CR:ZG2'],
  );
  assert.deepEqual(
    buildUnifiedSearchSuggestions({ core, query: 'G2' }).map((suggestion) => suggestion.trainId),
    ['CR:G2', 'THSR:G2', 'CR:G20', 'CR:ZG2'],
  );
  assert.deepEqual(
    buildUnifiedSearchSuggestions({ core, query: '甲' }).map((suggestion) => suggestion.value),
    ['甲站1', '甲站2', '甲站10'],
  );
});

test('buildUnifiedSearchSuggestions replaces the active station token after comma', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:甲站', { id: 'CR:甲站', name: '甲站' }],
        ['CR:乙站', { id: 'CR:乙站', name: '乙站' }],
        ['CR:乙东', { id: 'CR:乙东', name: '乙东' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map([
        ['Y1', ['CR:Y1']],
      ]),
      trainsMap: new Map([
        ['CR:Y1', { id: 'CR:Y1', name: 'Y1', network: 'CR' }],
      ]),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: '甲站,乙',
    limit: 100,
  });

  assert.deepEqual(suggestions, [
    {
      type: 'station',
      typeLabel: '车站',
      value: '乙东',
      inputValue: '甲站,乙东',
    },
    {
      type: 'station',
      typeLabel: '车站',
      value: '乙站',
      inputValue: '甲站,乙站',
    },
  ]);
});

test('buildUnifiedSearchSuggestions excludes stations already selected in an earlier token', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:甲站', { id: 'CR:甲站', name: '甲站' }],
        ['CR:甲东', { id: 'CR:甲东', name: '甲东' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map(),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: '甲站，甲',
    limit: 10,
  });

  assert.equal(suggestions.some((item) => item.value === '甲站'), false);
  assert.equal(suggestions.some((item) => item.value === '甲东'), true);
});

test('buildUnifiedSearchSuggestions matches optional station full pinyin and initials', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:广州南', { id: 'CR:广州南', name: '广州南', networkId: 'CR' }],
        ['CR:无拼音', { id: 'CR:无拼音', name: '无拼音', networkId: 'CR' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map(),
      stationPinyinByName: new Map([
        ['广州南', { full: 'guangzhounan', initials: 'gzn' }],
      ]),
    },
  };

  assert.equal(buildUnifiedSearchSuggestions({ core, query: 'guangzhou' })[0]?.value, '广州南');
  assert.equal(buildUnifiedSearchSuggestions({ core, query: 'GZN' })[0]?.value, '广州南');
  assert.equal(buildUnifiedSearchSuggestions({ core, query: '无拼' })[0]?.value, '无拼音');
  assert.deepEqual(buildUnifiedSearchSuggestions({ core, query: 'wpy' }), []);
});

test('buildUnifiedSearchSuggestions keeps Chinese search working without a pinyin index', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:广州南', { id: 'CR:广州南', name: '广州南', networkId: 'CR' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map(),
    },
  };

  assert.equal(buildUnifiedSearchSuggestions({ core, query: '广州' })[0]?.value, '广州南');
  assert.deepEqual(buildUnifiedSearchSuggestions({ core, query: 'gzn' }), []);
});

test('buildUnifiedSearchSuggestions includes train origin and destination', () => {
  const train = {
    id: 'CR:D1/D2',
    name: 'D1/D2',
    network: 'CR',
    stops: [
      { station: '始发站' },
      { station: '终到站' },
    ],
  };
  const core = {
    rail: {
      stationsById: new Map(),
    },
    trains: {
      trainIdsByName: new Map([
        ['D1', ['CR:D1/D2']],
        ['D2', ['CR:D1/D2']],
      ]),
      trainsMap: new Map([
        ['CR:D1/D2', train],
      ]),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: 'D1',
    limit: 100,
  });

  assert.deepEqual(suggestions[0], {
    type: 'train',
    typeLabel: '车次',
    value: 'D1/D2',
    inputValue: 'D1/D2',
    trainId: 'CR:D1/D2',
    description: 'CR · 始发站 - 终到站',
  });
});

test('buildUnifiedSearchSuggestions dedupes train aliases to the full display name', () => {
  const train = {
    id: 'CR:Z11/Z14',
    name: 'Z11/Z14',
    network: 'CR',
    stops: [
      { station: '广州站' },
      { station: '哈尔滨西' },
    ],
  };
  const core = {
    rail: {
      stationsById: new Map(),
    },
    trains: {
      trainIdsByName: new Map([
        ['Z11', ['CR:Z11/Z14']],
        ['Z14', ['CR:Z11/Z14']],
        ['Z11/Z14', ['CR:Z11/Z14']],
      ]),
      trainsMap: new Map([
        ['CR:Z11/Z14', train],
      ]),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: 'Z11',
    limit: 100,
  });

  assert.deepEqual(suggestions, [
    {
      type: 'train',
      typeLabel: '车次',
      value: 'Z11/Z14',
      inputValue: 'Z11/Z14',
      trainId: 'CR:Z11/Z14',
      description: 'CR · 广州站 - 哈尔滨西',
    },
  ]);
});

test('buildUnifiedSearchSuggestions includes city hints for station searches', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:南京南', { id: 'CR:南京南', name: '南京南', cityName: '南京' }],
        ['CR:南京站', { id: 'CR:南京站', name: '南京站', cityName: '南京' }],
        ['CR:南京东', { id: 'CR:南京东', name: '南京东', cityName: '南京' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map(),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: '南京',
    limit: 100,
  });

  assert.deepEqual(suggestions[0], {
    type: 'city',
    typeLabel: '城市',
    value: '南京',
    inputValue: '南京+',
    description: '3 个车站',
  });
  assert.equal(suggestions.some((item) => item.type === 'station' && item.value === '南京南'), true);
});

test('buildUnifiedSearchSuggestions prioritizes cities and sorts stations by train count', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:广州', { id: 'CR:广州', name: '广州', cityName: '广州' }],
        ['CR:广州东', { id: 'CR:广州东', name: '广州东', cityName: '广州' }],
        ['CR:广州南', { id: 'CR:广州南', name: '广州南', cityName: '广州' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map([
        ['G1', ['CR:G1']],
        ['G2', ['CR:G2']],
        ['G3', ['CR:G3']],
      ]),
      trainsMap: new Map([
        ['CR:G1', { id: 'CR:G1', name: 'G1', network: 'CR', stops: [{ station: '广州南', stationId: 'CR:广州南' }, { station: '深圳北', stationId: 'CR:深圳北' }] }],
        ['CR:G2', { id: 'CR:G2', name: 'G2', network: 'CR', stops: [{ station: '广州南', stationId: 'CR:广州南' }, { station: '长沙南', stationId: 'CR:长沙南' }] }],
        ['CR:G3', { id: 'CR:G3', name: 'G3', network: 'CR', stops: [{ station: '广州', stationId: 'CR:广州' }, { station: '广州东', stationId: 'CR:广州东' }] }],
      ]),
    },
  };

  const suggestions = buildUnifiedSearchSuggestions({
    core,
    query: '广州',
    limit: 100,
  });
  const stationSuggestions = suggestions.filter((item) => item.type === 'station');

  assert.equal(suggestions[0]!.type, 'city');
  assert.deepEqual(stationSuggestions.map((item) => [item.value, item.description]), [
    ['广州南', '2 趟列车'],
    ['广州', '1 趟列车'],
    ['广州东', '1 趟列车'],
  ]);
});

test('buildUnifiedSearchSuggestions applies city hints to the active comma token', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['CR:甲站', { id: 'CR:甲站', name: '甲站', cityName: '甲城' }],
        ['CR:乙站', { id: 'CR:乙站', name: '乙站', cityName: '乙城' }],
        ['CR:乙东', { id: 'CR:乙东', name: '乙东', cityName: '乙城' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map(),
    },
  };

  const citySuggestion = buildUnifiedSearchSuggestions({
    core,
    query: '甲站,乙',
    limit: 100,
  }).find((item) => item.type === 'city');

  assert.deepEqual(citySuggestion, {
    type: 'city',
    typeLabel: '城市',
    value: '乙城',
    inputValue: '甲站,乙城+',
    description: '2 个车站',
  });
});

test('buildUnifiedSearchSuggestions shows one name for multiple unique station IDs', () => {
  const core = {
    rail: {
      stationsById: new Map([
        ['TR:臺北', { id: 'TR:臺北', name: '臺北', networkId: 'TR' }],
        ['THSR:臺北', { id: 'THSR:臺北', name: '臺北', networkId: 'THSR' }],
      ]),
    },
    trains: {
      trainIdsByName: new Map(),
      trainsMap: new Map([
        ['TR:1', { id: 'TR:1', name: '1', network: 'TR', stops: [{ stationId: 'TR:臺北', station: '臺北' }] }],
        ['THSR:0203', { id: 'THSR:0203', name: '0203', network: 'THSR', stops: [{ stationId: 'THSR:臺北', station: '臺北' }] }],
      ]),
    },
  };

  assert.deepEqual(buildUnifiedSearchSuggestions({ core, query: '臺北' }), [{
    type: 'station',
    typeLabel: '车站',
    value: '臺北',
    inputValue: '臺北',
    description: 'THSR / TR · 2 趟列车',
  }]);
});

test('buildUnifiedSearchSuggestions displays duplicate train names but submits unique IDs', () => {
  const core = {
    rail: { stationsById: new Map() },
    trains: {
      trainIdsByName: new Map([['1', ['CR:1', 'TR:1']]]),
      trainsMap: new Map([
        ['CR:1', { id: 'CR:1', name: '1', network: 'CR' }],
        ['TR:1', { id: 'TR:1', name: '1', network: 'TR' }],
      ]),
    },
  };

  assert.deepEqual(buildUnifiedSearchSuggestions({ core, query: '1' }), [
    { type: 'train', typeLabel: '车次', value: '1', inputValue: '1', trainId: 'CR:1', description: 'CR' },
    { type: 'train', typeLabel: '车次', value: '1', inputValue: '1', trainId: 'TR:1', description: 'TR' },
  ]);
});

test('resolveStationQueryGroups expands direct city input when no exact station matches', () => {
  const stationsById = new Map([
    ['CR:南京南', { id: 'CR:南京南', name: '南京南', cityName: '南京' }],
    ['CR:南京站', { id: 'CR:南京站', name: '南京站', cityName: '南京' }],
  ]);

  const result = resolveStationQueryGroups([['南京']], stationsById);

  assert.deepEqual(result.stations, [['CR:南京南', 'CR:南京站']]);
  assert.equal(result.stationQueryGroups[0]!.isCityQuery, true);
  assert.equal(result.stationQueryGroups[0]!.cityName, '南京');
});

test('search suggestions reuse dataset indexes across drafts and rebuild for replacement data', () => {
  let stopReads = 0;
  const stops = [
    { stationId: 'A', station: '甲站' },
    { stationId: 'B', station: '乙站' },
  ];
  const train = {
    id: 'CR:G1',
    name: 'G1',
    network: 'CR',
    get stops() {
      stopReads += 1;
      return stops;
    },
  };
  const core = {
    rail: {
      stationsById: new Map([
        ['A', { id: 'A', name: '甲站', cityName: '甲城' }],
        ['B', { id: 'B', name: '乙站', cityName: '乙城' }],
      ]),
    },
    trains: { trainsMap: new Map([['CR:G1', train]]) },
  };

  const first = buildUnifiedSearchSuggestions({ core, query: '甲站' });
  assert.equal(first[0]?.description, '1 趟列车');
  const initialStopReads = stopReads;
  assert.ok(initialStopReads > 0);
  assert.equal(buildUnifiedSearchSuggestions({ core, query: '乙站' })[0]?.value, '乙站');
  assert.equal(buildUnifiedSearchSuggestions({ core, query: 'G1' })[0]?.description, 'CR · 甲站 - 乙站');
  assert.equal(stopReads, initialStopReads, 'editing a draft must not scan the full train schedule again');

  buildUnifiedSearchSuggestions({ core: { ...core }, query: '甲站' });
  assert.ok(stopReads > initialStopReads, 'a different core owns a different index');
  core.trains.trainsMap = new Map([
    ['CR:G1', train],
    ['CR:G2', { ...train, id: 'CR:G2', name: 'G2' }],
  ]);
  assert.equal(buildUnifiedSearchSuggestions({ core, query: '甲站' })[0]?.description, '2 趟列车');
  core.rail.stationsById = new Map([['C', { id: 'C', name: '丙站', cityName: '丙城' }]]);
  assert.deepEqual(buildUnifiedSearchSuggestions({ core, query: '甲站' }), []);
  assert.equal(buildUnifiedSearchSuggestions({ core, query: '丙站' })[0]?.value, '丙站');
});

test('search indexes prepared before train loading rebuild when train data is attached to the same core', () => {
  const core: NonNullable<Parameters<typeof buildUnifiedSearchSuggestions>[0]>['core'] = {
    rail: { stationsById: new Map([['A', { id: 'A', name: '甲站' }]]) },
    trains: null,
  };
  assert.equal(buildUnifiedSearchSuggestions({ core, query: '甲站' })[0]?.description, undefined);
  core.trains = {
    trainsMap: new Map([
      ['CR:G1', { id: 'CR:G1', name: 'G1', stops: [{ stationId: 'A', station: '甲站' }] }],
    ]),
  };
  assert.equal(buildUnifiedSearchSuggestions({ core, query: '甲站' })[0]?.description, '1 趟列车');
});
