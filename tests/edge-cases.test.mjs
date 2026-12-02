// Run (repo root): node --experimental-test-module-mocks --test "tests/*.test.mjs"
// Edge cases the other tests skip. break.js is pure; triage.js gets an in-memory KVS and store.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// ---------- in-memory KVS and store (triage.js only needs these) ----------
const clone = (v) => JSON.parse(JSON.stringify(v));
const kvsData = new Map();
const kvs = {
  get: async (k) => (kvsData.has(k) ? clone(kvsData.get(k)) : undefined),
  set: async (k, v) => { kvsData.set(k, clone(v)); },
  delete: async (k) => { kvsData.delete(k); },
};
const db = new Map(); // breakId -> stored record
const saves = [];
const { deriveBreak, toStored, DEFAULT_SETTINGS } = await import('../src/lib/break.js');
const live = () => [...db.values()].map((r, i) => ({ ...deriveBreak(r), issueKey: `BR-${i + 1}`, issueId: String(i + 1) }));
const store = {
  listBreaks: async () => live(),
  getBreak: async (key) => live().find((b) => b.issueKey === key) || null,
  saveBreak: async (b) => { saves.push(b.breakId); db.set(b.breakId, clone(toStored(b))); },
  saveMany: async (list) => {
    for (const b of list) { saves.push(b.breakId); db.set(b.breakId, clone(toStored(b))); }
    return { saved: list.map((b) => b.breakId), failed: [] };
  },
  writeNative: async () => {},
  postComment: async () => {},
  who: (id) => id,
  transitionToDone: async () => false,
  projectSettings: async () => DEFAULT_SETTINGS,
  cleanProjectKey: (v) => (/^[A-Z][A-Z0-9_]{0,49}$/.test(String(v ?? '')) ? String(v) : null),
};
mock.module('@forge/kvs', { exports: { kvs } });
mock.module('../src/lib/store.js', { exports: store });

const { bucketOf, isoDaysAgo, parseEntries, buildPlan, closeDecision, AGE_LIMIT, AMOUNT_LIMIT } = await import('../src/lib/break.js');
const { previewPlan, applyPlan, requestClose } = await import('../src/lib/triage.js');

const today = new Date('2026-12-21T15:30:00Z');
const rec = (age, amount = 100, extra = {}) => ({
  breakId: 'BRK-0001', reconName: 'Wire Suspense', detectedDate: isoDaysAgo(age, today), amount,
  direction: 'ledger-over', cause: 'untriaged', ownerTeam: 'unassigned', status: 'Open', ...extra,
});
const at = (age, amount, extra) => deriveBreak(rec(age, amount, extra), today);
const reset = (records) => {
  db.clear(); kvsData.clear(); saves.length = 0;
  for (const r of records) db.set(r.breakId, clone(r));
};

// ---------- age buckets ----------
test('age bucket boundaries 2/3, 7/8, 30/31, 60/61 via deriveBreak and bucketOf', () => {
  for (const [age, bucket] of [[2, '0-2'], [3, '3-7'], [7, '3-7'], [8, '8-30'], [30, '8-30'], [31, '31-60'], [60, '31-60'], [61, '60+']]) {
    assert.equal(at(age).ageDays, age);
    assert.equal(at(age).ageBucket, bucket, `deriveBreak bucket for ${age}`);
    assert.equal(bucketOf(age), bucket, `bucketOf ${age}`);
  }
});

test('bucket boundary holds late in the UTC day and with a time on detectedDate', () => {
  const late = new Date('2026-12-21T23:59:59Z');
  assert.equal(deriveBreak(rec(0, 1, { detectedDate: '2026-12-19T23:59:59Z' }), late).ageBucket, '0-2'); // 2 days
  assert.equal(deriveBreak(rec(0, 1, { detectedDate: '2026-12-18T00:00:01Z' }), late).ageBucket, '3-7'); // 3 days
});

// ---------- escalation thresholds ----------
test('exactly 30 days is not escalated; 31 is', () => {
  assert.equal(AGE_LIMIT, 30);
  assert.equal(at(30, 1).escalated, false);
  assert.equal(at(31, 1).escalated, true);
});

test('exactly 50,000 is not escalated in every input form; a cent over is', () => {
  assert.equal(AMOUNT_LIMIT, 50000);
  for (const amount of [50000, '50000', '50,000', '50,000.00', ' 50000 ']) {
    assert.equal(at(0, amount).escalated, false, `amount ${JSON.stringify(amount)}`);
  }
  assert.equal(at(0, '50,000.01').escalated, true);
  assert.equal(at(30, 50000).escalated, false, 'both exactly at the limit');
});

test('missing or blank amount fails safe (escalated)', () => {
  for (const amount of [undefined, null, '', '  ', 'n/a']) {
    assert.equal(deriveBreak(rec(0, 0, { amount }), today).escalated, true, `amount ${JSON.stringify(amount)}`);
  }
});

test('negative amount over the limit is escalated', () => {
  assert.equal(at(0, -60000).escalated, true);
});

// ---------- malformed triage plan text ----------
test('malformed plan text: nothing valid, nothing thrown', () => {
  for (const text of [null, undefined, 42, {}, '   ', ';;;\n\n', 'BRK-0001', 'BRK-0001:', ':timing', 'BRK-:timing',
    'BRK-00001:timing', 'XYZ-0001:timing', 'BRK-0001:12345', 'BRK-0001 bogus']) {
    const r = parseEntries(text);
    assert.equal(r.ok.length, 0, `accepted ${JSON.stringify(text)}`);
  }
});

test('malformed entries are rejected by name while valid ones still pass', () => {
  const r = parseEntries('BRK-0001:timing; BRK-0002:; BRK-0003:bogus; hello; BRK-0004=dupe');
  assert.deepEqual(r.ok, [{ breakId: 'BRK-0001', cause: 'timing' }, { breakId: 'BRK-0004', cause: 'duplicate' }]);
  assert.deepEqual(r.rejected.map((x) => x.reason), ['format must be BRK-0001:cause', 'unknown cause "bogus"', 'format must be BRK-0001:cause']);
});

test('exactly 50 entries is allowed, 51 is refused as a whole', () => {
  const list = (n) => Array.from({ length: n }, (_, i) => `BRK-${i + 1}:timing`).join(';');
  assert.equal(parseEntries(list(50)).ok.length, 50);
  const over = parseEntries(list(51));
  assert.equal(over.ok.length, 0);
  assert.equal(over.rejected[0].entry, '*');
});

test('previewPlan with only malformed text saves no plan', async () => {
  reset([rec(3)]);
  const res = await previewPlan('BR', 'close everything; BRK-0001:', 'u-maker');
  assert.equal(res.error, 'No valid entries.');
  assert.equal(await kvs.get('plan-latest:BR'), undefined);
});

test('applyPlan refuses malformed plan ids without reading KVS', async () => {
  for (const id of [null, '', 'plan:latest', 'PLN-', 'PLN-AB CD', '../x']) {
    assert.match((await applyPlan(id, 'u-maker')).error, /Unknown planId/);
  }
});

// ---------- duplicate break ids in one plan ----------
test('duplicate ids, including different spellings of the same id, keep only the first', () => {
  const r = parseEntries('BRK-0001:timing; brk-1:duplicate; BRK1=fx; BRK-0001:timing');
  assert.deepEqual(r.ok, [{ breakId: 'BRK-0001', cause: 'timing' }]);
  assert.deepEqual(r.rejected.map((x) => [x.entry, x.reason]), Array(3).fill(['BRK-0001', 'same breakId twice in one call']));
});

test('a duplicate after a rejected first entry is still accepted (first valid wins)', () => {
  const r = parseEntries('BRK-0001:bogus; BRK-0001:timing');
  assert.deepEqual(r.ok, [{ breakId: 'BRK-0001', cause: 'timing' }]);
});

test('previewPlan + applyPlan with a duplicate id triage the break once, one log line', async () => {
  reset([rec(3, 100, { log: [] })]);
  const prev = await previewPlan('BR', 'BRK-0001:timing; BRK-0001:duplicate', 'u-maker');
  assert.equal(prev.plan.length, 1);
  assert.equal(prev.rejected[0].reason, 'same breakId twice in one call');
  const res = await applyPlan(prev.planId, 'u-maker', 'BR');
  assert.equal(res.applied, 1);
  assert.deepEqual(saves, ['BRK-0001']);
  assert.equal(db.get('BRK-0001').cause, 'timing');
  assert.equal(db.get('BRK-0001').log.length, 1);
});

test('buildPlan given duplicate entries directly makes one row per break', () => {
  const { plan } = buildPlan([{ breakId: 'BRK-0001', cause: 'timing' }, { breakId: 'BRK-0001', cause: 'duplicate' }], [{ ...at(3), issueKey: 'BR-1' }]);
  assert.equal(plan.length, 1);
});

test('applyPlan refuses when the project is missing or different (no skipped check)', async () => {
  reset([rec(3)]);
  const prev = await previewPlan('BR', 'BRK-0001:timing', 'u-maker');
  for (const key of [null, undefined, '', 'OTHER']) {
    assert.match((await applyPlan(prev.planId, 'u-maker', key)).error, /not for this project/);
  }
  assert.deepEqual(saves, []);
  assert.match(prev.planId, /^PLN-[0-9A-F]{12}$/, 'plan ids are random, not a timestamp');
});

test('requestClose refuses with no user id and writes nothing', async () => {
  reset([rec(3, 100, { cause: 'timing', status: 'Triaged' })]);
  assert.match((await requestClose('BR', 'BRK-0001', null, 'done')).error, /Could not identify/);
  assert.deepEqual(saves, []);
});

// ---------- closing an already closed break ----------

test('closeDecision: Closed wins over every other field', () => {
  for (const extra of [{ cause: 'untriaged' }, { cause: 'timing', escalated: true }, { cause: undefined }]) {
    assert.deepEqual(closeDecision({ status: 'Closed', ...extra }), { result: 'already-closed' });
  }
});

test('requestClose on a closed break writes nothing and keeps the original closer', async () => {
  reset([rec(45, 90000, { cause: 'timing', status: 'Closed', closedBy: 'u-first', log: [{ at: 'x', by: 'u-first', text: 'Closed.' }] })]);
  const before = clone(db.get('BRK-0001'));
  for (let i = 0; i < 2; i++) {
    const res = await requestClose('BR', 'BRK-0001', 'u-second', 'again');
    assert.equal(res.result, 'already-closed');
    assert.equal(res.status, 'Closed');
  }
  assert.deepEqual(saves, []);
  assert.deepEqual(db.get('BRK-0001'), before);
});

test('a closed break cannot be re-triaged by a plan', async () => {
  reset([rec(3, 100, { status: 'Closed', cause: 'untriaged' })]);
  const res = await previewPlan('BR', 'BRK-0001:timing', 'u-maker');
  assert.equal(res.error, 'Nothing left to triage after checks.');
  assert.equal(res.rejected[0].reason, 'already Closed as untriaged');
});
