// Puts vendor incidents into the Teamwork Graph for every connection the site admin made.
import { graph } from '@forge/teamwork-graph';
import { toDocument } from './core/graphdoc.js';
import { getConnections, setVendorSync } from './settings.js';

export const DEFAULT_DAYS = 14;
export const daysOf = (value) => (Number.isFinite(Number(value)) && Number(value) >= 1 && Number(value) <= 30 ? Math.round(Number(value)) : DEFAULT_DAYS);

// `known` is the connection list that came with a refresh event; without it the list is read from storage.
export async function pushToGraph(incidents, only, known) {
  const connections = only ? [only] : known || (await getConnections());
  if (connections.length === 0 || incidents.length === 0) return { connections: connections.length, documents: 0, accepted: 0, rejected: [], rejectedCount: 0 };
  let accepted = 0;
  let documents = 0;
  const rejected = [];
  for (const conn of connections) {
    const since = Date.now() - daysOf(conn.days) * 86400000;
    const docs = incidents.filter((i) => Date.parse(i.updatedAt) >= since).map(toDocument);
    documents += docs.length;
    for (let i = 0; i < docs.length; i += 100) {
      const res = await graph.setObjects({ objects: docs.slice(i, i + 100), connectionId: conn.id });
      accepted += res.results?.accepted?.length || 0;
      rejected.push(...(res.results?.rejected || []).map((r) => ({ id: r.key?.entityId, error: r.errors?.[0]?.message })));
      if (!res.success && res.error) rejected.push({ error: String(res.error).slice(0, 1500) });
    }
  }
  // `rejectedCount` keeps the full count; only the first five reasons are stored.
  return { connections: connections.length, documents, accepted, rejected: rejected.slice(0, 5), rejectedCount: rejected.length };
}

// The latest Teamwork Graph update per vendor (and the initial load), so the Vendor status page can say what the
// Graph accepted and rejected. Each entry replaces the vendor's previous one; nothing is added up over time.
export async function recordSync(vendorKey, result) {
  const entry = { at: new Date().toISOString(), accepted: result.accepted, documents: result.documents, rejected: result.rejected, rejectedCount: result.rejectedCount ?? result.rejected.length };
  await setVendorSync(vendorKey, entry);
  if (result.rejected.length) console.log('graph rejected', vendorKey, JSON.stringify(result.rejected));
  return entry;
}
