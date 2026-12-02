// src/lib/store.js
// All Jira reads and writes for Break Room. One break = one Jira issue labelled "breakroom";
// the break record is JSON in the issue property "breakroom" (the single source of truth).
// Docs: Jira REST v3 issue search (/search/jql), issue properties, bulk create, get project.
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import {
  deriveBreak, toStored, summaryOf, isoDaysAgo, withLog, DEFAULT_SETTINGS, amountText, plain, controlOf, withControl, CONTROL_FIELDS, dueDateFor, clip,
} from './break.js';
import demoRows from '../data/demo-breaks.json';

export const PROP = 'breakroom';
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,49}$/;

/** Returns a clean project key or null (keys go into JQL, so never trust raw input). */
export const cleanProjectKey = (v) => {
  const k = String(v ?? '').trim().toUpperCase();
  return PROJECT_KEY.test(k) ? k : null;
};

// Reads and writes run as the app (asApp). Who may act is checked first with userCan (asUser),
// so a person can never do more through Break Room than Jira lets them do themselves.
async function jira(path, options) {
  const res = await api.asApp().requestJira(path, options);
  const body = await res.text(); // property PUT answers 200/201 with an empty body, so never call res.json() blindly
  if (!res.ok) throw new Error(`Jira ${res.status}: ${body.slice(0, 300)}`);
  return body ? JSON.parse(body) : null;
}

/**
 * True when the person using the app has every Jira permission in `perms` (e.g. BROWSE_PROJECTS,
 * EDIT_ISSUES) on `where` ({ projectKey } or { issueKey }). Docs: Jira REST v3 "Get my permissions"
 * GET /rest/api/3/mypermissions (scope read:jira-work), called asUser (Forge requestJira page).
 * A missing project or issue answers 404 -> false. Errors from asUser (no consent yet) are thrown,
 * so a UI resolver can show Forge's "allow access" prompt.
 */
export async function userCan(where, perms) {
  const got = await userPerms(where, perms);
  return perms.every((p) => got.has(p));
}

/**
 * Fallback for Rovo actions only, used if the asUser check throws: asks Jira, as the app, whether the
 * asking person (context.principal.accountId) has every one of `perms` on the project. Docs: Jira REST v3
 * "Get bulk permissions" POST /rest/api/3/permissions/check (classic scope read:jira-work). Jira answers
 * this for another user only if the caller has the Administer Jira global permission, so it may be refused.
 * Returns true or false when Jira answered, null when it could not check (refused or failed): fail closed.
 */
export async function userCanAsApp(accountId, projectKey, perms) {
  if (!accountId || !cleanProjectKey(projectKey)) return null;
  try {
    const project = await jira(route`/rest/api/3/project/${projectKey}`);
    const pid = Number(project?.id);
    const res = await api.asApp().requestJira(route`/rest/api/3/permissions/check`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, projectPermissions: [{ permissions: perms, projects: [pid] }] }),
    });
    if (!res.ok) {
      console.log(`permission fallback: Jira answered ${res.status}`);
      return null;
    }
    const data = await res.json();
    return perms.every((p) => (data.projectPermissions || []).some((g) => g.permission === p && (g.projects || []).map(Number).includes(pid)));
  } catch (e) {
    console.log(`permission fallback failed: ${e.message}`);
    return null;
  }
}

/** The subset of `perms` the person has on `where` (same call as userCan), for screens that need several flags. */
export async function userPerms(where, perms) {
  const q = new URLSearchParams({ ...where, permissions: perms.join(',') });
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${q}`);
  if (!res.ok) return new Set();
  const data = await res.json();
  return new Set(perms.filter((p) => data.permissions?.[p]?.havePermission === true));
}

// Per-project settings (escalation limits, teams, playbook) in KVS (storage:app), key `settings:<project>`.
// Saved only after cleanSettings (break.js) and an admin check in the resolver. Defaults until saved.
const settingsKey = (projectKey) => `settings:${projectKey}`;
export async function projectSettings(projectKey) {
  const key = cleanProjectKey(projectKey);
  return (key && (await kvs.get(settingsKey(key)))) || DEFAULT_SETTINGS;
}
export const saveProjectSettings = (projectKey, settings) => kvs.set(settingsKey(cleanProjectKey(projectKey)), settings);

// Settings change log (security review H2): who changed what and when, newest first, last 50, key `settings-log:<project>`.
const settingsLogKey = (projectKey) => `settings-log:${cleanProjectKey(projectKey)}`;
export const settingsLog = async (projectKey) => (await kvs.get(settingsLogKey(projectKey))) || [];
export async function logSettingsChange(projectKey, entry) {
  await kvs.set(settingsLogKey(projectKey), [entry, ...(await settingsLog(projectKey))].slice(0, 50));
}

/** Project key of an issue key ("BR-12" -> "BR"). */
export const projectOfIssue =(issueKey) => String(issueKey ?? '').replace(/-\d+$/, '');

// Jira search is eventually consistent: a write can take seconds to show up. Every write records
// its issue ids here (per project), and every read passes the last 50 as reconcileIssues.
const recentKey = (projectKey) => `recent:${projectKey}`;
export async function markChanged(projectKey, ids) {
  const fresh = ids.filter(Boolean).map(String);
  if (!fresh.length || !projectKey) return;
  const old = (await kvs.get(recentKey(projectKey))) || [];
  await kvs.set(recentKey(projectKey), [...new Set([...fresh, ...old])].slice(0, 50));
}

/**
 * Reads every break (all statuses) in one project. Age, bucket and escalation are computed here
 * on every read. reconcileIds (issue ids) are added to the recently changed ones (max 50 total).
 */
export async function listBreaks(projectKey, reconcileIds = []) {
  const key = cleanProjectKey(projectKey);
  if (!key) throw new Error('No Break Room project yet. Open the Break Room tab in a Jira project first.');
  const jql = `project = "${key}" AND labels = breakroom ORDER BY created ASC`;
  const reconcile = [...new Set([...reconcileIds.map(String), ...((await kvs.get(recentKey(key))) || [])])].slice(0, 50);
  const out = [];
  const today = new Date();
  const settings = await projectSettings(key);
  let nextPageToken;
  do {
    const q = new URLSearchParams({ jql, fields: 'summary', properties: PROP, maxResults: '100' });
    for (const id of reconcile) q.append('reconcileIssues', id); // array param: repeated, not comma-joined (Jira 400s on a list)
    if (nextPageToken) q.set('nextPageToken', nextPageToken);
    let data;
    try {
      data = await jira(route`/rest/api/3/search/jql?${q}`);
    } catch (e) {
      // If Jira rejects the reconcile list (e.g. an issue was deleted), forget it and search plainly.
      if (!reconcile.length || !/reconcile/i.test(e.message)) throw e;
      await kvs.set(recentKey(key), []);
      reconcile.length = 0;
      q.delete('reconcileIssues');
      data = await jira(route`/rest/api/3/search/jql?${q}`);
    }
    for (const issue of data.issues || []) {
      const rec = issue.properties?.[PROP];
      if (rec?.breakId) out.push({ ...deriveBreak(rec, today, settings), issueKey: issue.key, issueId: issue.id });
    }
    nextPageToken = data.nextPageToken;
  } while (nextPageToken && out.length < 1000); // ponytail: 1000-break cap per read; page in the UI past that
  const copies = await controlCopies(key);
  // The prefix query may lag a just-written copy (read-after-write is not promised), so when a copy is missing or
  // differs, re-read that one key before judging it. A get is consistent; costs nothing when the copies match.
  return Promise.all(out.map(async (b) => {
    let copy = copies.get(String(b.issueId));
    if (!copy || withControl(b, copy).tampered) copy = (await kvs.get(controlKey(key, b.issueId))) ?? copy;
    return checked(b, copy, key);
  }));
}

/** One break by issue key, or null when the issue has no Break Room record. */
export async function getBreak(issueKey) {
  const q = new URLSearchParams({ fields: 'summary', properties: PROP });
  const issue = await jira(route`/rest/api/3/issue/${issueKey}?${q}`);
  const rec = issue.properties?.[PROP];
  if (!rec?.breakId) return null;
  const key = projectOfIssue(issue.key);
  const b = { ...deriveBreak(rec, new Date(), await projectSettings(key)), issueKey: issue.key, issueId: issue.id };
  return checked(b, await kvs.get(controlKey(key, issue.id)), key);
}

// ---------- control copy (security review H1) ----------
// Any Jira user with Edit issues can PUT the issue property directly, so the fields that decide who may close
// what are also kept in KVS (storage:app; only this app can read or write it), key `ctrl:<project>:<issueId>`.
// Every read compares the two (break.js withControl). Docs: Forge KVS get/set and query (kvs-api-query.md).
const controlKey = (projectKey, issueId) => `ctrl:${projectKey}:${issueId}`;
const saveControl = (projectKey, b) => kvs.set(controlKey(projectKey, b.issueId), controlOf(b));

/** All control copies of a project, by issue id (KVS query by key prefix, 100 per page). */
async function controlCopies(projectKey) {
  const prefix = `ctrl:${projectKey}:`;
  const out = new Map();
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results || []) out.set(r.key.slice(prefix.length), r.value);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/** Applies the control copy; the first read that finds a break escalated records it, so raising a limit later never un-escalates it. */
async function checked(b, copy, projectKey) {
  const c = withControl(b, copy);
  if (!c.tampered && c.escalated && !copy.escalated) await saveControl(projectKey, c);
  return c;
}

/**
 * Project admin "Re-sync": puts Break Room's own copy of the control fields back on the issue property
 * (text fields stay as they are). A record with no copy (made outside Break Room, or saved before copies
 * existed) is adopted as it is. Returns the re-synced break, or null when the issue is not a break.
 */
export async function resyncBreak(issueKey, accountId) {
  const q = new URLSearchParams({ fields: 'summary', properties: PROP });
  const issue = await jira(route`/rest/api/3/issue/${issueKey}?${q}`);
  const rec = issue.properties?.[PROP];
  if (!rec?.breakId) return null;
  const key = projectOfIssue(issue.key);
  const copy = await kvs.get(controlKey(key, issue.id));
  const own = copy && copy.breakId === rec.breakId ? copy : null; // a copy for another break id is never applied
  // No copy and Pending Approval: nothing vouches for who triaged it or asked to close it, so the close request is
  // dropped (back to Triaged; a known person must ask again). A hand-made record can't be approved by its maker.
  const unvouched = !own && rec.status === 'Pending Approval';
  const restored = own ? { ...rec, ...Object.fromEntries(CONTROL_FIELDS.map((f) => [f, own[f]])) }
    : unvouched ? { ...rec, status: 'Triaged', closeRequestedBy: null } : rec;
  const b = { ...deriveBreak(restored, new Date(), await projectSettings(key)), issueKey: issue.key, issueId: issue.id };
  b.escalated = b.escalated || Boolean(own?.escalated);
  const next = withLog(b, accountId, own
    ? 'Re-synced by a project admin: status, cause, people, amount and date restored from Break Room\'s own copy.'
    : `Re-synced by a project admin: this record had no Break Room copy, so it was accepted as it is${unvouched ? ', except its close request: it is Triaged again and closing must be requested again' : ''}.`);
  await saveBreak(next);
  return { ...next, tampered: false };
}

/**
 * Writes a break record back to its issue property (computed fields are dropped), then its control copy.
 * A record flagged as changed outside Break Room is never written (that would accept the change); re-sync it first.
 */
export async function saveBreak(b, mark = true) {
  if (b.tampered) throw new Error('This record was changed outside Break Room. A project admin must re-sync it first.');
  await jira(route`/rest/api/3/issue/${b.issueKey}/properties/${PROP}`, {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(toStored(b)),
  });
  await saveControl(projectOfIssue(b.issueKey), b); // after the property: if this fails the break reads as changed (fails closed)
  if (mark) await markChanged(projectOfIssue(b.issueKey), [b.issueId]);
}

/**
 * After a triage, mirrors it in native Jira: the owner team as a label (e.g. "owner-payments-ops")
 * and the aging note as a comment. Docs: Jira REST v3 "Edit issue" PUT /rest/api/3/issue/{key}
 * (update.labels add, scope write:jira-work) and "Add comment" POST /rest/api/3/issue/{key}/comment
 * (ADF body, scope write:jira-work). Never throws: the break record is already saved, so a failure
 * here is logged and the triage still counts.
 */
export async function writeNative(b) {
  const label = `owner-${String(b.ownerTeam).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  const json = { Accept: 'application/json', 'Content-Type': 'application/json' };
  // Due date = the day the break becomes escalated by age (detected date + the project's age limit), so Jira's own
  // overdue view and JQL (duedate < now()) show it. Its own PUT: a project whose edit screen lacks Due date answers 400,
  // and that must not cost the label. Docs: Jira REST v3 "Edit issue" (fields.duedate, write:jira-work).
  const due = dueDateFor(b, await projectSettings(projectOfIssue(b.issueKey))); // null if the date is unreadable
  const results = await Promise.allSettled([
    jira(route`/rest/api/3/issue/${b.issueKey}`, { method: 'PUT', headers: json, body: JSON.stringify({ update: { labels: [{ add: label }] } }) }),
    due ? jira(route`/rest/api/3/issue/${b.issueKey}`, { method: 'PUT', headers: json, body: JSON.stringify({ fields: { duedate: due } }) }) : Promise.resolve(),
    jira(route`/rest/api/3/issue/${b.issueKey}/comment`, {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: `Break Room: ${b.agingNote}` }] }] } }),
    }),
  ]);
  for (const r of results) if (r.status === 'rejected') console.log(`writeNative ${b.breakId} failed: ${r.reason?.message}`);
}

/**
 * The last `max` comments written by people (not apps, so never Break Room's own receipts) on an issue, as plain text.
 * Docs: Jira REST v3 "Get comments" GET /rest/api/3/issue/{key}/comment (read:jira-work); author.accountType is
 * "atlassian" for people and "app" for apps. Never throws: precedents just come without comments.
 */
export async function humanComments(issueKey, max = 2) {
  try {
    const q = new URLSearchParams({ orderBy: '-created', maxResults: '20' });
    const data = await jira(route`/rest/api/3/issue/${issueKey}/comment?${q}`);
    const text = (n) => (n?.type === 'text' ? n.text : n?.type === 'mention' ? '@someone' : (n?.content || []).map(text).join(' '));
    return (data?.comments || [])
      .filter((c) => c.author?.accountType === 'atlassian')
      .map((c) => clip(text(c.body), 300))
      .filter(Boolean)
      .slice(0, max);
  } catch (e) {
    console.log(`comments on ${issueKey} not read: ${String(e.message).split(':')[0]}`);
    return [];
  }
}

/**
 * Posts a Jira comment that names people, so the two-person rule shows in Jira's own activity feed.
 * `parts` are strings or { user: accountId } (an ADF mention node). Docs: Jira REST v3 "Add comment"
 * (write:jira-work), ADF "mention" node (attrs.id = Atlassian account ID). Never throws.
 */
export async function postComment(issueKey, parts) {
  const content = parts.filter(Boolean).map((p) => (typeof p === 'string' ? { type: 'text', text: p } : { type: 'mention', attrs: { id: p.user } }));
  try {
    await jira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Break Room: ' }, ...content] }] } }),
    });
  } catch (e) {
    console.log(`comment on ${issueKey} failed: ${String(e.message).split(':')[0]}`);
  }
}
/** A mention part for postComment, or a plain word when the person is unknown. */
export const who = (accountId) => (accountId ? { user: accountId } : 'someone');

/**
 * After Break Room closes a break, moves the Jira issue to its first available Done-category status.
 * Docs: Jira REST v3 "Get transitions" GET /rest/api/3/issue/{key}/transitions (read:jira-work) and
 * "Transition issue" POST same path { transition: { id } } (write:jira-work). Runs as the app. When the
 * workflow has no Done transition from the current status, or Jira refuses, it is skipped and logged. Never throws.
 */
export async function transitionToDone(issueKey) {
  try {
    const data = await jira(route`/rest/api/3/issue/${issueKey}/transitions`);
    const t = (data?.transitions || []).find((x) => x.to?.statusCategory?.key === 'done');
    if (!t) {
      console.log(`transitionToDone ${issueKey}: no Done transition, skipped`);
      return false;
    }
    await jira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ transition: { id: t.id } }),
    });
    return true;
  } catch (e) {
    console.log(`transitionToDone ${issueKey} failed: ${String(e.message).split(':')[0]}`);
    return false;
  }
}

/**
 * Saves many breaks, 10 at a time in parallel; `after(b)` (never throws) runs for each saved one.
 * Returns { saved: [breakId], failed: [{entry, reason}] }.
 */
export async function saveMany(list, after = null) {
  const saved = [];
  const failed = [];
  for (let i = 0; i < list.length; i += 10) {
    await Promise.all(list.slice(i, i + 10).map(async (b) => {
      try {
        await saveBreak(b, false);
        saved.push(b.breakId);
      } catch (e) {
        failed.push({ entry: b.breakId, reason: e.message });
        return;
      }
      if (after) await after(b);
    }));
  }
  const done = list.filter((b) => saved.includes(b.breakId));
  if (done.length) await markChanged(projectOfIssue(done[0].issueKey), done.map((b) => b.issueId));
  return { saved, failed };
}

/** Picks the "Task" issue type in the project, else the first standard (non-subtask) type. */
async function issueTypeId(projectKey) {
  const project = await jira(route`/rest/api/3/project/${projectKey}`);
  const types = (project.issueTypes || []).filter((t) => !t.subtask);
  const t = types.find((x) => x.name === 'Task') || types.find((x) => x.hierarchyLevel === 0) || types[0];
  if (!t) throw new Error(`Project ${projectKey} has no standard issue type to create breaks with.`);
  return t.id;
}

// The break's details as the Jira issue description (Atlassian Document Format, one paragraph per line),
// so the issue reads natively in Jira. Only written at create time; Break Room never reads it back.
const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text: String(text || '-') }] });
export const descriptionOf = (b) => ({
  type: 'doc',
  version: 1,
  content: [
    `Recon: ${b.reconName}`,
    `Amount: ${amountText(b)}, ${plain(b.direction).toLowerCase()}`,
    `Date found: ${b.detectedDate}`,
    `Side A (our ledger): ${b.sideA || '-'}`,
    `Side B (other record): ${b.sideB || '-'}`,
    'Status, cause, owner and approvals are kept in the Break Room panel on this issue.',
  ].map(para),
});

/**
 * Creates issues for break records with the "breakroom" property set at create time.
 * Bulk create takes at most 50 issues per call. Returns the created issue ids.
 */
export async function createBreaks(projectKey, records) {
  const key = cleanProjectKey(projectKey);
  if (!key) throw new Error('No project key.');
  const [typeId, settings] = await Promise.all([issueTypeId(key), projectSettings(key)]);
  const ids = [];
  for (let i = 0; i < records.length; i += 50) {
    const part = records.slice(i, i + 50);
    const issueUpdates = part.map((b) => ({
      fields: { project: { key }, issuetype: { id: typeId }, summary: summaryOf(b), labels: ['breakroom'], description: descriptionOf(b) },
      properties: [{ key: PROP, value: toStored(b) }],
    }));
    const data = await jira(route`/rest/api/3/issue/bulk`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ issueUpdates }),
    });
    ids.push(...(data.issues || []).map((x) => x.id));
    // Control copies for the created issues. ponytail: assumes Jira lists created issues in request order, skipping
    // failed elements (errors[].failedElementNumber); the docs don't promise the order. The copy holds the breakId,
    // so a mismatch reads as changed outside Break Room (fails closed) and re-sync never applies another break's copy.
    const failedAt = new Set((data.errors || []).map((e) => e.failedElementNumber));
    const made = part.filter((_, n) => !failedAt.has(n));
    await Promise.all((data.issues || []).map((x, n) => made[n] && saveControl(key, { ...deriveBreak(made[n], new Date(), settings), issueId: x.id })));
    if (data.errors?.length) {
      await markChanged(key, ids); // so "Finish loading" sees the ones that did get created
      const first = data.errors[0].elementErrors || {};
      const why = [...(first.errorMessages || []), ...Object.values(first.errors || {})].join(' ');
      throw new Error(`Jira refused ${data.errors.length} of ${issueUpdates.length} breaks: ${why || 'no reason given'}`);
    }
  }
  await markChanged(key, ids);
  return ids;

}

/** The 40 demo breaks with dates set relative to today, so the age buckets always look right. */
export function demoRecords(today = new Date()) {
  return demoRows.map(({ ageOffsetDays, ...row }) =>
    withLog({ ...row, source: 'demo', detectedDate: isoDaysAgo(ageOffsetDays, today), triagedBy: null, closedBy: null, log: [] }, 'demo', 'Loaded as demo data', today));
}

/**
 * Projects that have at least one break, for the scheduled watch (runs with no user and no project context).
 * One asApp search, Jira REST v3 /search/jql (read:jira-work, same call as listBreaks). ponytail: looks at the 100 most
 * recently updated breaks, so a project whose breaks are all older than that is skipped; page if it matters.
 */
export async function breakProjects(max = 10) {
  const q = new URLSearchParams({ jql: 'labels = breakroom ORDER BY updated DESC', fields: 'summary', maxResults: '100' });
  const data = await jira(route`/rest/api/3/search/jql?${q}`);
  return [...new Set((data.issues || []).map((i) => cleanProjectKey(projectOfIssue(i.key))).filter(Boolean))].slice(0, max);
}
