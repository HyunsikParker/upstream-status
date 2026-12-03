// What the Vendor status page can truthfully say about the Teamwork Graph: whether a connection exists, what the
// Graph accepted or rejected in each vendor's latest update, and the initial load as a separate fact. Accepted counts
// are not the number of documents Rovo Search can find: indexing happens later, and earlier updates stay in the Graph.

const rejectedOf = (e) => (Number.isFinite(e?.rejectedCount) ? e.rejectedCount : (e?.rejected || []).length);

export function graphSummary(connections, lastSync) {
  const entries = Object.entries(lastSync?.vendors || {});
  const initialEntry = entries.find(([k]) => k === 'initial')?.[1] || null;
  const updates = entries.filter(([k]) => k !== 'initial').map(([vendor, e]) => ({
    vendor, at: e.at || null, documents: e.documents || 0, accepted: e.accepted || 0, rejected: rejectedOf(e),
    errors: (e.rejected || []).map((r) => r.error).filter(Boolean).slice(0, 2),
  }));
  const sum = (field) => updates.reduce((n, u) => n + u[field], 0);
  return {
    connected: connections.length > 0,
    connections: connections.length,
    latestUpdateAt: updates.map((u) => u.at).filter(Boolean).sort().pop() || null,
    vendorsUpdated: updates.length,
    latest: { documents: sum('documents'), accepted: sum('accepted'), rejected: sum('rejected') },
    rejections: updates.filter((u) => u.rejected > 0).map(({ vendor, rejected, errors }) => ({ vendor, rejected, errors })),
    initialLoad: initialEntry ? { at: initialEntry.at || null, documents: initialEntry.documents || 0, accepted: initialEntry.accepted || 0, rejected: rejectedOf(initialEntry) } : null,
  };
}
