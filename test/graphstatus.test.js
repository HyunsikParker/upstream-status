// Teamwork Graph status: counts per vendor's latest update, rejections and the initial load kept apart.
// Run with --experimental-test-module-mocks (pushToGraph imports the Forge Graph and storage clients).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

let reply;
mock.module('@forge/teamwork-graph', { namedExports: { graph: { async setObjects({ objects }) { return reply(objects); } } } });
mock.module('@forge/kvs', { namedExports: { kvs: { get: async () => undefined, set: async () => {} }, WhereConditions: { beginsWith: (value) => ({ value }) } } });

const { graphSummary } = await import('../src/core/graphstatus.js');
const { pushToGraph } = await import('../src/sync.js');

test('not connected, and connected before any update', () => {
  assert.equal(graphSummary([], null).connected, false);
  const g = graphSummary([{ id: 'c1', days: 14 }], null);
  assert.equal(g.connected, true);
  assert.equal(g.latestUpdateAt, null);
  assert.deepEqual(g.latest, { documents: 0, accepted: 0, rejected: 0 });
  assert.equal(g.initialLoad, null);
});

test('a repeated vendor update replaces the earlier one, and rejections are listed per vendor', () => {
  const lastSync = { vendors: {
    initial: { at: '2026-12-01T10:00:00.000Z', documents: 40, accepted: 40, rejected: [] },
    github: { at: '2026-12-03T09:00:00.000Z', documents: 25, accepted: 22, rejected: [{ id: 'gh-1', error: 'title too long' }], rejectedCount: 3 },
    zoom: { at: '2026-12-03T09:05:00.000Z', documents: 15, accepted: 15, rejected: [] },
  } };
  const g = graphSummary([{ id: 'c1' }], lastSync);
  assert.deepEqual(g.latest, { documents: 40, accepted: 37, rejected: 3 });
  assert.equal(g.latestUpdateAt, '2026-12-03T09:05:00.000Z');
  assert.deepEqual(g.rejections, [{ vendor: 'github', rejected: 3, errors: ['title too long'] }]);
  assert.deepEqual(g.initialLoad, { at: '2026-12-01T10:00:00.000Z', documents: 40, accepted: 40, rejected: 0 });
});

test('entries written before rejectedCount existed count their stored reasons', () => {
  const g = graphSummary([{ id: 'c1' }], { vendors: { slack: { at: '2026-11-20T00:00:00.000Z', documents: 4, accepted: 2, rejected: [{ error: 'a' }, { error: 'b' }] } } });
  assert.equal(g.latest.rejected, 2);
});

test('pushToGraph keeps the full rejection count while storing only five reasons', async () => {
  reply = (objects) => ({ success: true, results: { accepted: objects.slice(0, 2).map((o) => ({ key: o.id })), rejected: objects.slice(2).map((o) => ({ key: { entityId: o.id }, errors: [{ message: 'invalid' }] })) } });
  const now = new Date().toISOString();
  const incidents = Array.from({ length: 9 }, (_, i) => ({ id: `i${i}`, vendor: 'github', vendorName: 'GitHub', name: `Incident ${i}`, status: 'resolved', impact: 'minor', startedAt: now, updatedAt: now, url: `https://status.example/${i}`, updates: [], components: [] }));
  const r = await pushToGraph(incidents, { id: 'c1', days: 14 });
  assert.equal(r.documents, 9);
  assert.equal(r.accepted, 2);
  assert.equal(r.rejectedCount, 7);
  assert.equal(r.rejected.length, 5);
});
