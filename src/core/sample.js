// Sample requests use recent vendor incidents when available, or a fictional incident scoped to the sample issues.
// Only summary, description and `at` of an item reach Jira; `shows` is for the Vendor status page.
import { addMinutes, isoSeconds, toMs } from './time.js';

export const SAMPLE_LABEL = 'upstream-sample';
export const EXAMPLE_VENDOR = { key: 'upstream-example', name: 'Example File Service', words: ['example'] };
const DAYS = 14;

export function pickIncidents(incidents, now = new Date().toISOString(), limit = 3) {
  const since = toMs(now) - DAYS * 86400000;
  const seen = new Set();
  return incidents
    .filter((i) => !i.maintenance && i.impact !== 'none' && toMs(i.startedAt) >= since && toMs(i.startedAt) < toMs(now))
    .sort((a, b) => toMs(b.startedAt) - toMs(a.startedAt))
    .filter((i) => (seen.has(i.vendor) ? false : seen.add(i.vendor)))
    .slice(0, limit);
}

export function buildSample(picked) {
  const items = picked.map((i) => {
    const what = i.components[0] || i.name.replace(/^(Incident with|Disruption with|Degraded performance for)\s+/i, '').replace(/^some\s+/i, '');
    // "Zoom Quality Management", not "Zoom Zoom Quality Management".
    const subject = what.toLowerCase().startsWith(i.vendorName.toLowerCase()) ? what : `${i.vendorName} ${what}`;
    return {
      summary: `${subject} not working for several of us`,
      description: `Several people in the team report problems with ${i.vendorName} (${what}) since this morning. Sample request created by Upstream from a real incident on the vendor's status page.`,
      at: isoSeconds(toMs(i.startedAt) + 15 * 60000),
      incident: `${i.vendorName}: ${i.name}`,
    };
  });
  if (items.length) {
    items.push({
      summary: 'New starter needs a laptop and accounts by Monday',
      description: 'Sample request created by Upstream with no vendor involved, to show how an unrelated request looks.',
      at: items[0].at,
      incident: null,
    });
  }
  return items;
}

export function exampleIncident(startedAt, url) {
  const resolvedAt = addMinutes(startedAt, 45);
  return {
    vendor: EXAMPLE_VENDOR.key,
    vendorName: EXAMPLE_VENDOR.name,
    pageId: EXAMPLE_VENDOR.key,
    id: 'file-sync-outage',
    name: 'File sync outage',
    status: 'resolved',
    impact: 'major',
    maintenance: false,
    startedAt,
    resolvedAt,
    components: ['File sync'],
    updates: [{ at: resolvedAt, status: 'resolved', body: 'Fictional update: file sync recovered 45 minutes after it stopped.' }],
    url,
    fictional: true,
  };
}

// The practice set contrasts three requests against one practice incident that ran from 27 hours ago for 45 minutes:
// one filed while it was open that names the vendor, one that names the vendor but came in 26 hours after it ended
// (outside the 24 hours window, unlikely in the 3 days window), and one with no vendor involved.
const PRACTICE_STARTED_MIN_AGO = 27 * 60;
const LATE_HOURS = 26;
const FICTIONAL_NOTE = 'This request is part of a fictional Upstream sample.';

export function buildFictionalSample(now = Date.now()) {
  const startedAt = isoSeconds(now - PRACTICE_STARTED_MIN_AGO * 60000);
  const during = addMinutes(startedAt, 15);
  const { resolvedAt } = exampleIncident(startedAt);
  return {
    startedAt,
    source: {
      summary: '[Fictional sample] Example File Service incident report',
      description: `This is practice data, not a vendor status report. File sync stopped at ${startedAt} and recovered at ${resolvedAt}.`,
    },
    items: [
      {
        summary: '[Fictional sample] Example File Service sync failures',
        description: `Several people cannot sync their files. ${FICTIONAL_NOTE}`,
        at: during,
        shows: 'names the vendor and came in 15 minutes into the practice incident',
      },
      {
        summary: '[Fictional sample] Example File Service upload refused for one person',
        description: `One person gets an upload refused a day after the practice incident ended. ${FICTIONAL_NOTE}`,
        at: addMinutes(resolvedAt, LATE_HOURS * 60),
        shows: `names the vendor but came in ${LATE_HOURS} hours after the practice incident ended: nothing in the 24 hours window, unlikely in the 3 days window`,
      },
      {
        summary: '[Fictional sample] New starter needs a laptop',
        description: `A new starter needs a laptop and accounts. ${FICTIONAL_NOTE}`,
        at: during,
        shows: 'came in during the practice incident and names no vendor',
      },
    ],
  };
}

const doc = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });

// `request(method, path, body)` resolves to parsed JSON or null.
export async function seedSample(request, projectKey, items, property = 'upstream', fictional = null) {
  const meta = await request('GET', `/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const types = (meta?.issueTypes || meta?.values || []).filter((t) => !t.subtask);
  const pick = (re) => types.find((t) => re.test(t.untranslatedName || t.name));
  const type = pick(/service request/i) || pick(/^task$/i) || types.find((t) => t.hierarchyLevel === 0) || types[0];
  if (!type) throw new Error(`No work type in ${projectKey} can be created.`);
  const create = async (item, value) => {
    const fields = { project: { key: projectKey }, issuetype: { id: type.id }, summary: item.summary, description: doc(item.description), labels: [SAMPLE_LABEL] };
    const properties = value ? [{ key: property, value }] : [];
    const { key } = await request('POST', '/rest/api/3/issue', { fields, properties });
    return key;
  };
  const example = fictional ? { startedAt: fictional.startedAt, issueKey: await create(fictional.source) } : null;
  const keys = [];
  for (const it of items) {
    keys.push(await create(it, example ? { at: it.at, example } : { at: it.at }));
  }
  return keys;
}
