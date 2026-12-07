import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// Extract only named functions: do not execute startup, read stored records, or use the network.
const source = readFileSync(new URL('../app_script.js', import.meta.url), 'utf8');
function functionSource(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(source);
  assert.ok(match, `Missing function ${name}`);
  const end = source.indexOf('\n}', match.index);
  assert.ok(end > match.index, `Missing closing brace for function ${name}`);
  return source.slice(match.index, end + 2);
}

function sandbox(extraFunctions = []) {
  const classes = new Set();
  const suggestionElement = {
    innerHTML: '',
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) }
  };
  const context = vm.createContext({
    NO_ROOM: '(Chưa có phòng)',
    DATA: [],
    state: { q: '', view: 'people', to: '', loai: '', blood: '', rating: '',
      muon: false, hasPhone: false, missingCmnd: false },
    getPhone: p => p.so_dt || '',
    getBloodType: p => p.nhom_mau || '',
    cleanPhone: value => String(value || '').replace(/\D/g, ''),
    isMuon: p => !!p.testMuon,
    isValidCmnd: value => /^\d{9}(?:\d{3})?$/.test(String(value || '')),
    getSkillRating: p => p.danh_gia_ky_nang ?? null,
    getEthicsRating: p => p.danh_gia_dao_duc ?? null,
    isDisciplineCase: p => !!p.testDiscipline,
    document: { getElementById: id => id === 'sugg' ? suggestionElement : null },
    avatar: () => '',
    verifiedBadgeHtml: () => '',
    highlightName: name => String(name),
    esc: value => String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]),
    t: value => value,
    fetch: () => { throw new Error('Unexpected network call in search test'); }
  });
  const names = ['noAccent', 'roomSearchCode', 'treeSearchParts', 'createSearchQuery',
    'isNearSearchWord', 'workerSearchScore', 'rankSearchRecords', 'rankSearchRooms',
    ...extraFunctions];
  vm.runInContext(names.map(functionSource).join('\n'), context);
  return { context, suggestionElement, classes };
}

function person(id, fields = {}) {
  return { id: `TEST_SEARCH_${id}`, ten_that: 'NHÂN VẬT GIẢ LẬP', ten_ho_so: '',
    phong_o: '', phan_cay: '', khu_vuc: '', so_dt: '', nhom_mau: '',
    to: 'Tổ TEST 1', loai: 'Lao động', ...fields };
}
const ids = rows => Array.from(rows, p => p.id);
const sortedIds = rows => ids(rows).sort();
function assertMatches(context, rows, query, expected) {
  assert.deepEqual(sortedIds(context.rankSearchRecords(rows, query)), sortedIds(expected), query);
}

for (const query of ['1kv8', '01-KV8', '1 kv 08', 'kv8-01', 'phần cây 1 khu vực 8']) {
  test(`tree allocation aliases match the same exact section and zone: ${query}`, () => {
    const { context: c } = sandbox();
    const target = person('TREE_EXACT', { phan_cay: '01-KV8' });
    const rows = [
      person('TREE_SECTION_11', { phan_cay: '11-KV8' }),
      person('TREE_ZONE_18', { phan_cay: '01-KV18' }),
      person('TREE_ZONE_7', { phan_cay: '01-KV7' }),
      person('PHONE_18', { so_dt: '+1 (202) 555-0118' }),
      target
    ];
    assertMatches(c, rows, query, [target]);
    const compiled = c.createSearchQuery(query);
    const score = c.workerSearchScore(target, compiled);
    assert.equal(typeof score, 'number');
    assert.ok(score > 0, 'matching records receive a positive score');
    for (const other of rows.slice(0, -1)) {
      const rejectedScore = c.workerSearchScore(other, compiled);
      assert.equal(typeof rejectedScore, 'number');
      assert.ok(rejectedScore <= 0, `nonmatching record ${other.id} must not score positively`);
    }
  });
}

test('13kv8 finds an auxiliary allocation and the first allocation before annotations', () => {
  const { context: c } = sandbox();
  const auxiliary = person('TREE_AUXILIARY', { phan_cay: '01-13-KV8' });
  const first = person('TREE_FIRST', { phan_cay: '13-07-KV8 (07: B,D)' });
  const wrongZone = person('TREE_OTHER_ZONE', { phan_cay: '01-13-KV7' });
  assertMatches(c, [wrongZone, first, auxiliary], '13kv8', [first, auxiliary]);
});

test('both atoms in a multi-part allocation are searchable, as is its full code', () => {
  const { context: c } = sandbox();
  const target = person('TREE_TWO_PARTS', { phan_cay: '01-13-KV8' });
  const unrelated = person('TREE_UNRELATED', { phan_cay: '11-03-KV8' });
  for (const query of ['1kv8', '13kv8', '01-13-KV8']) {
    assertMatches(c, [unrelated, target], query, [target]);
  }
});

test('the middle auxiliary allocation is searchable', () => {
  const { context: c } = sandbox();
  const target = person('TREE_MIDDLE', { phan_cay: '30-31-27-KV6' });
  const unrelated = person('TREE_NOT_MIDDLE', { phan_cay: '30-27-KV6' });
  assertMatches(c, [unrelated, target], '31kv6', [target]);
});

for (const [allocation, queries] of [
  ['13, 28-KV5', ['13kv5', '28kv5']],
  ['11.29-KV8', ['11kv8', '29kv8']],
  ['KV1-09', ['9kv1', '09-KV1']]
]) {
  test(`legacy allocation format remains searchable: ${allocation}`, () => {
    const { context: c } = sandbox();
    const target = person('TREE_LEGACY', { phan_cay: allocation });
    const unrelated = person('TREE_LEGACY_OTHER', { phan_cay: '99-KV9' });
    for (const query of queries) assertMatches(c, [unrelated, target], query, [target]);
  });
}

test('a separate canonical khu_vuc supplies the zone for every allocation atom', () => {
  const { context: c } = sandbox();
  const target = person('TREE_FALLBACK', { phan_cay: '28-29-36', khu_vuc: 'KV6' });
  const otherZone = person('TREE_FALLBACK_OTHER', { phan_cay: '28-29-36', khu_vuc: 'KV7' });
  for (const query of ['28kv6', '29kv6', '36kv6']) {
    assertMatches(c, [otherZone, target], query, [target]);
  }
});

test('annotation digits do not become allocations, but real annotated allocations still match', () => {
  const { context: c } = sandbox();
  const annotationOnly = person('TREE_ANNOTATION_ONLY', { phan_cay: '14-KV8 (07: A)' });
  const allocated = person('TREE_ANNOTATION_ALLOCATED', { phan_cay: '13-07-KV8 (07: B,D)' });
  assertMatches(c, [annotationOnly, allocated], '7kv8', [allocated]);
  assertMatches(c, [annotationOnly, allocated], '14kv8', [annotationOnly]);
});

for (const query of ['B10', 'b10', 'b 10', 'b010']) {
  test(`room search normalizes case, spacing and leading zeros: ${query}`, () => {
    const { context: c } = sandbox();
    assert.equal(c.roomSearchCode(query), c.roomSearchCode('B10'), 'equivalent rooms share one search code');
    const target = person('ROOM_B10', { phong_o: 'B10' });
    const phoneOnly = person('ROOM_B1_PHONE_10', { phong_o: 'B1', so_dt: '+1 (202) 555-0110' });
    const ranked = c.rankSearchRecords([phoneOnly, target], query);
    assert.equal(ranked[0]?.id, target.id, 'exact room beats an incidental phone digit match');
  });
}

test('B1 exact room precedes B10 prefix even with the prefix record first', () => {
  const { context: c } = sandbox();
  const prefix = person('ROOM_PREFIX', { phong_o: 'B10' });
  const exact = person('ROOM_EXACT', { phong_o: 'B1' });
  assert.deepEqual(ids(c.rankSearchRecords([prefix, exact], 'B1')), [exact.id, prefix.id]);
});

test('a stored lower-case spaced leading-zero room matches its canonical query', () => {
  const { context: c } = sandbox();
  const target = person('ROOM_STORED_VARIANT', { phong_o: 'b 010' });
  assertMatches(c, [target], 'B10', [target]);
});

for (const query of ['ĐẶNG HỒNG GIẢ LẬP', 'dang hong gia lap', 'hồng', 'hon', 'hong dang', 'dhgl', 'HNOG']) {
  test(`names support accents, case, partial words, reordering, initials and typos: ${query}`, () => {
    const { context: c } = sandbox();
    const target = person('NAME_SYNTHETIC', { ten_that: 'Đặng Hồng Giả Lập' });
    const unrelated = person('NAME_OTHER', { ten_that: 'Mẫu Thử Xanh' });
    assertMatches(c, [unrelated, target], query, [target]);
  });
}

test('incomplete allocation codes find auxiliary sections without phone digit matches', () => {
  const { context: c } = sandbox();
  const target = person('TREE_PARTIAL', { phan_cay: '01-13-KV8' });
  const other = person('TREE_PARTIAL_OTHER', { so_dt: '+1 (202) 555-0113' });
  for (const query of ['13kv', '13-kv', '13 kv']) assertMatches(c, [other, target], query, [target]);
});

test('combined queries can match a partial name and a structured room or allocation', () => {
  const { context: c } = sandbox();
  const target = person('COMBINED', { ten_that: 'Đặng Hồng Giả Lập', phong_o: 'B10', phan_cay: '01-13-KV8' });
  const other = person('COMBINED_OTHER', { ten_that: 'Đặng Hồng Giả Lập', phong_o: 'B1', phan_cay: '13-KV7' });
  for (const query of ['hong B10', '13kv8 hong']) assertMatches(c, [other, target], query, [target]);
});

test('name search also covers a fictitious document name', () => {
  const { context: c } = sandbox();
  const target = person('DOCUMENT_NAME', { ten_ho_so: 'Hồ Sơ Mô Phỏng' });
  assertMatches(c, [target], 'mo phong', [target]);
});

test('near-word matching accepts transposition without accepting unrelated words', () => {
  const { context: c } = sandbox();
  assert.ok(c.isNearSearchWord('hnog', 'hong'));
  assert.ok(!c.isNearSearchWord('zzqxv', 'hong'));
});

test('nonsense does not fall back to unrelated records', () => {
  const { context: c } = sandbox();
  assertMatches(c, [person('NONSENSE_A', { phan_cay: '01-KV8', phong_o: 'B10' }),
    person('NONSENSE_B', { ten_that: 'Đặng Hồng Giả Lập' })], 'zzqxv nonsensezz', []);
});

for (const query of ['2025550118', '(202) 555-0118', '5550118', '555-0118']) {
  test(`numeric phone search tolerates punctuation: ${query}`, () => {
    const { context: c } = sandbox();
    const target = person('PHONE_SYNTHETIC', { so_dt: '+1 (202) 555-0118' });
    const unrelated = person('PHONE_OTHER', { so_dt: '+1 (202) 555-0199' });
    assertMatches(c, [unrelated, target], query, [target]);
  });
}

test('blood search preserves the positive sign and excludes A-', () => {
  const { context: c } = sandbox();
  const positive = person('BLOOD_POSITIVE', { nhom_mau: 'A+' });
  const negative = person('BLOOD_NEGATIVE', { nhom_mau: 'A-' });
  assertMatches(c, [negative, positive], 'A+', [positive]);
});

for (const query of ['', '   ', 'Giả Lập']) {
  test(`deleted records are excluded, ties stay stable, and inputs are not mutated: ${JSON.stringify(query)}`, () => {
    const { context: c } = sandbox();
    const first = Object.freeze(person('TIE_Z'));
    const deleted = Object.freeze(person('TIE_DELETED', { deleted: true }));
    const second = Object.freeze(person('TIE_A'));
    const rows = Object.freeze([first, deleted, second]);
    const before = structuredClone(rows);
    assert.deepEqual(ids(c.rankSearchRecords(rows, query)), [first.id, second.id]);
    assert.deepEqual(rows, before);
    assert.deepEqual(ids(c.rankSearchRecords(rows, query)), [first.id, second.id], 'repeatable stable ranking');
  });
}

test('ranking a changed order leaves the original records and array untouched', () => {
  const { context: c } = sandbox();
  const prefix = Object.freeze(person('IMMUTABLE_PREFIX', { phong_o: 'B10' }));
  const exact = Object.freeze(person('IMMUTABLE_EXACT', { phong_o: 'B1' }));
  const rows = Object.freeze([prefix, exact]);
  const before = structuredClone(rows);
  assert.equal(c.rankSearchRecords(rows, 'B1')[0]?.id, exact.id);
  assert.deepEqual(rows, before);
});

test('room groups sort naturally without a query, with exact rooms first for a query', () => {
  const { context: c } = sandbox();
  const groups = Object.freeze(Object.fromEntries(['B10', 'B2', 'B1'].map(room => [room,
    Object.freeze([Object.freeze(person(`GROUP_${room}`, { phong_o: room }))])])));
  const before = structuredClone(groups);
  assert.deepEqual(Array.from(c.rankSearchRooms(groups, '')), ['B1', 'B2', 'B10']);
  assert.deepEqual(Array.from(c.rankSearchRooms(groups, '   ')), ['B1', 'B2', 'B10']);
  const b1 = Array.from(c.rankSearchRooms(groups, 'B1'));
  assert.equal(b1[0], 'B1');
  assert.ok(b1.indexOf('B10') > b1.indexOf('B1'));
  assert.equal(c.rankSearchRooms(groups, 'b010')[0], 'B10');
  assert.deepEqual(groups, before);
});

function filterFixtures() {
  return [
    person('FILTER_DELETED', { phan_cay: '01-KV8', nhom_mau: 'A+', deleted: true }),
    person('FILTER_OTHER_TEAM', { phan_cay: '01-KV8', nhom_mau: 'A+', to: 'Tổ TEST 2' }),
    person('FILTER_DEPENDENT', { phan_cay: '01-KV8', nhom_mau: 'A+', loai: 'Gia thuộc' }),
    person('FILTER_OTHER_BLOOD', { phan_cay: '01-KV8', nhom_mau: 'A-' }),
    person('FILTER_WANTED', { phan_cay: '01-KV8', nhom_mau: 'A+' }),
    person('FILTER_OTHER_ZONE', { phan_cay: '01-KV18', nhom_mau: 'A+' })
  ];
}

for (const [label, filters, expected] of [
  ['no category', {}, ['OTHER_TEAM', 'DEPENDENT', 'OTHER_BLOOD', 'WANTED']],
  ['team', { to: 'Tổ TEST 1' }, ['DEPENDENT', 'OTHER_BLOOD', 'WANTED']],
  ['worker category', { loai: 'Lao động' }, ['OTHER_TEAM', 'OTHER_BLOOD', 'WANTED']],
  ['blood', { blood: 'A+' }, ['OTHER_TEAM', 'DEPENDENT', 'WANTED']],
  ['combined', { to: 'Tổ TEST 1', loai: 'Lao động', blood: 'A+' }, ['WANTED']]
]) {
  test(`filtered and suggestions share search results and ${label} filters`, () => {
    const { context: c, suggestionElement, classes } = sandbox(['filtered', 'renderSugg']);
    c.DATA = filterFixtures();
    Object.assign(c.state, { q: '1kv8' }, filters);
    const rows = c.filtered();
    assert.deepEqual(sortedIds(rows), expected.map(id => `TEST_SEARCH_FILTER_${id}`).sort());
    c.renderSugg();
    const suggestionIds = Array.from(suggestionElement.innerHTML.matchAll(/data-id="([^"]+)"/g), match => match[1]);
    assert.deepEqual(suggestionIds, ids(rows).slice(0, 8), 'suggestion IDs and ordering agree with filtered()');
    assert.ok(classes.has('show'));
  });
}

test('filtered still applies category filters and deletion with an empty query', () => {
  const { context: c } = sandbox(['filtered']);
  c.DATA = filterFixtures();
  Object.assign(c.state, { to: 'Tổ TEST 1', loai: 'Lao động', blood: 'A+' });
  assert.deepEqual(sortedIds(c.filtered()), ['TEST_SEARCH_FILTER_OTHER_ZONE', 'TEST_SEARCH_FILTER_WANTED']);
});

test('suggestions keep exact-room ranking and show at most eight non-deleted matches', () => {
  const { context: c, suggestionElement } = sandbox(['filtered', 'renderSugg']);
  c.DATA = [person('SUGGEST_DELETED', { phong_o: 'B1', deleted: true }),
    ...Array.from({ length: 10 }, (_, index) => person(`SUGGEST_PREFIX_${index}`, { phong_o: 'B10' })),
    person('SUGGEST_EXACT', { phong_o: 'B1' })];
  c.state.q = 'B1';
  const rows = c.filtered();
  assert.equal(rows[0]?.id, 'TEST_SEARCH_SUGGEST_EXACT');
  c.renderSugg();
  const suggestionIds = Array.from(suggestionElement.innerHTML.matchAll(/data-id="([^"]+)"/g), match => match[1]);
  assert.deepEqual(suggestionIds, ids(rows).slice(0, 8));
  assert.equal(suggestionIds.length, 8);
});

test('worker picker opens and orders matches without changing worker data', () => {
  const { context: c } = sandbox(['openAddDisciplineWorker']);
  c.DATA = [person('PICK_PREFIX', { phong_o: 'B100' }),
    person('PICK_EXACT', { phong_o: 'B10', phan_cay: '01-13-KV8' })];
  const before = JSON.stringify(c.DATA);
  const rows = c.DATA.map(p => ({ dataset: { id: p.id }, style: {} }));
  let onInput;
  const input = { addEventListener: (event, handler) => { assert.equal(event, 'input'); onInput = handler; } };
  const sheet = {
    innerHTML: '',
    querySelector: selector => selector === '#inpSearchPickWorker' ? input : null,
    querySelectorAll: () => rows
  };
  c.document = { getElementById: id => id === 'sheet' ? sheet : {} };
  c.openAddDisciplineWorker();
  assert.match(sheet.innerHTML, /id="pickWorkerList"/);
  onInput({ target: { value: 'B10' } });
  assert.equal(rows[1].style.order, '0');
  assert.equal(rows[0].style.order, '1');
  onInput({ target: { value: '13kv8' } });
  assert.equal(rows[0].style.display, 'none');
  assert.equal(rows[1].style.display, '');
  onInput({ target: { value: 'zzqxv nonsensezz' } });
  assert.ok(rows.every(row => row.style.display === 'none'));
  assert.equal(JSON.stringify(c.DATA), before);
});

test('suggestions clear stale HTML when the query has no matches', () => {
  const { context: c, suggestionElement, classes } = sandbox(['filtered', 'renderSugg']);
  c.DATA = [person('SUGGEST_CLEAR', { phong_o: 'B1' })];
  c.state.q = 'B1';
  c.renderSugg();
  assert.ok(suggestionElement.innerHTML);
  c.state.q = 'zzqxv nonsensezz';
  c.renderSugg();
  assert.equal(suggestionElement.innerHTML, '');
  assert.ok(!classes.has('show'));
});
