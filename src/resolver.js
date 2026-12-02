// src/resolver.js
// Backend for the UI Kit project page and issue panel. The frontend calls these with
// invoke('<name>', payload). Who is clicking comes from req.context.accountId (set by Forge,
// not by the browser), and the project or issue comes from req.context.extension.
// Every resolver first checks the clicker's own Jira permissions (userCan, asUser). That check
// is outside the try blocks on purpose: if the person has not allowed access yet, the thrown
// error makes Forge show its "allow access" prompt (Forge requestJira docs, asUser).
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import {
  approveDecision, withLog, DISCLAIMER, nextStepFor, RECONS, CAUSES, DIRECTIONS, isoDaysAgo, buildPlan, triaged, clip, cleanSettings, parseImport,
  IMPORT_MAX_ROWS, settingsChanges, loosens, agentAccuracy,
} from './lib/break.js';
import answerKey from './data/answer-key.json';
import {
  listBreaks, getBreak, saveBreak, createBreaks, demoRecords, cleanProjectKey, userCan, userPerms, writeNative,
  projectSettings, saveProjectSettings, projectOfIssue, settingsLog, logSettingsChange, resyncBreak, postComment, who, transitionToDone,
} from './lib/store.js';
import { latestPlan, applyPlan, rememberProject } from './lib/triage.js';

const resolver = new Resolver();
const projectOf = (req) => cleanProjectKey(req.context?.extension?.project?.key);

// Every resolver logs one line per call (name, project or issue, outcome) so `forge logs` shows what ran.
// No account ids and no break text. A thrown error (e.g. the asUser consent prompt) is logged and re-thrown.
const outcome = (r) => (r?.error ? 'error' : r?.refused ? 'refused' : 'ok');
const define = (name, fn) => resolver.define(name, async (req) => {
  const where = projectOf(req) || req.context?.extension?.issue?.key || '-';
  try {
    const r = await fn(req);
    console.log(`resolver ${name} ${where} ${outcome(r)}`);
    return r;
  } catch (e) {
    console.log(`resolver ${name} ${where} threw: ${e.message}`);
    throw e;
  }
});
const NO_PROJECT = { error: 'Open Break Room from a Jira project.' };
const denied = (what) => ({ error: `You don't have Jira permission to ${what} here.` });
const READ = ['BROWSE_PROJECTS'];
const EDIT = ['BROWSE_PROJECTS', 'EDIT_ISSUES'];
const CREATE = ['BROWSE_PROJECTS', 'CREATE_ISSUES'];
// Project admin, per Jira REST v3 "Get my permissions" (ADMINISTER_PROJECTS), asUser.
const ADMIN = ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'];

// One lock per project for everything that creates breaks (demo load, Add break, import), so two
// calls never pick the same BRK ids. Atomic (KVS keyPolicy FAIL_IF_EXISTS); the TTL frees it if a call dies.
async function locked(key, busy, fn) {
  const lock = `add-lock:${key}`;
  try {
    await kvs.set(lock, Date.now(), { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 60, unit: 'SECONDS' } });
  } catch (e) {
    return { error: busy };
  }
  try {
    return await fn();
  } finally {
    await kvs.delete(lock);
  }
}
const BUSY = 'Break Room is already adding breaks in this project. Wait a minute, then try again.';

/** The next `n` unused BRK ids. Call only inside locked(). An unfinished demo load owns BRK-0001 to BRK-0040. */
async function freshIds(key, n, existing = null) {
  const demo = await kvs.get(`demo:${key}`);
  if (demo && !demo.complete) throw new Error('Finish loading the demo data first.');
  existing ||= await listBreaks(key); // recently created ids are reconciled, so a just-added break counts
  const maxNo = Math.max(0, ...existing.map((b) => Number(b.breakId.slice(4)) || 0));
  return Array.from({ length: n }, (_, i) => `BRK-${String(maxNo + 1 + i).padStart(4, '0')}`);
}

/** A new Open, untriaged break record. */
const newBreak = (fields, accountId, logText) => withLog({
  ...fields, cause: 'untriaged', ownerTeam: 'unassigned', status: 'Open', agingNote: '', triagedBy: null, closedBy: null, log: [],
}, accountId, logText);

/** Everything the dashboard needs in one call. */
async function dashboard(projectKey, reconcileIds = []) {
  const [breaks, plan] = await Promise.all([listBreaks(projectKey, reconcileIds), latestPlan(projectKey)]);
  const openPlan = plan && !plan.appliedAt && plan.projectKey === projectKey
    ? { planId: plan.planId, count: plan.plan.length, createdAt: plan.createdAt, rows: plan.plan.map(({ issueKey, ...r }) => r) }
    : null;
  const demo = await kvs.get(`demo:${projectKey}`);
  // "Agent matched N of M demo breaks against the answer key": demo breaks triaged from an agent plan only.
  const accuracy = agentAccuracy(breaks, answerKey);
  return { projectKey, breaks, plan: openPlan, accuracy, demoIncomplete: Boolean(demo && !demo.complete), disclaimer: DISCLAIMER };
}

define('getBreaks', async (req) => {
  const key = projectOf(req);
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, READ))) return denied('browse this project');
  const d = await dashboard(key);
  if (d.breaks.length) await rememberProject(key, req.context.accountId); // this person's agent finds it from any chat
  return d;
});

// Creates the 40 demo breaks, 10 per call (bulk create of 40 took ~24 s, too close to the 25 s
// resolver limit). Each call creates the next 10 demo breaks that are not in the project yet, so
// a failed or timed-out call can simply be repeated. A KVS lock stops two clicks running at once.
// The page calls again while the answer says `next`. A load may only start in an empty project.
const PART = 10;
define('loadDemo', async (req) => {
  const key = projectOf(req);
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, CREATE))) return denied('create issues in this project');
  const flag = `demo:${key}`;
  // A second click or tab is refused by the lock, never doubled.
  return locked(key, 'Demo data is already loading. Wait a minute, then reload the page.', async () => { try {
    const state = (await kvs.get(flag)) || null;
    const existing = await listBreaks(key); // consistent: recently created ids are reconciled
    const loading = state && !state.complete;
    if (existing.length && !loading) return { error: 'This project already has breaks. Demo data was not loaded again.' };
    await kvs.set(flag, { complete: false });
    const have = new Set(existing.map((b) => b.breakId));
    const missing = demoRecords().filter((r) => !have.has(r.breakId));
    const ids = await createBreaks(key, missing.slice(0, PART));
    const done = missing.length <= PART;
    await kvs.set(flag, { complete: done });
    if (!done) return { next: true, created: existing.length + ids.length };
    await rememberProject(key, req.context.accountId);
    return { next: null, ...(await dashboard(key)) };
  } catch (e) {
    console.log(`loadDemo ${key} failed: ${e.message}`);
    return { error: e.message }; // the flag stays incomplete, so the page offers "Finish loading"
  } });
});

// "Apply plan" button: same commit as the agent's apply-triage, with the clicker as triagedBy.
define('applyPlan', async (req) => {
  const key = projectOf(req);
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, EDIT))) return denied('edit issues in this project');
  try {
    const result = await applyPlan(req.payload?.planId, req.context.accountId, key);
    if (result.error) return result;
    return { result, ...(await dashboard(key, result.changedIssueIds)) };
  } catch (e) {
    console.log(`applyPlan failed: ${e.message}`);
    return { error: e.message };
  }
});

// "Add break" form: a judge creates their own untriaged break, then asks the agent
// to triage it. Every field is validated here; the browser payload is never trusted.
define('addBreak', async (req) => {
  const key = projectOf(req);
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, CREATE))) return denied('create issues in this project');
  const p = req.payload || {};
  const amount = Math.round(Number(p.amount) * 100) / 100;
  const ageDays = Math.floor(Number(p.ageDays) || 0);
  const errors = [];
  if (!RECONS.includes(p.reconName)) errors.push('Pick a recon.');
  if (!(amount > 0 && amount <= 1e9)) errors.push('Amount must be a positive number.');
  if (!DIRECTIONS.includes(p.direction)) errors.push('Pick a direction.');
  if (!clip(p.sideA) || !clip(p.sideB)) errors.push('Describe both sides.');
  if (ageDays < 0 || ageDays > 365) errors.push('Age must be 0 to 365 days.');
  if (errors.length) return { error: errors.join(' ') };
  return locked(key, BUSY, async () => { try {
    const [breakId] = await freshIds(key, 1);
    const rec = newBreak({
      breakId, reconName: p.reconName, detectedDate: isoDaysAgo(ageDays), amount, direction: p.direction, currency: 'USD',
      sideA: clip(p.sideA), sideB: clip(p.sideB),
    }, req.context.accountId, 'Added from the Break Room page');
    const ids = await createBreaks(key, [rec]);
    return { added: breakId, ...(await dashboard(key, ids)) };
  } catch (e) {
    console.log(`addBreak ${key} failed: ${e.message}`);
    return { error: e.message };
  } });
});

// ---------- settings (admin) ----------
// Escalation limits, teams and the cause -> owner -> next step playbook, saved per project.
// Anyone who can browse the project can read them; only a project admin (asUser check) can save.
define('getSettings', async (req) => {
  const key = projectOf(req) || cleanProjectKey(projectOfIssue(req.context?.extension?.issue?.key)); // page or issue panel
  if (!key) return NO_PROJECT;
  const got = await userPerms({ projectKey: key }, ADMIN); // one call answers both: browse and admin
  if (!got.has('BROWSE_PROJECTS')) return denied('browse this project');
  const canEdit = got.has('ADMINISTER_PROJECTS');
  try {
    const [{ ageLimit, amountLimit, teams, playbook }, log] = await Promise.all([projectSettings(key), settingsLog(key)]);
    return { ageLimit, amountLimit, teams, playbook, canEdit, log };
  } catch (e) {
    return { error: e.message };
  }
});

// Every save that changes something is logged: who, when, old -> new (shown on the Settings tab to
// everyone who can browse the project). Raising a limit never un-escalates a break (store.js control copy).
define('saveSettings', async (req) => {
  const key = projectOf(req);
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, ADMIN))) return denied('change Break Room settings for this project (project admins only)');
  const { settings, errors } = cleanSettings(req.payload); // the browser payload is never trusted
  if (errors) return { error: errors.join(' ') };
  try {
    const before = await projectSettings(key);
    const changes = settingsChanges(before, settings);
    await saveProjectSettings(key, settings);
    if (changes.length) {
      await logSettingsChange(key, { at: new Date().toISOString(), by: req.context.accountId || null, changes, loosened: loosens(before, settings) });
    }
    return { ok: true, settings: { ...settings, canEdit: true, log: await settingsLog(key) } };
  } catch (e) {
    return { error: e.message };
  }
});

// ---------- paste / CSV import ----------
// The page checks rows with parseImport (break.js) before sending; the server checks them again here.
// Import creates Open, untriaged breaks.
const TOO_LONG = { error: `The pasted text is too long. Paste at most ${IMPORT_MAX_ROWS} rows.` };
// Same recon, amount, direction, currency, date and description = the same break.
const importKey = (x, text) => [x.reconName, x.amount, x.direction, x.currency, x.detectedDate, text].join('|').toLowerCase();

define('importBreaks', async (req) => {
  const key = projectOf(req);
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, CREATE))) return denied('create issues in this project');
  const text = String(req.payload?.text ?? '');
  if (text.length > 200000) return TOO_LONG;
  const { rows, rejected } = parseImport(text);
  if (!rows.length) return { created: 0, rejected };
  return locked(key, BUSY, async () => { try {
    // A retry after a timeout must not create the same breaks twice: a row matching an existing break is skipped.
    const existing = await listBreaks(key);
    const have = new Map(existing.map((b) => [importKey(b, b.sideA), b.breakId]));
    const todo = rows.filter((r) => {
      const dup = have.get(importKey(r, r.description));
      if (dup) rejected.push({ line: r.line, reason: `Already in this project as ${dup}, so it was not imported again.` });
      return !dup;
    });
    rejected.sort((a, b) => a.line - b.line);
    if (!todo.length) return { created: 0, rejected };
    const ids = await freshIds(key, todo.length, existing);
    const recs = todo.map((r, i) => newBreak({
      breakId: ids[i], reconName: r.reconName, detectedDate: r.detectedDate, amount: r.amount, direction: r.direction,
      currency: r.currency, sideA: r.description, sideB: 'Not given in the import.',
    }, req.context.accountId, 'Imported from a paste on the Break Room page'));
    // At most IMPORT_MAX_ROWS (20) in one bulk call: about 12 s, well inside the 25 s resolver limit.
    const created = await createBreaks(key, recs);
    return { created: created.length, rejected };
  } catch (e) {
    console.log(`importBreaks ${key} failed: ${e.message}`);
    return { error: e.message };
  } });
});

// ---------- issue panel ----------
const issueOf = (req) => req.context?.extension?.issue?.key || null;

async function panelData(req) {
  const issueKey = issueOf(req);
  if (!issueKey) return { error: 'No issue in context.' };
  const b = await getBreak(issueKey);
  if (!b) return { break: null };
  return {
    break: b, // includes triageReason once triaged
    nextStep: nextStepFor(b.cause, await projectSettings(projectOfIssue(issueKey))),
    youTriaged: Boolean(b.triagedBy && b.triagedBy === req.context.accountId),
    disclaimer: DISCLAIMER,
  };
}

define('getIssueBreak', async (req) => {
  const issueKey = issueOf(req);
  if (!issueKey) return { error: 'No issue in context.' };
  if (!(await userCan({ issueKey }, READ))) return denied('view this issue');
  try {
    return await panelData(req);
  } catch (e) {
    return { error: e.message };
  }
});

// Manual triage from the panel: the person picks a cause, the playbook picks the
// owner team. Same rules as the agent: only Open, untriaged breaks, and the clicker becomes triagedBy.
define('setCause', async (req) => {
  const issueKey = issueOf(req);
  if (!issueKey) return { error: 'No issue in context.' };
  if (!(await userCan({ issueKey }, EDIT))) return denied('edit this issue');
  try {
    const b = issueKey ? await getBreak(issueKey) : null;
    if (!b) return { error: 'This issue is not a Break Room break.' };
    if (!req.context.accountId) return { error: 'Could not identify you. Reload and try again.' };
    const cause = String(req.payload?.cause ?? '');
    if (!CAUSES.includes(cause)) return { refused: 'Pick one of the six causes.', ...(await panelData(req)) };
    const settings = await projectSettings(projectOfIssue(issueKey));
    const { plan, rejected } = buildPlan([{ breakId: b.breakId, cause }], [b], settings);
    if (!plan.length) return { refused: `Cannot triage: ${rejected[0].reason}.`, ...(await panelData(req)) };
    const next = triaged(b, plan[0], req.context.accountId, new Date(), req.context.accountId, settings);
    await saveBreak(next);
    await writeNative(next);
    return { triagedNow: true, ...(await panelData(req)) };
  } catch (e) {
    return { error: e.message };
  }
});

// Maker-checker: whoever triaged, proposed the triage or requested closure can never approve it.
define('approveClosure', async (req) => {
  const issueKey = issueOf(req);
  if (!issueKey) return { error: 'No issue in context.' };
  if (!(await userCan({ issueKey }, ['BROWSE_PROJECTS', 'EDIT_ISSUES', 'TRANSITION_ISSUES']))) return denied('approve closures on this issue');
  try {
    const b = issueKey ? await getBreak(issueKey) : null;
    if (!b) return { error: 'This issue is not a Break Room break.' };
    const accountId = req.context.accountId;
    const d = approveDecision(b, accountId);
    if (!d.ok) {
      if (accountId && b.status === 'Pending Approval') await postComment(issueKey, [who(accountId), ` tried to approve closing ${b.breakId}. Refused by Break Room: ${d.message}`]);
      return { refused: d.message, ...(await panelData(req)) };
    }
    await saveBreak(withLog({ ...b, status: 'Closed', closedBy: accountId }, accountId, 'Closure approved'));
    // Two people, named in Jira's own activity feed; then the issue moves to its Done status.
    await postComment(issueKey, [
      who(accountId), ` approved closing ${b.breakId}, so it is Closed under the two-person rule.`,
      ...(b.triagedBy ? [' Triaged by ', who(b.triagedBy), '.'] : []),
      ...(b.closeRequestedBy ? [' Close requested by ', who(b.closeRequestedBy), '.'] : []),
    ]);
    await transitionToDone(issueKey);
    return { approved: true, ...(await panelData(req)) };
  } catch (e) {
    return { error: e.message };
  }
});

// Project admin "Re-sync" after a break was changed outside Break Room (store.js control copy).
// From the issue panel it re-syncs that issue; from the project page, every flagged break (10 at a time, at most 40 per click).
define('resync', async (req) => {
  const issueKey = issueOf(req);
  const key = projectOf(req) || cleanProjectKey(projectOfIssue(issueKey));
  if (!key) return NO_PROJECT;
  if (!(await userCan({ projectKey: key }, ADMIN))) return denied('re-sync Break Room records (project admins only)');
  try {
    if (issueKey) {
      if (!(await resyncBreak(issueKey, req.context.accountId))) return { error: 'This issue is not a Break Room break.' };
      return { resynced: 1, ...(await panelData(req)) };
    }
    const flagged = (await listBreaks(key)).filter((b) => b.tampered).slice(0, 40);
    for (let i = 0; i < flagged.length; i += 10) await Promise.all(flagged.slice(i, i + 10).map((b) => resyncBreak(b.issueKey, req.context.accountId)));
    return { resynced: flagged.length, ...(await dashboard(key, flagged.map((b) => b.issueId))) };
  } catch (e) {
    console.log(`resync ${key} failed: ${e.message}`);
    return { error: e.message };
  }
});

export const handler = resolver.getDefinitions();
