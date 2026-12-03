import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFictionalSample, buildSample, exampleIncident, pickIncidents, seedSample, EXAMPLE_VENDOR } from '../src/core/sample.js';
import { rankIncidents } from '../src/core/match.js';

const inc = (vendor, vendorName, id, startedAt, impact = 'major', components = []) => ({ vendor, vendorName, id, name: `Incident with ${components[0] || 'API'}`, startedAt, impact, components, maintenance: false });
const NOW = '2026-10-28T15:00:00.000Z';
const list = [
  inc('github', 'GitHub', 'a', '2026-10-28T14:12:53Z', 'critical', ['Copilot']),
  inc('github', 'GitHub', 'b', '2026-10-26T18:48:26Z', 'minor', ['Actions']),
  inc('zoom', 'Zoom', 'c', '2026-10-27T09:00:00Z', 'major', ['Meetings']),
  inc('npm', 'npm', 'd', '2026-10-01T09:00:00Z', 'major'),
  inc('cloudflare', 'Cloudflare', 'e', '2026-10-28T10:00:00Z', 'none'),
];

test('picks the latest incident per vendor from the last two weeks, skipping impact none', () => {
  assert.deepEqual(pickIncidents(list, NOW).map((i) => i.id), ['a', 'c']);
});

test('samples are dated a quarter of an hour into their incident, with one unrelated request', () => {
  const s = buildSample(pickIncidents(list, NOW));
  assert.equal(s[0].summary, 'GitHub Copilot not working for several of us');
  assert.equal(s[0].at, '2026-10-28T14:27:53Z');
  assert.equal(s.at(-1).incident, null);
  assert.equal(s.length, 3);
});

test('a component named after the vendor is not repeated in the summary', () => {
  const s = buildSample([inc('zoom', 'Zoom', 'z', '2026-10-28T14:31:00Z', 'minor', ['Zoom Quality Management'])]);
  assert.equal(s[0].summary, 'Zoom Quality Management not working for several of us');
});

test('seeding creates service requests when the project has them, with the time as a property', async () => {
  const calls = [];
  let n = 0;
  const request = async (m, p, b) => {
    calls.push([m, p, b]);
    if (p.includes('createmeta')) return { issueTypes: [{ id: '1', name: 'Task', untranslatedName: 'Task' }, { id: '9', name: '[System] Service request', untranslatedName: '[System] Service request' }] };
    if (m === 'POST') return { key: `ITS-${++n}` };
    return null;
  };
  const keys = await seedSample(request, 'ITS', buildSample(pickIncidents(list, NOW)));
  assert.deepEqual(keys, ['ITS-1', 'ITS-2', 'ITS-3']);
  assert.equal(calls.find(([m]) => m === 'POST')[2].fields.issuetype.id, '9');
  assert.deepEqual(calls.find(([m]) => m === 'POST')[2].properties, [{ key: 'upstream', value: { at: '2026-10-28T14:27:53Z' } }]);
  assert.equal(calls.some(([m]) => m === 'PUT'), false);
});

const practice = () => {
  const sample = buildFictionalSample(Date.parse(NOW));
  const incident = exampleIncident(sample.startedAt, 'https://example.test/browse/ITS-1');
  const rank = (item, beforeHours) => rankIncidents({ at: item.at, text: `${item.summary}\n${item.description}` }, [incident], [EXAMPLE_VENDOR], { beforeHours, afterHours: 2 });
  return { sample, incident, rank };
};

test('the practice incident ran for 45 minutes, 27 hours before the sample was loaded', () => {
  const { sample, incident } = practice();
  assert.equal(sample.startedAt, '2026-10-27T12:00:00Z');
  assert.equal(incident.resolvedAt, '2026-10-27T12:45:00Z');
  assert.equal(incident.fictional, true);
  assert.match(sample.source.summary, /^\[Fictional sample\] /);
  assert.match(sample.source.description, /not a vendor status report/);
  assert.ok(sample.source.description.includes(`${sample.startedAt} and recovered at ${incident.resolvedAt}`));
});

test('the three fictional requests are labelled, differ in time or vendor, and none is dated in the future', () => {
  const { sample } = practice();
  assert.equal(sample.items.length, 3);
  assert.ok(sample.items.every((item) => item.summary.startsWith('[Fictional sample] ')));
  assert.ok(sample.items.every((item) => item.description.includes('fictional Upstream sample')));
  assert.equal(new Set(sample.items.map((item) => item.summary)).size, 3);
  assert.deepEqual(sample.items.map((item) => item.at), ['2026-10-27T12:15:00Z', '2026-10-28T14:45:00Z', '2026-10-27T12:15:00Z']);
  assert.ok(sample.items.every((item) => Date.parse(item.at) < Date.parse(NOW)));
});

test('in the 24 hours window the fictional requests rank likely, not at all, and unlikely', () => {
  const { sample, rank } = practice();
  const [during, late, unrelated] = sample.items.map((item) => rank(item, 24));
  assert.deepEqual([during.length, late.length, unrelated.length], [1, 0, 1]);
  assert.equal(during[0].band, 'likely');
  assert.equal(during[0].open, true);
  assert.ok(during[0].why.includes('Open when the request came in (started 15 min before)'));
  assert.ok(during[0].why.includes('The request mentions Example File Service'));
  assert.equal(unrelated[0].band, 'unlikely');
  assert.equal(unrelated[0].open, true);
  assert.equal(unrelated[0].why.some((w) => /mentions|Shared words/.test(w)), false);
});

test('in the 3 days window the late request shows the practice incident as unlikely, with the vendor named', () => {
  const { sample, rank } = practice();
  const [during, late, unrelated] = sample.items.map((item) => rank(item, 72));
  assert.equal(late.length, 1);
  assert.equal(late[0].band, 'unlikely');
  assert.equal(late[0].open, false);
  assert.ok(late[0].why.includes('Resolved 26 h before the request'));
  assert.ok(late[0].why.includes('The request mentions Example File Service'));
  assert.deepEqual([during[0].band, unrelated[0].band], ['likely', 'unlikely']);
  assert.ok(during[0].score > unrelated[0].score && unrelated[0].score > late[0].score);
});

test('what the Vendor status page says about each fictional request matches its ranking', () => {
  const { sample } = practice();
  assert.match(sample.items[0].shows, /names the vendor .*15 minutes into/);
  assert.match(sample.items[1].shows, /26 hours after .*nothing in the 24 hours window, unlikely in the 3 days window/);
  assert.match(sample.items[2].shows, /names no vendor/);
});

test('seeding the fictional set creates the practice report and three requests in Jira and nothing else', async () => {
  const calls = [];
  let n = 0;
  const request = async (m, p, b) => {
    calls.push([m, p, b]);
    if (p.includes('createmeta')) return { issueTypes: [{ id: '1', name: 'Task', untranslatedName: 'Task' }] };
    if (m === 'POST') return { key: `ITS-${++n}` };
    return null;
  };
  const sample = buildFictionalSample(Date.parse(NOW));
  const keys = await seedSample(request, 'ITS', sample.items, 'upstream', sample);
  assert.deepEqual(keys, ['ITS-2', 'ITS-3', 'ITS-4']);
  assert.deepEqual(calls.map(([m, p]) => `${m} ${p}`), ['GET /rest/api/3/issue/createmeta/ITS/issuetypes', ...Array(4).fill('POST /rest/api/3/issue')]);
  const posts = calls.filter(([m]) => m === 'POST').map(([, , b]) => b);
  assert.deepEqual(posts[0].properties, []);
  const example = { startedAt: sample.startedAt, issueKey: 'ITS-1' };
  assert.deepEqual(posts.slice(1).map((b) => b.properties), sample.items.map((item) => [{ key: 'upstream', value: { at: item.at, example } }]));
  assert.ok(posts.every((b) => b.fields.summary.startsWith('[Fictional sample] ') && b.fields.labels.includes('upstream-sample')));
  assert.equal(JSON.stringify(posts).includes('shows'), false);
});
