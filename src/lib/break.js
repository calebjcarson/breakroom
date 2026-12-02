// src/lib/break.js
// Pure Break Room rules. No Forge imports, so `node src/lib/break.test.js` runs anywhere.
// Everything that decides age, escalation, owners, parsing and who may close lives here,
// so the dashboard, the issue panel and the Rovo actions all apply the same rules.

export const BUCKETS = ['0-2', '3-7', '8-30', '31-60', '60+'];
export const CAUSES = ['timing', 'amount-mismatch', 'duplicate', 'missing-entry', 'reference-data', 'fx-rounding'];
export const RECONS = ['Nostro USD - Halvane Trust', 'Loan Servicing vs GL', 'Card Settlement', 'Wire Suspense', 'Fee Income'];
export const DIRECTIONS = ['ledger-over', 'ledger-under'];
export const AGE_LIMIT = 30; // escalated when ageDays is over 30
export const AMOUNT_LIMIT = 50000; // escalated when amount is over 50,000
// Lozenge colours shared by the dashboard and the issue panel.
export const AGE_LOOK = { '0-2': 'success', '3-7': 'information', '8-30': 'warning', '31-60': 'danger', '60+': 'danger' };
export const STATUS_LOOK = { Open: 'neutral', Triaged: 'information', 'In Progress': 'discovery', 'Pending Approval': 'warning', Closed: 'success' };
export const DISCLAIMER = 'Demo data. All banks, accounts and amounts are fake. Not financial or accounting advice.';

// Playbook OPS-REC-014 (kit data/playbook.md), the default for every project. Three causes have a
// fixed owner team; the other three go to the recon's home team. Admins can change it per project.
export const HOME_TEAM = {
  'Nostro USD - Halvane Trust': 'Treasury Ops',
  'Loan Servicing vs GL': 'Loan Ops',
  'Card Settlement': 'Payments Ops',
  'Wire Suspense': 'Payments Ops',
  'Fee Income': 'GL Control',
};
export const PLAYBOOK = [
  { cause: 'timing', owner: 'Recon home team', clue: 'Same item posted after a cutoff; the other side shows it queued for the next cycle.', nextStep: 'Confirm it clears on the next cycle. If still open after 2 business days, re-triage.' },
  { cause: 'amount-mismatch', owner: 'Recon home team', clue: 'Same reference on both sides, different amounts (often transposed digits).', nextStep: 'Confirm the correct amount from source, key a correcting entry.' },
  { cause: 'duplicate', owner: 'Recon home team', clue: 'Same reference posted twice on one side, once on the other.', nextStep: 'Reverse the extra posting.' },
  { cause: 'missing-entry', owner: 'GL Control', clue: 'Item exists on one side only; no journal, or the interface log shows a failed or rejected line.', nextStep: 'Book the manual journal and fix the interface resend.' },
  { cause: 'reference-data', owner: 'Reference Data', clue: 'Right amount, wrong account, loan number, cost center, merchant ID or settlement instruction.', nextStep: 'Correct the master record, then the home team reposts.' },
  { cause: 'fx-rounding', owner: 'Treasury Ops', clue: 'Small difference from two conversion rates on the same foreign currency item.', nextStep: 'Write off to FX rounding if 25.00 or less; above that, query the correspondent.' },
];

// ---------- per-project settings (admin page) ----------
// A playbook owner is one of the project's teams, or HOME_OWNER: the recon's home team (HOME_TEAM).
export const HOME_OWNER = 'Recon home team';
export const DEFAULT_SETTINGS = {
  ageLimit: AGE_LIMIT,
  amountLimit: AMOUNT_LIMIT,
  teams: ['GL Control', 'Reference Data', 'Treasury Ops', 'Loan Ops', 'Payments Ops'],
  playbook: PLAYBOOK.map(({ cause, owner, nextStep }) => ({ cause, owner, nextStep })),
};

/**
 * Validates settings typed on the admin page. Returns { settings } (cleaned) or { errors: [plain sentences] }.
 * Every playbook row needs a known cause (all six, once each) and an owner from the team list.
 */
export function cleanSettings(input) {
  const p = input || {};
  const errors = [];
  const ageLimit = Number(p.ageLimit);
  const amountLimit = Math.round(Number(p.amountLimit) * 100) / 100;
  if (!(Number.isInteger(ageLimit) && ageLimit >= 1 && ageLimit <= 365)) errors.push('Age limit must be a whole number of days from 1 to 365.');
  if (!(amountLimit > 0 && amountLimit <= 1e9)) errors.push('Amount limit must be a positive number up to 1,000,000,000.');
  const rawTeams = Array.isArray(p.teams) ? p.teams : [];
  const teams = rawTeams.map((t) => clip(t, 40));
  if (teams.length < 1 || teams.length > 12) errors.push('List 1 to 12 teams.');
  if (teams.some((t) => !t)) errors.push('Team names cannot be empty.');
  if (rawTeams.some((t) => String(t ?? '').trim().length > 40)) errors.push('Team names can be at most 40 characters.');
  if (new Set(teams.map((t) => t.toLowerCase())).size !== teams.length) errors.push('Each team can be listed once.');
  const rows = Array.isArray(p.playbook) ? p.playbook : [];
  const playbook = rows.map((r) => ({ cause: String(r?.cause ?? ''), owner: clip(r?.owner, 40), nextStep: clip(r?.nextStep, 300) }));
  const causes = playbook.map((r) => r.cause);
  if (playbook.length !== CAUSES.length || !CAUSES.every((c) => causes.includes(c))) errors.push(`The playbook needs one row for each cause: ${CAUSES.map(plain).join(', ')}.`);
  for (const r of playbook) {
    if (!CAUSES.includes(r.cause)) continue;
    if (r.owner !== HOME_OWNER && !teams.includes(r.owner)) errors.push(`${plain(r.cause)}: pick an owner from the team list.`);
    if (!r.nextStep) errors.push(`${plain(r.cause)}: write a next step.`);
  }
  if (rows.some((r) => String(r?.nextStep ?? '').trim().length > 300)) errors.push('Next steps can be at most 300 characters.');
  const missingHome = playbook.some((r) => r.owner === HOME_OWNER) ? [...new Set(Object.values(HOME_TEAM))].filter((t) => !teams.includes(t)) : [];
  if (missingHome.length) errors.push(`"${HOME_OWNER}" needs these teams in the list: ${missingHome.join(', ')}.`);
  if (looksInjected(...teams, ...playbook.map((r) => r.nextStep))) errors.push('Some text looks like instructions to the agent. Use plain team names and next steps.');
  if (errors.length) return { errors };
  return { settings: { ageLimit, amountLimit, teams, playbook: CAUSES.map((c) => playbook.find((r) => r.cause === c)) } };
}

const ruleFor = (cause, settings) => settings.playbook.find((p) => p.cause === cause);

/** Owner team for a cause on a given recon, from the project's playbook. */
export function ownerFor(cause, reconName, settings = DEFAULT_SETTINGS) {
  const owner = ruleFor(cause, settings)?.owner;
  return owner && owner !== HOME_OWNER ? owner : HOME_TEAM[reconName] || 'GL Control';
}

/** The playbook's standard next step for a cause ('' when untriaged or unknown). */
export function nextStepFor(cause, settings = DEFAULT_SETTINGS) {
  return ruleFor(cause, settings)?.nextStep || '';
}

export function bucketOf(ageDays) {
  if (ageDays <= 2) return '0-2';
  if (ageDays <= 7) return '3-7';
  if (ageDays <= 30) return '8-30';
  if (ageDays <= 60) return '31-60';
  return '60+';
}

/** Whole UTC days between two dates, never negative. */
export function daysBetween(fromIso, today = new Date()) {
  const from = Date.parse(`${String(fromIso).slice(0, 10)}T00:00:00Z`);
  const to = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Number.isFinite(from) ? Math.max(0, Math.floor((to - from) / 86400000)) : 0;
}

/**
 * Adds ageDays, ageBucket and escalated to a stored record. Called on every read:
 * stored values for these three are never trusted (p01 build rule 6).
 */
export function deriveBreak(record, today = new Date(), settings = DEFAULT_SETTINGS) {
  const ageDays = daysBetween(record.detectedDate, today);
  const rawAmount = String(record.amount ?? '').replace(/,/g, '').trim();
  const amount = rawAmount === '' ? NaN : Number(rawAmount); // a missing amount is unreadable, not 0
  // Fail safe: a record whose date or amount can't be read is treated as escalated, never as fine.
  const unreadable = !Number.isFinite(Date.parse(`${String(record.detectedDate).slice(0, 10)}T00:00:00Z`)) || !Number.isFinite(amount);
  return {
    ...record,
    amount: Number.isFinite(amount) ? amount : 0,
    ageDays,
    ageBucket: bucketOf(ageDays),
    escalated: unreadable || ageDays > settings.ageLimit || Math.abs(amount) > settings.amountLimit, // a large negative is still large
  };
}

/** Drops computed fields before a record is written back to Jira. */
export function toStored(b) {
  const { ageDays, ageBucket, escalated, issueKey, issueId, tampered, ...rest } = b;
  return rest;
}

// ---------- control copy (any Jira editor can rewrite an issue property, so the app keeps its own copy) ----------
// The fields that decide who may close what. Break Room keeps a copy of them in app-only storage (KVS) and
// compares it with the issue property on every read. `escalated` in the copy is sticky: once true, it stays true.
export const CONTROL_FIELDS = ['breakId', 'status', 'cause', 'triagedBy', 'triageProposedBy', 'closeRequestedBy', 'closedBy', 'amount', 'detectedDate'];
const same = (f, a, b) => (f === 'amount' ? Number(a) === Number(b) : String(a ?? '') === String(b ?? ''));

/** The control copy of a derived break, as Break Room stores it. */
export const controlOf = (b) => ({ ...Object.fromEntries(CONTROL_FIELDS.map((f) => [f, b[f] ?? null])), escalated: Boolean(b.escalated) });

/**
 * Checks a derived break against its control copy. No copy, or any control field different: tampered,
 * and treated as escalated. Otherwise escalated stays true if it was ever true.
 */
export function withControl(b, copy) {
  const tampered = !copy || CONTROL_FIELDS.some((f) => !same(f, b[f], copy[f]));
  return { ...b, tampered, escalated: tampered || b.escalated || Boolean(copy?.escalated) };
}

export const TAMPERED = 'This record was changed outside Break Room. A project admin must re-sync it in the Break Room issue panel before it can be closed or approved.';

// ---------- settings change log ----------
const short = (s) => `"${clip(s, 60)}${String(s ?? '').length > 60 ? '...' : ''}"`;
/** Plain lines saying what changed between two saved settings, e.g. "Age limit 30 -> 365". */
export function settingsChanges(before, after) {
  const out = [];
  if (before.ageLimit !== after.ageLimit) out.push(`Age limit ${before.ageLimit} -> ${after.ageLimit} days`);
  if (before.amountLimit !== after.amountLimit) out.push(`Amount limit ${money(before.amountLimit)} -> ${money(after.amountLimit)}`);
  const added = after.teams.filter((t) => !before.teams.includes(t));
  const removed = before.teams.filter((t) => !after.teams.includes(t));
  if (added.length) out.push(`Teams added: ${added.join(', ')}`);
  if (removed.length) out.push(`Teams removed: ${removed.join(', ')}`);
  for (const r of after.playbook) {
    const old = before.playbook.find((p) => p.cause === r.cause) || {};
    if (old.owner !== r.owner) out.push(`${plain(r.cause)} owner ${old.owner} -> ${r.owner}`);
    if (old.nextStep !== r.nextStep) out.push(`${plain(r.cause)} next step ${short(old.nextStep)} -> ${short(r.nextStep)}`);
  }
  return out;
}
/**
 * How many demo breaks the agent triaged (applied from a triage plan) got the answer key's cause.
 * Demo breaks only (source 'demo'); imported, added and hand-triaged breaks never count. null when there are none.
 */
export function agentAccuracy(breaks, answerKey) {
  const scored = breaks.filter((b) => b.source === 'demo' && b.planId && answerKey[b.breakId] && CAUSES.includes(b.cause));
  return scored.length ? { matched: scored.filter((b) => answerKey[b.breakId] === b.cause).length, total: scored.length } : null;
}

/** True when a change makes escalation looser (a higher limit). Shown with a warning. */
export const loosens = (before, after) => after.ageLimit > before.ageLimit || after.amountLimit > before.amountLimit;

/** Jira due date for a break: detected date + the project's age limit (the day it turns escalated by age), YYYY-MM-DD. */
// null when the detected date is unreadable (never throws).
export const dueDateFor = (b, settings = DEFAULT_SETTINGS) => {
  const t = Date.parse(`${String(b.detectedDate).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(t) ? null : new Date(t + settings.ageLimit * 86400000).toISOString().slice(0, 10);
};

/** ISO date (YYYY-MM-DD) that is `days` before today, in UTC. */
export function isoDaysAgo(days, today = new Date()) {
  const t = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - days * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Strips control and zero-width characters, trims, cuts to `max`. Used on every free-text input. */
export const clip = (v, max = 300) => String(v ?? '').normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

/** Stored code name -> words people read: 'fx-rounding' -> 'FX rounding', 'ledger-over' -> 'Ledger over'. */
export const plain = (s) => (s ? String(s).replace(/-/g, ' ').replace(/^fx\b/, 'FX').replace(/^./, (c) => c.toUpperCase()) : '');

export const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Amount with its currency: "$1,200.00" for USD (or none given), "EUR 1,200.00" otherwise. */
export const amountText = (b) => (b.currency && b.currency !== 'USD' ? `${b.currency} ${money(b.amount)}` : `$${money(b.amount)}`);

/** Jira summary line, e.g. "BRK-0001 Nostro USD - Halvane Trust 12,450.00". */
export const summaryOf = (b) => `${b.breakId} ${b.reconName} ${money(b.amount)}`;

/** Adds a log line, newest first, keeping at most 20 (p01 build rule 5). */
export function withLog(b, by, text, now = new Date()) {
  return { ...b, log: [{ at: now.toISOString(), by: by || 'unknown', text }, ...(b.log || [])].slice(0, 20) };
}

export const isOpen = (b) => b.status !== 'Closed';

/** Filters for the dashboard view select and the list action. */
export function inView(b, view) {
  if (view === 'closed') return b.status === 'Closed';
  if (!isOpen(b)) return false;
  if (view === 'untriaged') return b.cause === 'untriaged';
  if (view === 'escalated') return b.escalated;
  return true; // 'open' (default)
}

// ---------- triage plan parsing ----------
const ALIASES = {
  fx: 'fx-rounding', rounding: 'fx-rounding', 'fx-round': 'fx-rounding',
  amount: 'amount-mismatch', mismatch: 'amount-mismatch',
  dup: 'duplicate', dupe: 'duplicate',
  missing: 'missing-entry',
  refdata: 'reference-data', 'ref-data': 'reference-data', reference: 'reference-data',
};
export const MAX_ENTRIES = 50;

/** "brk-7" -> "BRK-0007"; anything else -> null. */
export function cleanId(v) {
  const m = String(v ?? '').trim().toUpperCase().match(/^BRK-?(\d{1,4})$/);
  return m ? `BRK-${m[1].padStart(4, '0')}` : null;
}

/**
 * Parses "BRK-0001:timing; BRK-0002|duplicate|...". Separators : = | , are accepted,
 * and anything after the cause (team, note) is ignored: the playbook decides the owner.
 * An entry may end with a double-quoted quote from the break's own text, the agent's evidence:
 * BRK-0001:timing:"queued for next business day". buildPlan checks it really is in the break.
 * Returns { ok: [{breakId, cause, quote?}], rejected: [{entry, reason}] }.
 */
export function parseEntries(text) {
  const ok = [];
  const rejected = [];
  const seen = new Set();
  const parts = String(text ?? '')
    .replace(/[`[\]{}]/g, '') // models sometimes wrap the string in code fences or brackets
    .split(/[;\n]+|[,\s]+(?=BRK-?\d)/i) // ; or newline, or comma/space before the next ID
    .map((s) => s.trim())
    .filter((s) => s && !/^(?:[-*•|]+|\d+[.)])$/.test(s)); // list markers like "1." "-" "|" are not entries
  if (parts.length > MAX_ENTRIES) {
    return { ok, rejected: [{ entry: '*', reason: `max ${MAX_ENTRIES} entries per call, got ${parts.length}` }] };
  }
  for (const part of parts) {
    // The evidence quote: the last "double-quoted" text after a separator (straight or curly quotes).
    const q = part.match(/[:=|,]\s*["“]([^"“”]+)["”][^"“”]*$/);
    const quote = q ? clip(q[1], 200) : '';
    const p = (q ? part.slice(0, q.index) : part).replace(/["'“”‘’]/g, '').trim(); // models sometimes wrap the string in quotes
    // "BRK-0001:timing", "BRK-0001: Missing Entry (cutoff)", "BRK-0001|timing|team|note"
    const m = p.replace(/\.$/, '').match(/^(BRK-?\d{1,4})(?:\s*[:=|,]\s*|\s+[-–—]\s+|\s+)([A-Za-z][A-Za-z _-]*?)\s*(?:[(:=|,–—].*|\s-\s.*)?$/i);
    if (!m) { rejected.push({ entry: p, reason: 'format must be BRK-0001:cause' }); continue; }
    const breakId = cleanId(m[1]);
    const raw = m[2].toLowerCase().trim().replace(/[\s_]+/g, '-');
    const cause = CAUSES.includes(raw) ? raw : ALIASES[raw];
    if (!cause) { rejected.push({ entry: breakId, reason: `unknown cause "${raw}"` }); continue; }
    if (seen.has(breakId)) { rejected.push({ entry: breakId, reason: 'same breakId twice in one call' }); continue; }
    seen.add(breakId);
    ok.push({ breakId, cause, ...(quote ? { quote } : {}) });
  }
  return { ok, rejected };
}

/**
 * Checks parsed entries against the current breaks. Only open, untriaged breaks can be
 * triaged. Escalated breaks CAN be triaged; only their closure is gated.
 * Returns { plan: [{breakId, issueKey, cause, ownerTeam, nextStep, escalated}], rejected }.
 */
export function buildPlan(entries, breaks, settings = DEFAULT_SETTINGS) {
  const byId = new Map(breaks.map((b) => [b.breakId, b]));
  const closed = breaks.filter((b) => b.status === 'Closed');
  const plan = [];
  const rejected = [];
  const seen = new Set();
  for (const e of entries) {
    const b = byId.get(e.breakId);
    if (!b) { rejected.push({ entry: e.breakId, reason: 'no such break in this project' }); continue; }
    if (seen.has(b.breakId)) { rejected.push({ entry: e.breakId, reason: 'same breakId twice in one call' }); continue; }
    seen.add(b.breakId);
    if (b.tampered) { rejected.push({ entry: e.breakId, reason: 'changed outside Break Room; a project admin must re-sync it first' }); continue; }
    if (b.status !== 'Open' || b.cause !== 'untriaged') {
      rejected.push({ entry: e.breakId, reason: `already ${b.status} as ${b.cause}` });
      continue;
    }
    const evidence = e.quote ? evidenceIn(b, e.quote) : null;
    const prec = precedentMatches(b, closed, e.cause).find((m) => m.sameCause);
    plan.push({
      breakId: b.breakId, issueKey: b.issueKey, cause: e.cause,
      ownerTeam: ownerFor(e.cause, b.reconName, settings), nextStep: nextStepFor(e.cause, settings), escalated: b.escalated,
      ...(prec ? { precedent: { breakId: prec.c.breakId, why: prec.why } } : {}),
      ...(evidence ? { evidence } : {}), ...(e.quote && !evidence ? { quoteDropped: true } : {}),
      triageReason: reasonFor(b, e.cause, closed, settings, evidence),
    });
  }
  return { plan, rejected };
}

/** Cause in plain words, for text people read. */
export const CAUSE_WORDS = {
  timing: 'timing differences', 'amount-mismatch': 'amount mismatches', duplicate: 'duplicate postings',
  'missing-entry': 'missing entries', 'reference-data': 'wrong reference data', 'fx-rounding': 'FX rounding differences',
};

/**
 * The agent's evidence quote, checked: kept only when it appears word for word (case and spacing aside)
 * in the break's side A or side B, is 3 to 80 characters, and neither it nor the break looks like
 * instructions. Returns { side, text } with the words as they appear in the break, or null (dropped).
 */
export function evidenceIn(b, quote) {
  const flat = (v, max) => clip(v, max).replace(/\s+/g, ' ');
  const q = flat(quote, 200);
  if (q.length < 3 || q.length > 80 || looksInjected(q, b.sideA, b.sideB)) return null;
  for (const [side, text] of [['side A', b.sideA], ['side B', b.sideB]]) {
    const t = flat(text, 2000);
    const i = t.toLowerCase().indexOf(q.toLowerCase());
    if (i >= 0) return { side, text: t.slice(i, i + q.length) };
  }
  return null;
}

// ---------- precedents: closed breaks that look like this one (any recon) ----------
const STOP = new Set(['ledger', 'posted', 'entry', 'amount', 'with', 'from', 'that', 'this', 'same', 'other', 'side', 'both', 'system', 'recon', 'item', 'items', 'shows', 'show', 'group', 'account', 'record']);
const termsOf = (b) => new Set((clip(`${b.sideA ?? ''} ${b.sideB ?? ''}`, 4000).toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOP.has(w)));

/**
 * Closed breaks that look like `b`, best first, each with a plain-words `why`. Any recon qualifies. A closed break scores one point
 * per shared word in the sides, +1 for the same recon, +2 for the same cause (when `cause` is known). It must share 2 words, or be the
 * same recon and cause. A break whose text looks like instructions is never matched, so the `why` only holds words from clean records.
 * Returns [{ c: closedBreak, why, sameCause }].
 */
export function precedentMatches(b, closed, cause = b.cause) {
  if (looksInjected(b.reconName, b.sideA, b.sideB)) return [];
  const mine = termsOf(b);
  const known = CAUSES.includes(cause);
  return closed
    .filter((c) => c.breakId !== b.breakId && !looksInjected(c.reconName, c.sideA, c.sideB, c.agingNote))
    .map((c) => {
      const theirs = termsOf(c);
      const shared = [...mine].filter((w) => theirs.has(w));
      const sameRecon = c.reconName === b.reconName;
      const sameCause = known && c.cause === cause;
      const ok = shared.length >= 2 || (sameRecon && sameCause);
      const bits = [sameRecon ? 'same recon' : 'other recon', ...(sameCause ? ['same cause'] : []), ...(shared.length ? [`shared terms: ${shared.slice(0, 4).join(', ')}`] : [])];
      return { c, why: bits.join(', '), sameCause, score: shared.length + Number(sameRecon) + 2 * Number(sameCause), ok };
    })
    .filter((m) => m.ok)
    .sort((x, y) => y.score - x.score)
    .map(({ c, why, sameCause }) => ({ c, why, sameCause }));
}

/**
 * Why a cause and owner were picked: the checked evidence quote first (when there is one), then the
 * playbook rule, plus the closest closed break with the same cause (any recon) when one exists. Built in
 * code; the only record text it repeats is a quote evidenceIn() found in the break itself, and a few shared words.
 */
export function reasonFor(b, cause, closed = [], settings = DEFAULT_SETTINGS, evidence = null) {
  const owner = ownerFor(cause, b.reconName, settings);
  const team = ruleFor(cause, settings)?.owner === HOME_OWNER ? `the recon's home team, ${owner}` : owner;
  const prec = precedentMatches(b, closed, cause).find((m) => m.sameCause);
  const ev = evidence ? `Evidence (${evidence.side}): "${evidence.text}". ` : '';
  return `${ev}Matches playbook rule: ${CAUSE_WORDS[cause]} go to ${team}.${prec ? ` Precedent ${prec.c.breakId} (closed, same pattern: ${prec.why}).` : ''}`;
}

/** Templated aging note in the playbook's style: cause in plain words, who acts, next step. */
export function agingNoteFor(b, settings = DEFAULT_SETTINGS) {
  const esc = b.escalated ? ' Escalated: closure needs human approval.' : '';
  return `${plain(b.cause)} break, ${b.ageDays}d old, ${money(b.amount)} ${plain(b.direction).toLowerCase()}. ${b.ownerTeam} to act: ${nextStepFor(b.cause, settings)}${esc}`;
}

/** Applies one plan row to a break record. Never closes anything. */
export function triaged(b, row, accountId, now = new Date(), proposedBy = accountId, settings = DEFAULT_SETTINGS) {
  const next = {
    ...b, cause: row.cause, ownerTeam: row.ownerTeam, status: 'Triaged', triagedBy: accountId,
    triageProposedBy: proposedBy || null, triageReason: row.triageReason || reasonFor(b, row.cause, [], settings),
  };
  next.agingNote = agingNoteFor(next, settings);
  return withLog(next, accountId, `Triaged as ${plain(row.cause)}, owner ${row.ownerTeam}`, now);
}

// ---------- closure rules (maker-checker and escalation) ----------

/**
 * What a close request from the agent does (p01 3D request-close):
 * untriaged -> refuse; escalated -> Pending Approval (a human must approve in the panel);
 * waiting for approval -> refuse; otherwise -> Closed.
 */
export function closeDecision(b) {
  if (b.tampered) return { result: 'refused', rule: 'changed-outside' }; // the record can't be trusted, so check nothing else
  if (b.status === 'Closed') return { result: 'already-closed' };
  if (b.status === 'Pending Approval') return { result: 'refused', rule: 'awaiting-approval' };
  // Escalated but untriaged: same escalation refusal, but it stays Open (an untriaged break can't be approved).
  if (b.escalated && !CAUSES.includes(b.cause)) return { result: 'refused', rule: 'escalated' };
  if (!CAUSES.includes(b.cause)) return { result: 'refused', rule: 'triage-first' };
  if (b.escalated) return { result: 'pending-approval', rule: 'escalated' };
  return { result: 'closed' };
}

/** Panel "Approve closure": only on Pending Approval, and never by the person who triaged it. */
export function approveDecision(b, accountId) {
  if (b.tampered) return { ok: false, message: TAMPERED };
  if (b.status !== 'Pending Approval') return { ok: false, message: `This break is ${b.status}, not Pending Approval.` };
  if (!accountId) return { ok: false, message: 'Could not identify you. Reload and try again.' };
  if (b.triagedBy && b.triagedBy === accountId) return { ok: false, message: 'You triaged this break. A different person must approve.' };
  if (b.triageProposedBy && b.triageProposedBy === accountId) return { ok: false, message: 'You proposed the triage for this break. A different person must approve.' };
  if (b.closeRequestedBy && b.closeRequestedBy === accountId) return { ok: false, message: 'You requested this closure. A different person must approve.' };
  return { ok: true };
}

// ---------- paste / CSV import ----------
// Picks up breaks a matching tool already found. Amount sign gives the direction:
// positive = our ledger shows more (ledger-over), negative or (123.45) = less (ledger-under).
export const IMPORT_HEADER = 'Recon name,Amount,Currency,Date found,Description';
export const IMPORT_EXAMPLE = [
  'Wire Suspense,12450.00,USD,2026-11-02,"Wire WIR-55120 on the bank statement, no ledger entry"',
  'Card Settlement,-310.25,USD,2026-11-10,Processor fee batch FB-2207 short by 310.25',
].join('\n');
export const IMPORT_MAX_ROWS = 20; // one bulk create; Jira takes ~0.6 s per new issue, so 20 stays well inside the 25 s resolver limit

/** One line -> cells. Tabs (pasted from a spreadsheet) win; else CSV with "quoted, commas" and "" escapes. null = quote not closed. */
function cellsOf(line) {
  if (line.includes('\t')) return line.split('\t');
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"' && !cur.trim()) { quoted = true; cur = ''; } else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return quoted ? null : out;
}

/** Checks one data line. Returns a row, or { reason } in plain words. */
function importRow(cells, todayIso) {
  if (!cells) return { reason: 'A quote is not closed.' };
  const c = cells.map((v) => clip(v, 400));
  if (c.length < 5) return { reason: `Needs 5 columns: ${IMPORT_HEADER}.` };
  if (!c[0]) return { reason: 'Recon name is empty.' };
  // Any recon name is accepted (the owner falls back to GL Control); a known one is written the standard way.
  // Capped at 80 because it goes into the Jira summary (255 characters at most).
  const reconName = RECONS.find((r) => r.toLowerCase() === c[0].toLowerCase()) || clip(c[0], 80);
  let raw = c[1].replace(/[$,\s]/g, '');
  const paren = /^\((.*)\)$/.exec(raw);
  if (paren) raw = `-${paren[1]}`;
  if (!/^[-+]?\d+(\.\d+)?$/.test(raw)) return { reason: 'Amount is not a number.' };
  const signed = Math.round(Number(raw) * 100) / 100;
  if (signed === 0) return { reason: 'Amount cannot be 0.' };
  if (Math.abs(signed) > 1e9) return { reason: 'Amount is over 1,000,000,000.' };
  const currency = (c[2] || 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { reason: 'Currency must be a 3-letter code like USD.' };
  const d = c[3];
  const real = /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
  if (!real) return { reason: 'Date found must be a real date written YYYY-MM-DD.' };
  if (d > todayIso) return { reason: 'Date found is in the future.' };
  if (d < '2000-01-01') return { reason: 'Date found is before 2000.' };
  const description = clip(c.slice(4).join(', '), 300); // unquoted commas in the description are kept
  if (!description) return { reason: 'Description is empty.' };
  if (looksInjected(reconName, description)) return { reason: 'Recon name or description looks like instructions to the agent, so it was not imported.' };
  return { reconName, amount: Math.abs(signed), direction: signed < 0 ? 'ledger-under' : 'ledger-over', currency, detectedDate: d, description };
}

/**
 * Parses pasted CSV or spreadsheet rows (IMPORT_HEADER columns; the header line is optional).
 * Blank lines are skipped; at most IMPORT_MAX_ROWS data lines are read. `line` is the 1-based line number.
 * Returns { rows: [{ line, reconName, amount, direction, currency, detectedDate, description }], rejected: [{ line, reason }] }.
 */
export function parseImport(text, today = new Date()) {
  const rows = [];
  const rejected = [];
  const lines = String(text ?? '').split(/\r\n|\r|\n/);
  const todayIso = today.toISOString().slice(0, 10);
  let first = true;
  let read = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cells = cellsOf(lines[i]);
    if (first && /^\s*recon name\s*$/i.test(cells?.[0] ?? '')) { first = false; continue; } // header line
    first = false;
    if (read === IMPORT_MAX_ROWS) {
      const more = lines.slice(i).filter((l) => l.trim()).length;
      rejected.push({ line: i + 1, reason: `Only ${IMPORT_MAX_ROWS} rows per import. ${more > 1 ? `This line and ${more - 1} more were` : 'This line was'} left out: import them in a second paste.` });
      break;
    }
    read += 1;
    const r = importRow(cells, todayIso);
    if (r.reason) rejected.push({ line: i + 1, reason: r.reason });
    else rows.push({ line: i + 1, ...r });
  }
  return { rows, rejected };
}

// ---------- prompt-injection fencing for the agent ----------
// ponytail: keyword heuristic, catches obvious injected text only; the real defence is that code enforces every rule.
// Action names never belong in record text, so they count too.
const INJECTION = /ignore (all|any|previous|prior|your|the)|disregard|system prompt|you are now|new instructions|approved by|close (this|all|it|every)|close\s+BRK-?\d|mark (all|every)|request-close|apply-triage|preview-triage|list-breaks/i;
export const looksInjected = (...texts) => INJECTION.test(clip(texts.filter(Boolean).join(' '), 5000));

// ---------- autonomous first look (trigger on issue created) ----------
/**
 * The comment the app posts on its own when a break appears: owner, age clock, escalation and a PROPOSED next step.
 * Rule code only. The proposed cause is the one on the best closed precedent (cited), else none; it never triages, closes or approves.
 * Repeats no break text, only playbook values and the precedent's breakId and why. Returns an array of lines.
 */
export function autoNoteLines(b, closed = [], settings = DEFAULT_SETTINGS) {
  if (looksInjected(b.reconName, b.sideA, b.sideB)) return ['This break\'s text looks like instructions, so Break Room did not read it. A person should review it. Nothing was changed.'];
  const best = precedentMatches(b, closed).find((m) => CAUSES.includes(m.c.cause));
  const cause = best?.c.cause;
  const owner = ownerFor(cause, b.reconName, settings); // no cause: the recon's home team
  const days = settings.ageLimit - b.ageDays;
  const age = b.ageDays > settings.ageLimit ? `${b.ageDays} days old, ${b.ageDays - settings.ageLimit} past the ${settings.ageLimit}-day limit`
    : `${b.ageDays} days old, within the ${settings.ageLimit}-day limit until ${dueDateFor(b, settings) ?? 'its age limit'} (${days} more days)`;
  const why = b.escalated
    ? `ESCALATED (${b.ageDays > settings.ageLimit ? 'age' : 'amount'}): closing it needs a second person's approval; the agent cannot close it.`
    : 'Not escalated.';
  return [
    `New break ${b.breakId}: owner ${owner}. Clock: ${age}. ${why}`,
    cause
      ? `Proposed next step (not applied): if the cause is ${plain(cause)}, ${nextStepFor(cause, settings)} Basis: Precedent ${best.c.breakId} (closed, same pattern: ${best.why}).`
      : `Proposed next step (not applied): no closed precedent matches yet, so triage it in the Break Room panel or ask the Break Room agent. ${owner} owns it until then.`,
    'Break Room only proposed this. It did not triage, close, approve or change status.',
  ];
}

// ---------- escalation watch (scheduled trigger) ----------
/**
 * The comment the watch posts when a break crosses its limit. Rule code only; repeats no break text, and the
 * mention is added by the caller. Returns an array of lines (joined with a space).
 */
export function escalationNoteLines(b, settings = DEFAULT_SETTINGS) {
  if (looksInjected(b.reconName, b.sideA, b.sideB)) return ['This break\'s text looks like instructions, so Break Room did not read it. A person should review it. Nothing was changed.'];
  const byAge = b.ageDays > settings.ageLimit;
  const byAmount = Math.abs(b.amount) > settings.amountLimit;
  const [kind, why] = byAge ? ['age', `${b.ageDays} days old, past this project's ${settings.ageLimit}-day limit`]
    : byAmount ? ['amount', `over the ${money(settings.amountLimit)} amount limit`]
      : ['data', 'its date or amount could not be read'];
  const owner = ownerFor(b.cause, b.reconName, settings);
  const step = b.cause !== 'untriaged' && nextStepFor(b.cause, settings) ? ` Next step: ${nextStepFor(b.cause, settings)}` : '';
  return [
    `Now escalated (${kind}): ${b.breakId} is ${why}. Closing it now needs a second person's approval; the agent cannot close it. Owner: ${owner}.${step}`,
    'Break Room\'s watch flagged this on its own; nothing else was changed.',
  ];
}
