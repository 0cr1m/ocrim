/** OSM 混合编码和默认字段编码的往返与错误边界。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeOsmHybrid, encodeOsmHybrid, isOsmHybrid } from '../core/codecs.ts';

import { decodeOsmWayDefaults, encodeOsmWayDefaults, getOsmWayDefaultsEncoding, hasCanonicalOsmWayDefaults, OSM_WAY_DEFAULTS_ENCODING } from '../core/codecs.ts';

// 混合二进制格式
/** 为畸形容器测试重写 JSON 元数据，保持有效头长度与原几何；不修改原始字节。 */
function rewriteMetadata(bytes: Uint8Array, change: (metadata: Record<string, unknown>) => void): Uint8Array {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metadataLength = header.getUint32(8, true);
  const geometry = bytes.subarray(16 + metadataLength);
  const metadata = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + metadataLength))) as Record<string, unknown>;
  change(metadata);
  const changed = new TextEncoder().encode(JSON.stringify(metadata));
  const output = new Uint8Array(16 + changed.length + geometry.length);
  output.set(bytes.subarray(0, 8));
  const outputHeader = new DataView(output.buffer);
  outputHeader.setUint32(8, changed.length, true);
  outputHeader.setUint32(12, geometry.length, true);
  output.set(changed, 16);
  output.set(geometry, 16 + changed.length);
  return output;
}

/** 为 varint 边界测试替换几何流，保持元数据和长度声明有效，无输入修改。 */
function rewriteGeometry(bytes: Uint8Array, geometry: number[]): Uint8Array {
  const metadataLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  const output = new Uint8Array(16 + metadataLength + geometry.length);
  output.set(bytes.subarray(0, 16 + metadataLength));
  new DataView(output.buffer).setUint32(12, geometry.length, true);
  output.set(geometry, 16 + metadataLength);
  return output;
}

test('OSM hybrid restores exact JSON fields, order, integer heads and independent tag values', () => {
  const root = {
    metadata: { wayDefaultsEncoding: 'omit-empty-v1', version: '测试' },
    ways: [
      { tags: { name: '', nested: { value: [1, null] } }, osmWayIds: [42, 12],
        ways: [{ nodes: [], tag: 'N' }, { nodes: [12345678, -9876543, -10, 30], tag: 'B' }],
        len: 12.3456789012345, endpos: [[1.234, 90.01], [4.567, -1.2]], extra: null },
      { ways: [{ tag: 'T', nodes: [12345699, -9876500, 100, -20] }, { nodes: [0, 0], tag: 'N' }],
        osmWayIds: [100, 2], tags: { name: '', nested: { value: [1, null] } }, extra: [] },
      { extra: {}, tags: null },
      {},
    ],
    stations: { 'CR:测试': { pos: [1.23456789, -1.23456789], nodes: [] } },
    outline: [[-0.12, 0.34]],
  };
  const before = structuredClone(root);
  const bytes = encodeOsmHybrid(root);
  const snapshot = bytes.slice();
  assert.equal(isOsmHybrid(bytes), true);
  const restored = decodeOsmHybrid(bytes);
  assert.deepEqual(restored, before);
  assert.equal(JSON.stringify(restored), JSON.stringify(before));
  assert.deepEqual(root, before);
  assert.deepEqual(bytes, snapshot);
  const ways = restored.ways as Array<Record<string, unknown>>;
  const firstTags = ways[0]!.tags as { nested: { value: unknown[] } };
  const secondTags = ways[1]!.tags as { nested: { value: unknown[] } };
  firstTags.nested.value.push('修改');
  assert.deepEqual(secondTags.nested.value, [1, null]);
  assert.deepEqual(root.ways[0]!.tags?.nested.value, [1, null]);
});

test('OSM hybrid preserves special JSON keys and handles empty or nonzero-offset byte views', () => {
  const source = JSON.parse('{"__proto__":{"safe":true},"ways":[{"__proto__":{"local":true},"tags":{"__proto__":{"nested":true}},"ways":[{"nodes":[0,0],"tag":"N"}]}],"constructor":"field"}') as Record<string, unknown>;
  const encoded = encodeOsmHybrid(source);
  const padded = new Uint8Array(encoded.length + 19);
  padded.set(encoded, 11);
  const decoded = decodeOsmHybrid(padded.subarray(11, 11 + encoded.length));
  assert.equal(JSON.stringify(decoded), JSON.stringify(source));
  assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
  assert.equal(Object.hasOwn(decoded, '__proto__'), true);
  assert.equal(Object.getPrototypeOf((decoded.ways as object[])[0]), Object.prototype);
  assert.equal(({} as Record<string, unknown>).safe, undefined);
  for (const empty of [{ ways: [] }, { ways: [{}] }, { ways: [{ ways: [] }] }]) {
    assert.deepEqual(decodeOsmHybrid(encodeOsmHybrid(empty)), empty);
  }
  assert.equal(isOsmHybrid(new Uint8Array()), false);
  assert.equal(isOsmHybrid(new TextEncoder().encode('OSMCOL02')), false);
});

test('OSM hybrid signed varints cover full safe integer range without changing other geometry deltas', () => {
  for (const integer of [0, 1, -1, 63, -64, 64, -65, 8191, -8192, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]) {
    const root = { ways: [{ ways: [{ nodes: [integer, integer, integer, integer], tag: 'N' }], osmWayIds: [Number.MAX_SAFE_INTEGER, 0] }] };
    assert.deepEqual(decodeOsmHybrid(encodeOsmHybrid(root)), root);
  }
  const overflow = { ways: [
    { ways: [{ nodes: [Number.MAX_SAFE_INTEGER, 0], tag: 'N' }] },
    { ways: [{ nodes: [-Number.MAX_SAFE_INTEGER, 0], tag: 'N' }] },
  ] };
  assert.throws(() => encodeOsmHybrid(overflow), /头差值/);
});

test('OSM hybrid encoder rejects unsupported or lossy inputs before publication', () => {
  for (const root of [null, [], {}, { ways: null }, { ways: [null] }, { ways: new Array(1) }]) {
    assert.throws(() => encodeOsmHybrid(root));
  }
  for (const segment of [
    null, { nodes: [0, 0], tag: 'X' }, { nodes: [0], tag: 'N' },
    { nodes: [0, Infinity], tag: 'N' }, { nodes: [-0, 0], tag: 'N' },
    { nodes: [Number.MAX_SAFE_INTEGER + 1, 0], tag: 'N' },
    { nodes: new Array(2), tag: 'N' }, { nodes: [[0, 0]], tag: 'N' },
    { nodes: [0, 0], tag: 'N', extension: 1 }, { nodes: [0, 0] },
  ]) {
    assert.throws(() => encodeOsmHybrid({ ways: [{ ways: [segment] }] }));
  }
  for (const osmWayIds of [null, [-1], [0.5], [-0], [undefined], new Array(1)]) {
    assert.throws(() => encodeOsmHybrid({ ways: [{ osmWayIds }] }));
  }
  for (const extra of [undefined, NaN, Infinity, -0, 1n, new Date(), () => {}, Symbol('value')]) {
    assert.throws(() => encodeOsmHybrid({ ways: [], extra }));
  }
  const circular: Record<string, unknown> = {};
  circular.circular = circular;
  assert.throws(() => encodeOsmHybrid({ ways: [{ extra: circular }] }), /循环引用/);
});

test('OSM hybrid encoder rejects custom JSON serialization and array properties at every boundary', () => {
  const prototype = { toJSON: () => ({ changed: true }) };
  const root = Object.assign(Object.create(prototype) as Record<string, unknown>, { ways: [] });
  const way = Object.assign(Object.create(prototype) as Record<string, unknown>, { ways: [] });
  const segment = Object.assign(Object.create(prototype) as Record<string, unknown>, { nodes: [0, 0], tag: 'N' });
  assert.throws(() => encodeOsmHybrid(root), /非 JSON 对象/);
  assert.throws(() => encodeOsmHybrid({ ways: [way] }), /非 JSON 对象/);
  assert.throws(() => encodeOsmHybrid({ ways: [{ ways: [segment] }] }), /非 JSON 对象/);
  const ownSerialization: Record<string, unknown> = { ways: [] };
  Object.defineProperty(ownSerialization, 'toJSON', { value: () => ({ changed: true }) });
  assert.throws(() => encodeOsmHybrid(ownSerialization), /toJSON/);
  for (const change of [
    (array: unknown[]) => { Object.defineProperty(array, 'extra', { value: true, enumerable: true }); },
    (array: unknown[]) => { Object.defineProperty(array, Symbol('field'), { value: true }); },
    (array: unknown[]) => { Object.defineProperty(array, 'toJSON', { value: () => [] }); },
  ]) {
    for (const field of ['extra', 'nodes', 'osmWayIds']) {
      const array: unknown[] = [0, 0];
      change(array);
      const input = field === 'extra' ? { ways: [], extra: array }
        : field === 'nodes' ? { ways: [{ ways: [{ nodes: array, tag: 'N' }] }] }
          : { ways: [{ osmWayIds: array }] };
      assert.throws(() => encodeOsmHybrid(input));
    }
  }
});

test('OSM hybrid decoder rejects invalid headers, UTF-8, field columns and dictionary indexes', () => {
  const encoded = encodeOsmHybrid({ ways: [{ tags: {}, extra: null, osmWayIds: [42], ways: [{ nodes: [0, 0], tag: 'N' }] }, {}] });
  assert.throws(() => decodeOsmHybrid(encoded.subarray(0, 12)), /头截断/);
  const wrongMagic = encoded.slice();
  wrongMagic[7] = 50;
  assert.throws(() => decodeOsmHybrid(wrongMagic), /版本/);
  assert.throws(() => decodeOsmHybrid(encoded.subarray(0, encoded.length - 1)), /长度/);
  const wrongUtf8 = encoded.slice();
  wrongUtf8[16] = 255;
  assert.throws(() => decodeOsmHybrid(wrongUtf8));
  const mutations: Array<(metadata: Record<string, unknown>) => void> = [
    metadata => { metadata.extra = 1; },
    metadata => { metadata.root = { ways: [] }; },
    metadata => { metadata.shapes = [['ways', 'ways']]; },
    metadata => { metadata.wayShapes = [999, 0]; },
    metadata => { metadata.wayShapes = [null, 0]; },
    metadata => { (metadata.columns as Record<string, unknown>).ways = []; },
    metadata => { (metadata.columns as Record<string, unknown>).extra = [null]; },
    metadata => { (metadata.columns as Record<string, unknown>).extra = [null, 1]; },
    metadata => { (metadata.columns as Record<string, unknown>).unexpected = [null, null]; },
    metadata => { (metadata.columns as Record<string, unknown>).tags = [99, null]; },
    metadata => { (metadata.columns as Record<string, unknown>).osmWayIds = [[0.5], null]; },
    metadata => { (metadata.columns as Record<string, unknown>).osmWayIds = [[-1], null]; },
    metadata => { metadata.reversedSegmentKeys = [0, 0]; },
    metadata => { metadata.reversedSegmentKeys = [-1]; },
    metadata => { metadata.reversedSegmentKeys = [1]; },
  ];
  for (const mutate of mutations) assert.throws(() => decodeOsmHybrid(rewriteMetadata(encoded, mutate)));
});

test('OSM hybrid decoder rejects malformed varints, geometry counts, tags and trailing bytes', () => {
  const encoded = encodeOsmHybrid({ ways: [{ ways: [{ nodes: [0, 0], tag: 'N' }] }] });
  const corruptions = [
    [2, 0, 2, 0, 0], // 段数量超过余下字节的最低需求。
    [1, 3, 2, 0, 0], // 未知 tag。
    [1, 0, 1, 0], // 奇数节点数量。
    [1, 0, 4, 0, 0], // 节点数量超过余下字节。
    [128, 0, 0, 2, 0, 0], // 非标准段数量。
    [1, 0, 2, 128, 0, 0], // 非标准有符号值。
    [1, 0, 2, 128, 128], // 截断 varint。
    [1, 0, 2, 128, 128, 128, 128, 128, 128, 128, 128, 128, 0], // 溢出或过长。
    [1, 0, 2, 0, 0, 0], // 尾随字节。
  ];
  for (const geometry of corruptions) assert.throws(() => decodeOsmHybrid(rewriteGeometry(encoded, geometry)));
});

test('OSM hybrid parsed metadata validation still rejects overflowing JSON numbers and negative zero', () => {
  const marker = 12345678;
  for (const source of [
    { ways: [], extra: marker },
    { ways: [{ extra: marker }] },
    { ways: [{ tags: { extra: marker } }] },
  ]) {
    const encoded = encodeOsmHybrid(source);
    const metadataLength = new DataView(encoded.buffer).getUint32(8, true);
    const metadata = new TextDecoder().decode(encoded.subarray(16, 16 + metadataLength));
    for (const invalidNumber of ['1e999999', '-0      ']) {
      const changed = encoded.slice();
      changed.set(new TextEncoder().encode(metadata.replace(String(marker), invalidNumber)), 16);
      assert.throws(() => decodeOsmHybrid(changed), /数值/);
    }
  }
  const overflowHead = encodeOsmHybrid({ ways: [
    { ways: [{ nodes: [Number.MAX_SAFE_INTEGER, 0], tag: 'N' }] },
    { ways: [{ nodes: [Number.MAX_SAFE_INTEGER, 0], tag: 'N' }] },
  ] });
  overflowHead[overflowHead.length - 2] = 2;
  assert.throws(() => decodeOsmHybrid(overflowHead), /几何头/);
});

// 默认字段压缩
test('OSM defaults encoding keeps absent markers legacy and rejects unknown metadata', () => {
  assert.equal(getOsmWayDefaultsEncoding({}), 'legacy');
  assert.equal(getOsmWayDefaultsEncoding({ metadata: {} }), 'legacy');
  assert.equal(getOsmWayDefaultsEncoding({ metadata: { wayDefaultsEncoding: OSM_WAY_DEFAULTS_ENCODING } }), OSM_WAY_DEFAULTS_ENCODING);
  for (const marker of [null, false, '', 0, [], 'other-v1']) {
    assert.throws(() => getOsmWayDefaultsEncoding({ metadata: { wayDefaultsEncoding: marker } }), /未知 OSM 默认字段编码/);
  }
  for (const metadata of [null, [], 'omit-empty-v1']) {
    assert.throws(() => getOsmWayDefaultsEncoding({ metadata }), /metadata 必须是对象/);
  }
  for (const root of [null, [], 'data']) assert.throws(() => getOsmWayDefaultsEncoding(root), /根节点必须是对象/);
});

test('OSM default encoding removes only exact empty values without mutating source fields', () => {
  const source = {
    tags: { name: '', railway: 'rail', electrified: 0, service: false },
    neighbour: [] as number[], oneway: 0, len: 1, osmWayIds: [123],
    endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 10, 0] }],
  };
  const before = structuredClone(source);
  const encoded = encodeOsmWayDefaults(source);
  assert.deepEqual(encoded, {
    tags: { railway: 'rail', electrified: 0, service: false },
    len: 1, osmWayIds: [123], endpos: source.endpos, ways: source.ways,
  });
  assert.notEqual(encoded, source);
  assert.notEqual(encoded.tags, source.tags);
  assert.equal(encoded.ways, source.ways, 'geometry is unchanged');
  const restored = decodeOsmWayDefaults(encoded);
  assert.deepEqual(restored, { tags: source.tags, neighbour: source.neighbour, oneway: source.oneway });
  restored.tags.name = '修改后的名称';
  restored.neighbour.push(1);
  assert.deepEqual(source, before);
  assert.equal(Object.hasOwn(encoded.tags as object, 'name'), false);
});

test('OSM defaults encoding preserves nonempty values and supplies independent arrays', () => {
  for (const oneway of [1, 2, -0]) {
    const source = { tags: { name: '测试线', maxspeed: '160' }, neighbour: [0, 9], oneway };
    const encoded = encodeOsmWayDefaults(source);
    assert.deepEqual(encoded, source);
    const decoded = decodeOsmWayDefaults(encoded);
    assert.deepEqual(decoded, source);
    assert.notEqual(decoded.tags, source.tags);
    assert.notEqual(decoded.neighbour, source.neighbour);
  }
});

test('canonical detection distinguishes absent legacy fields from malformed explicit values', () => {
  assert.equal(hasCanonicalOsmWayDefaults({ tags: { name: '' }, neighbour: [], oneway: 0 }), true);
  for (const way of [{}, { tags: {} }, { tags: { name: '' }, oneway: 0 }, { tags: { name: '' }, neighbour: [] }]) {
    assert.equal(hasCanonicalOsmWayDefaults(way), false);
    assert.throws(() => encodeOsmWayDefaults(way), /缺少完整默认字段/);
  }
  const invalidWays = [
    null, [], { tags: null }, { tags: [] }, { tags: { name: 0 } },
    { tags: {}, neighbour: null }, { tags: {}, neighbour: '0' },
    { tags: {}, neighbour: [null] }, { tags: {}, neighbour: [-1] },
    { tags: {}, neighbour: [0.5] }, { tags: {}, neighbour: [Number.MAX_SAFE_INTEGER + 1] },
    { tags: {}, neighbour: new Array(1) }, { tags: {}, neighbour: undefined },
    { tags: {}, oneway: '0' }, { tags: {}, oneway: Infinity }, { tags: {}, oneway: NaN },
    { tags: {}, oneway: undefined }, { tags: { name: undefined } },
  ];
  for (const way of invalidWays) {
    assert.throws(() => hasCanonicalOsmWayDefaults(way));
    assert.throws(() => decodeOsmWayDefaults(way));
  }
  assert.throws(() => decodeOsmWayDefaults({}), /tags 必须是对象/);
  const first = decodeOsmWayDefaults({ tags: {} });
  const second = decodeOsmWayDefaults({ tags: {} });
  assert.deepEqual(first, { tags: { name: '' }, neighbour: [], oneway: 0 });
  assert.notEqual(first.tags, second.tags);
  assert.notEqual(first.neighbour, second.neighbour);
});
