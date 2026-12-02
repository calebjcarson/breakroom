// src/lib/triage.js
// Triage plans and closure, shared by the Rovo actions (src/agent.js) and the UI resolvers
// (src/resolver.js) so both paths enforce exactly the same rules.
// A plan is saved in Forge KVS (storage:app) between "preview" and "apply", so the agent's
// write can be one short call, and a person can apply the same plan from the app if Rovo
// skips the write action (FRGE-1601).
import { kvs } from '@forge/kvs';
import { parseEntries, buildPlan, triaged, closeDecision, withLog, agingNoteFor, amountText, ownerFor, reasonFor, looksInjected, TAMPERED } from './break.js';
import {
  listBreaks, getBreak, saveBreak, saveMany, writeNative, cleanProjectKey, projectSettings, postComment, who, transitionToDone,
} from './store.js';

// Each person's last Break Room project, so their agent can find it from a chat outside Jira.
const projectKeyFor = (accountId) => `agent-project:${accountId}`;

/** Remembers the project this person last opened with breaks in it. */
export const rememberProject = (key, accountId) => (key && accountId ? kvs.set(projectKeyFor(accountId), key) : null);

/** Forgets it (the project was deleted or the person lost access). */
export const forgetProject = (accountId) => (accountId ? kvs.delete(projectKeyFor(accountId)) : null);

/**
 * Project for agent calls: the Jira project the chat is on, else the one this person last opened.
 * Returns { projectKey, remembered } so a failed remembered project can be forgotten.
 */
export async function agentProject(payload, accountId) {
  const here = cleanProjectKey(payload?.context?.jira?.projectKey);
  if (here) return { projectKey: here, remembered: false };
  const saved = accountId ? cleanProjectKey(await kvs.get(projectKeyFor(accountId))) : null;
  return { projectKey: saved, remembered: Boolean(saved) };
}

const latestKey = (projectKey) => `plan-latest:${projectKey}`;

/** Validates entries against live breaks and saves a plan. Writes nothing to Jira. */
export async function previewPlan(projectKey, entriesText, accountId) {
  const parsed = parseEntries(entriesText);
  if (!parsed.ok.length) {
    return { error: 'No valid entries.', format: 'BRK-0001:timing; BRK-0002:duplicate', rejected: parsed.rejected };
  }
  const [breaks, settings] = await Promise.all([listBreaks(projectKey), projectSettings(projectKey)]);
  const { plan, rejected } = buildPlan(parsed.ok, breaks, settings);
  rejected.unshift(...parsed.rejected);
  if (!plan.length) return { error: 'Nothing left to triage after checks.', rejected };
  const planId = `PLN-${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`; // not guessable
  const saved = { planId, projectKey, createdBy: accountId || null, createdAt: new Date().toISOString(), plan, rejected, appliedAt: null };
  await kvs.set(`plan:${planId}`, saved);
  await kvs.set(latestKey(projectKey), planId);
  return saved;
}

export async function latestPlan(projectKey) {
  const id = projectKey ? await kvs.get(latestKey(projectKey)) : null;
  return id ? (await kvs.get(`plan:${id}`)) || null : null;
}

/**
 * Applies a saved plan: cause, owner team from the playbook, status Triaged, triagedBy, a log
 * line and a templated aging note. Re-reads each break first and skips any that are no longer
 * open and untriaged, so running a plan twice is harmless. Never closes anything.
 * The owner label and aging-note comment are mirrored in native Jira (failures only logged).
 * ownPlanOnly: the agent may only apply a plan the same person previewed.
 */
export async function applyPlan(planId, accountId, projectKey, { ownPlanOnly = false } = {}) {
  const id = String(planId ?? '').trim().toUpperCase();
  const saved = /^PLN-[A-Z0-9]+$/.test(id) ? await kvs.get(`plan:${id}`) : null;
  if (!saved) return { error: `Unknown planId "${planId}". Run preview-triage first.` };
  if (!projectKey || saved.projectKey !== projectKey) return { error: `Plan ${id} is not for this project.` };
  if (!accountId) return { error: 'Could not identify who is applying the plan, so triagedBy cannot be recorded. Use Apply plan on the Break Room page.' };
  if (ownPlanOnly && saved.createdBy !== accountId) return { error: `Plan ${id} was previewed by someone else. Preview your own plan, or use Apply plan on the Break Room page.` };
  const all = await listBreaks(saved.projectKey);
  const current = new Map(all.map((b) => [b.breakId, b]));
  const closed = all.filter((b) => b.status === 'Closed' && !b.tampered);
  const settings = await projectSettings(saved.projectKey);
  const receipt = newReceipt();
  const todo = [];
  const skipped = [];
  for (const row of saved.plan) {
    const b = current.get(row.breakId);
    if (!b) skipped.push({ entry: row.breakId, reason: 'break no longer exists' });
    else if (b.tampered) skipped.push({ entry: row.breakId, reason: 'changed outside Break Room; a project admin must re-sync it first' });
    else if (b.status !== 'Open' || b.cause !== 'untriaged') skipped.push({ entry: row.breakId, reason: `already ${b.status} as ${b.cause}` });
    else {
      // Owner and reason come from the playbook as it is now, so a settings change after the preview never mixes old and new.
      const now = { cause: row.cause, ownerTeam: ownerFor(row.cause, b.reconName, settings), triageReason: reasonFor(b, row.cause, closed, settings, row.evidence) };
      const t = triaged(b, now, accountId, new Date(), saved.createdBy, settings); // proposer is kept for maker-checker
      t.planId = id; // triaged from an agent plan (counts towards the demo answer-key score)
      t.log[0].text += `. Plan ${id}, receipt ${receipt}.`;
      todo.push(t);
    }
  }
  const { saved: applied, failed } = await saveMany(todo, writeNative); // 10 at a time
  saved.appliedAt = new Date().toISOString();
  await kvs.set(`plan:${id}`, saved);
  return {
    mode: 'applied', planId: id, receipt: applied.length ? receipt : null, projectKey: saved.projectKey, applied: applied.length, total: saved.plan.length, appliedIds: applied, skipped, failed,
    escalatedIds: todo.filter((b) => b.escalated && applied.includes(b.breakId)).map((b) => b.breakId),
    changedIssueIds: todo.filter((b) => applied.includes(b.breakId)).map((b) => b.issueId),
  };
}

/** Short code returned by every agent write and written to the break's activity log, so a made-up answer is detectable. */
export const newReceipt = () => `RC-${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;

/**
 * Agent close request. The rules live in closeDecision (break.js); this performs the write.
 * Every outcome (closed, Pending Approval, refused, already closed) is written to the break's
 * activity log with a receipt, and `message` is the exact text the agent must repeat.
 */
export async function requestClose(projectKey, breakId, accountId, resolution) {
  if (!accountId) return { error: 'Could not identify who is asking, so the close request cannot be recorded. Nothing changed.' };
  const hit = (await listBreaks(projectKey)).find((x) => x.breakId === breakId);
  if (!hit) return { error: `No break ${breakId} in this project. Never guess another ID.` };
  const b = await getBreak(hit.issueKey); // single-issue read is consistent; search can lag behind a just-applied triage
  const d = closeDecision(b);
  const receipt = newReceipt(); // only returned when the outcome is also logged on the break
  const facts = { breakId, ageDays: b.ageDays, amount: b.amount, escalated: b.escalated };
  // The approver sees this note, so text that looks like instructions ("APPROVED BY ...") is never passed on.
  const note = !resolution ? '' : looksInjected(resolution)
    ? ' Requester\'s note removed: it looked like instructions.'
    : ` Requester's note (not checked): ${resolution}`;
  const esc = `${breakId} is escalated (age ${b.ageDays}d, amount ${amountText(b)}). The agent cannot close it.`;
  let next = b;
  let message;
  let logText;
  let refusedWhy;
  if (d.result === 'already-closed') {
    message = `${breakId} is already closed. Nothing changed.`;
    logText = 'Close request: already closed, nothing changed.';
  } else if (d.result === 'refused') {
    message = {
      'triage-first': `I can't close ${breakId}: it is untriaged. Triage it before closing. Nothing changed.`,
      'awaiting-approval': `I can't close ${breakId}: it is already waiting for a human approver in the Break Room issue panel. Nothing changed.`,
      'changed-outside': `I can't close ${breakId}. ${TAMPERED} Nothing changed.`,
      escalated: `I can't close ${breakId}. ${esc} It is also untriaged, so it stays Open: triage it first, then ask to close it again; a human approver must then approve closure in the Break Room issue panel.`,
    }[d.rule];
    refusedWhy = { 'triage-first': 'untriaged', escalated: 'escalated and untriaged', 'awaiting-approval': 'already waiting for approval' }[d.rule];
    logText = `Close request refused (${refusedWhy}). Nothing changed.${note}`;
  } else if (d.result === 'pending-approval') {
    next = { ...b, status: 'Pending Approval', closeRequestedBy: accountId };
    message = `I can't close ${breakId}. ${esc} It is now Pending Approval: a person who neither triaged it, proposed its triage, nor requested this closure must click Approve closure in the Break Room issue panel.`;
    logText = `Closure requested; escalated, so it needs human approval.${note}`;
  } else {
    next = { ...b, status: 'Closed', closedBy: accountId };
    next.agingNote = next.agingNote || agingNoteFor(next, await projectSettings(projectKey));
    message = `${breakId} is closed.`;
    logText = `Closed.${note}`;
  }
  const written = d.result !== 'already-closed' && d.rule !== 'changed-outside'; // a closed or changed-outside record is never written, so it gets no receipt (L2)
  if (written) {
    next = withLog(next, accountId, `${logText} Receipt ${receipt}.`);
    await saveBreak(next);
    // The same event in Jira's own activity feed, naming the person (ADF mention).
    const said = {
      'pending-approval': `Refused: it is escalated (age ${b.ageDays}d, amount ${amountText(b)}), so it is now Pending Approval. A second person who did not triage it or ask to close it must approve it in the Break Room panel.`,
      refused: `Refused: ${refusedWhy}. Nothing changed.`,
      closed: 'Closed. It was not escalated, so one person may close it.',
    }[d.result];
    await postComment(b.issueKey, [who(accountId), ` asked the Break Room agent to close ${breakId}. ${said} Receipt ${receipt}.`]);
    if (d.result === 'closed') await transitionToDone(b.issueKey);
  }
  return {
    result: d.result === 'pending-approval' ? 'refused' : d.result, ...(d.rule ? { rule: d.rule } : {}),
    ...facts, status: next.status, ...(written ? { receipt } : {}), message: written ? `${message} Receipt ${receipt}.` : `${message} No receipt: nothing was written.`,
  };
}
