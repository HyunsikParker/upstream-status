// Storage use of the vendor cache, against an in-memory stand-in for Forge storage that counts bytes the way the
// Forge price list does (an empty read counts as 1 KB). Run with --experimental-test-module-mocks.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = new Map();
let failSettingsRead = false;
const log = { reads: [], writes: [] };
const bytes = (v) => (v === undefined ? 1024 : Buffer.byteLength(JSON.stringify(v)));
const kvs = {
  async get(key) {
    if (failSettingsRead && key === 'settings') throw new Error('sample settings unavailable');
    const v = store.has(key) ? JSON.parse(store.get(key)) : undefined;
    log.reads.push([key, bytes(v)]);
    return v;
  },
  async set(key, value) {
    const s = JSON.stringify(value);
    store.set(key, s);
    log.writes.push([key, Buffer.byteLength(s)]);
  },
  query() {
    let prefix = '';
    let size = 10;
    let from = 0;
    const q = {
      where: (_, c) => { prefix = c.value; return q; },
      limit: (n) => { size = n; return q; },
      cursor: (c) => { from = Number(c); return q; },
      async getMany() {
        const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
        const results = keys.slice(from, from + size).map((key) => ({ key, value: JSON.parse(store.get(key)) }));
        log.reads.push([`query:${prefix}`, results.reduce((n, r) => n + bytes(r.value), 0)]);
        return { results, nextCursor: from + size < keys.length ? String(from + size) : undefined };
      },
    };
    return q;
  },
};
const pushed = [];
const graphCalls = [];
let failFetch = false;
let jiraRequest = () => { throw new Error('Unexpected Jira call in storage test'); };
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const pages = { summary: fixture('github_summary.json'), incidents: fixture('github_incidents.json') };
const fakeFetch = async (url) => {
  if (failFetch) throw new Error('GitHub status page did not answer within 30 seconds');
  if (url.endsWith('/summary.json')) return { ok: true, json: async () => structuredClone(pages.summary) };
  if (url.endsWith('/incidents.json')) return { ok: true, json: async () => structuredClone(pages.incidents) };
  return { ok: false, status: 404 };
};

mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) } }, defaultExport: kvs });
mock.module('@forge/events', { namedExports: { Queue: class { async push(events) { pushed.push(...events); return { jobId: 'job' }; } } } });
mock.module('@forge/teamwork-graph', {
  namedExports: { graph: { async setObjects({ objects, connectionId }) { graphCalls.push({ connectionId, n: objects.length }); return { success: true, results: { accepted: objects.map((o) => ({ key: o.id })), rejected: [] } }; } } },
});
mock.module('@forge/api', {
  defaultExport: { fetch: (url) => fakeFetch(url), asUser: () => ({ requestJira: (...args) => jiraRequest(...args) }) },
  namedExports: { route: String.raw, assumeTrustedRoute: (s) => s },
});
mock.module('@forge/resolver', {
  defaultExport: class {
    definitions = {};
    define(name, handler) { this.definitions[name] = handler; }
    getDefinitions() { return this.definitions; }
  },
});

const app = await import('../src/index.js');
const cache = await import('../src/cache.js');
const settings = await import('../src/settings.js');
const { VENDORS } = await import('../src/core/vendors.js');
const { normalizeIncident, vendorState } = await import('../src/core/statuspage.js');
const { slimVendor } = await import('../src/core/slim.js');
const github = VENDORS.find((v) => v.key === 'github');

const reset = () => { store.clear(); log.reads.length = 0; log.writes.length = 0; pushed.length = 0; graphCalls.length = 0; failFetch = false; failSettingsRead = false; };
const clearLog = () => { log.reads.length = 0; log.writes.length = 0; };
const expected = () => slimVendor({ state: vendorState(github, pages.summary), incidents: (pages.incidents.incidents || []).map((i) => normalizeIncident(github, i)) });
const refresh = (extra = {}) => app.refreshVendor({ body: { key: 'github', custom: null, reason: 'test', connections: [], ...extra } });

test('a refresh reads only the small record and stores the vendor deflated', async () => {
  reset();
  await refresh();
  assert.deepEqual(log.reads.map(([k]) => k), ['vendorMeta:github']);
  assert.deepEqual(log.writes.map(([k]) => k), ['vendor:github', 'vendorMeta:github']);
  const raw = JSON.parse(store.get('vendor:github'));
  assert.equal(typeof raw.z, 'string');
  assert.deepEqual(JSON.parse(cache.unpack(raw)), JSON.parse(JSON.stringify(expected())));
  const meta = JSON.parse(store.get('vendorMeta:github'));
  const { byKey, stale } = await cache.readVendors([github]);
  assert.deepEqual({ state: byKey.github.state, incidents: byKey.github.incidents }, JSON.parse(JSON.stringify(expected())));
  assert.equal(byKey.github.fetchedAt, meta.fetchedAt);
  assert.equal(byKey.github.error, undefined);
  assert.deepEqual(stale, []);
});

test('an unchanged vendor is not rewritten; a changed one is', async () => {
  reset();
  await refresh();
  clearLog();
  await refresh();
  assert.deepEqual(log.writes.map(([k]) => k), ['vendorMeta:github']);
  assert.deepEqual(log.reads.map(([k]) => k), ['vendorMeta:github']);
  const before = pages.summary.status.description;
  pages.summary.status.description = 'Partial outage';
  try {
    clearLog();
    await refresh();
    assert.deepEqual(log.writes.map(([k]) => k), ['vendor:github', 'vendorMeta:github']);
    const { byKey } = await cache.readVendors([github]);
    assert.equal(byKey.github.state.description, 'Partial outage');
  } finally {
    pages.summary.status.description = before;
  }
});

test('a failed read keeps the data, keeps the old read time and shows the error, as before', async () => {
  reset();
  await refresh();
  const first = (await cache.readVendors([github])).byKey.github;
  await new Promise((r) => setTimeout(r, 5));
  failFetch = true;
  clearLog();
  await refresh();
  assert.deepEqual(log.writes.map(([k]) => k), ['vendorMeta:github']);
  const e = (await cache.readVendors([github])).byKey.github;
  assert.deepEqual(e.incidents, first.incidents);
  assert.deepEqual(e.state, first.state);
  assert.equal(e.fetchedAt, first.fetchedAt);
  assert.match(e.error, /did not answer/);
  assert.ok(Date.parse(e.errorAt) > Date.parse(e.fetchedAt));
  failFetch = false;
  await refresh();
  const ok = (await cache.readVendors([github])).byKey.github;
  assert.equal(ok.error, undefined);
  assert.ok(Date.parse(ok.fetchedAt) > Date.parse(first.fetchedAt));
});

test('a vendor cached in the old single-value form is read as it is, then replaced', async () => {
  reset();
  const legacy = { fetchedAt: '2026-11-16T17:00:05.000Z', ...JSON.parse(JSON.stringify(expected())) };
  store.set('vendor:github', JSON.stringify(legacy));
  assert.deepEqual((await cache.readVendors([github])).byKey.github, legacy);
  failFetch = true;
  await refresh();
  const errored = (await cache.readVendors([github])).byKey.github;
  assert.deepEqual({ ...errored, error: undefined, errorAt: undefined }, { ...legacy, error: undefined, errorAt: undefined });
  assert.match(errored.error, /did not answer/);
  failFetch = false;
  await refresh();
  assert.equal(typeof JSON.parse(store.get('vendor:github')).z, 'string');
  const now = (await cache.readVendors([github])).byKey.github;
  assert.deepEqual(now.incidents, legacy.incidents);
  assert.equal(now.error, undefined);
});

test('pages reuse the copy they read while the stored hash is unchanged', async () => {
  reset();
  await refresh();
  clearLog();
  const a = await cache.readVendors([github]);
  const b = await cache.readVendors([github]);
  assert.deepEqual(a.byKey, b.byKey);
  assert.notEqual(a.byKey.github.incidents, b.byKey.github.incidents); // each read gets its own objects
  assert.ok(log.reads.filter(([k]) => k === 'vendor:github').length <= 1);
  const before = pages.summary.status.description;
  pages.summary.status.description = 'Major outage';
  try {
    await refresh();
    clearLog();
    const c = await cache.readVendors([github]);
    assert.equal(c.byKey.github.state.description, 'Major outage');
    assert.equal(log.reads.filter(([k]) => k === 'vendor:github').length, 1);
  } finally {
    pages.summary.status.description = before;
  }
});

test('refresh events carry the Teamwork Graph connections, read once', async () => {
  reset();
  store.set('connections', JSON.stringify([{ id: 'conn-1', days: 14 }]));
  await cache.requestRefresh(VENDORS.slice(0, 3), 'hourly');
  assert.equal(log.reads.filter(([k]) => k === 'connections').length, 1);
  assert.deepEqual(pushed.map((e) => e.body.connections), Array(3).fill([{ id: 'conn-1', days: 14 }]));
  clearLog();
  await app.refreshVendor(pushed.find((e) => e.body.key === 'github'));
  assert.equal(log.reads.filter(([k]) => k === 'connections').length, 0);
  assert.ok(store.has('lastSync:github')); // pushed to the connection from the event and recorded
  // an event queued before this change has no list and reads it, as before
  clearLog();
  await app.refreshVendor({ body: { key: 'github', custom: null, reason: 'old' } });
  assert.equal(log.reads.filter(([k]) => k === 'connections').length, 1);
});

test('graph totals: one small key per vendor, read together with the old single record; the initial load is kept apart', async () => {
  reset();
  store.set('lastSync', JSON.stringify({ vendors: { initial: { at: '2026-10-28T12:00:00.000Z', accepted: 100, documents: 100, rejected: [] }, github: { at: '2026-11-16T16:00:00.000Z', accepted: 30, documents: 30, rejected: [] } }, at: '2026-11-16T16:00:00.000Z', accepted: 130 }));
  const { recordSync } = await import('../src/sync.js');
  clearLog();
  await recordSync('github', { accepted: 36, documents: 36, rejected: [] });
  await recordSync('zoom', { accepted: 51, documents: 51, rejected: [] });
  assert.deepEqual(log.reads, []);
  const last = await settings.getLastSync();
  assert.equal(last.accepted, undefined, 'no grand total that adds the initial load to later updates');
  const { graphSummary } = await import('../src/core/graphstatus.js');
  const g = graphSummary([{ id: 'c1', days: 14 }], last);
  assert.deepEqual(g.latest, { documents: 36 + 51, accepted: 36 + 51, rejected: 0 });
  assert.equal(g.initialLoad.accepted, 100);
  assert.equal(g.vendorsUpdated, 2);
  assert.equal(last.at, last.vendors.zoom.at);
  assert.deepEqual(Object.keys(last.vendors).sort(), ['github', 'initial', 'zoom']);
  reset();
  assert.equal(await settings.getLastSync(), null);
});

const resolverContext = (key) => ({ payload: {}, context: { extension: { project: { key: 'TEST' }, issue: { key } } } });

function mockSampleProject(t) {
  const issues = new Map();
  const links = new Map();
  const original = jiraRequest;
  t.after(() => { jiraRequest = original; });
  jiraRequest = async (path, options) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    const ok = (data) => ({ ok: true, status: 200, text: async () => JSON.stringify(data) });
    if (path.endsWith('/issuetypes')) return ok({ issueTypes: [{ id: '1', name: 'Task', hierarchyLevel: 0 }] });
    if (path.endsWith('/serverInfo')) return ok({ baseUrl: 'https://example.test' });
    if (path.endsWith('/myself')) return ok({ timeZone: 'UTC' });
    if (path === '/rest/api/3/issue' && method === 'POST') {
      const key = `TEST-${issues.size + 1}`;
      const properties = Object.fromEntries(body.properties.map(({ key, value }) => [key, value]));
      issues.set(key, { properties, fields: { ...body.fields, created: new Date().toISOString() } });
      return ok({ key });
    }
    const key = /^\/rest\/api\/3\/issue\/(TEST-\d+)/.exec(path)?.[1];
    if (key && path.endsWith('/remotelink')) {
      if (method === 'POST') links.set(key, [body]);
      return ok(links.get(key) || []);
    }
    if (key && path.endsWith('/properties/upstream') && method === 'PUT') {
      issues.get(key).properties.upstream = body;
      return ok({});
    }
    if (key && method === 'GET') return ok(issues.get(key));
    throw new Error('Unexpected Jira endpoint in sample test');
  };
  return { issues, links };
}

test('first-load practice requests can rank and link without writing fake vendor data or sending it to Graph', async (t) => {
  reset();
  const { issues, links } = mockSampleProject(t);
  store.set('settings', JSON.stringify({ keys: ['github'] }));
  store.set('connections', JSON.stringify([{ id: 'mock-connection', days: 14 }]));

  const load = await app.handler.loadSample(resolverContext());
  assert.equal(load.ok, true);
  assert.equal(load.fictional, true);
  assert.deepEqual(load.keys, ['TEST-2', 'TEST-3', 'TEST-4']);
  assert.equal(load.shows.length, 3);
  assert.deepEqual(load.based, []);
  assert.deepEqual(log.writes, []);

  const [related, late, unrelated] = load.keys;
  const first = await app.handler.getPanel(resolverContext(related));
  const second = await app.handler.getPanel(resolverContext(unrelated));
  assert.match(issues.get('TEST-1').fields.summary, /^\[Fictional sample\]/);
  assert.equal(first.refreshing, false);
  assert.deepEqual(first.incidents.map((i) => i.band), ['likely']);
  assert.deepEqual(second.incidents.map((i) => i.band), ['unlikely']);
  // Same vendor, a day after the practice incident ended: outside the 24 hours window, unlikely in the 3 days window.
  assert.deepEqual((await app.handler.getPanel(resolverContext(late))).incidents, []);
  const wide = await app.handler.getPanel({ ...resolverContext(late), payload: { hours: 72 } });
  assert.deepEqual(wide.incidents.map((i) => [i.band, i.open]), [['unlikely', false]]);
  assert.ok(wide.incidents[0].why.includes('The request mentions Example File Service'));
  assert.ok([...issues.values()].every((issue) => issue.fields.summary.startsWith('[Fictional sample] ')));
  const { vendor, id, url } = first.incidents[0];
  assert.equal(url, 'https://example.test/browse/TEST-1');
  assert.equal((await app.handler.link({ ...resolverContext(related), payload: { vendor, id } })).ok, true);
  assert.equal(links.get(related)[0].relationship, 'Fictional vendor incident');
  assert.equal(links.get(related)[0].object.url, url);
  assert.equal((await app.vendorIncidentsAround({ issueKey: related })).fictionalSample, true);

  const old = structuredClone(issues.get(related).properties.upstream);
  const at = new Date(Date.parse(old.at) + 60000).toISOString();
  assert.equal((await app.handler.setTime({ ...resolverContext(related), payload: { at } })).ok, true);
  assert.deepEqual(issues.get(related).properties.upstream.example, old.example);
  assert.equal((await app.handler.getPanel(resolverContext(related))).incidents[0].startedAt, old.example.startedAt);
  assert.deepEqual(log.writes, []);
  assert.deepEqual(pushed, []);
  assert.deepEqual(graphCalls, []);

  await app.onConnectionChange({ connectionId: 'mock-connection', action: 'CREATED', configProperties: { days: 14 } });
  assert.deepEqual(graphCalls, []);
  assert.equal([...store.keys()].some((key) => key.startsWith('vendor:')), false);
  assert.equal((await app.vendorStatusNow()).vendors.some((v) => v.name === 'Example File Service'), false);
});

test('an empty warm cache or a failed cache read still loads practice requests', async (t) => {
  for (const cacheDown of [false, true]) {
    await t.test(cacheDown ? 'cache cannot be read' : 'fetched without eligible incidents', async (mode) => {
      reset();
      mockSampleProject(mode);
      store.set('settings', JSON.stringify({ keys: ['github'] }));
      await cache.storeVendor('github', { incidents: [] });
      failSettingsRead = cacheDown;
      const load = await app.handler.loadSample(resolverContext());
      assert.equal(load.ok, true);
      assert.equal(load.fictional, true);
      assert.equal(load.keys.length, 3);
    });
  }
});

test('the sample prefers an eligible cached incident and leaves the regular ranking path unchanged', async (t) => {
  reset();
  const { issues } = mockSampleProject(t);
  store.set('settings', JSON.stringify({ keys: ['github'] }));
  const startedAt = new Date(Date.now() - 30 * 60000).toISOString();
  const data = expected();
  const live = { ...data.incidents[0], startedAt, resolvedAt: null, maintenance: false, impact: 'major' };
  await cache.storeVendor('github', { ...data, incidents: [live] });
  const load = await app.handler.loadSample(resolverContext());
  assert.equal(load.ok, true);
  assert.equal(load.fictional, false);
  assert.deepEqual(load.keys, ['TEST-1', 'TEST-2']);
  assert.equal(Object.hasOwn(issues.get('TEST-1').properties.upstream, 'example'), false);
  const panel = await app.handler.getPanel(resolverContext(load.keys[0]));
  assert.equal(panel.request.example, null);
  assert.deepEqual(panel.incidents.map((i) => i.id), [live.id]);
});
