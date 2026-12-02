// src/watch.js
// Escalation watch: every five minutes (scheduledTrigger, no user context) the app looks for open breaks that just
// crossed their project's age or amount limit and posts one comment on each. Comment only: never writes the break
// record, labels, due date or status. Runs as the app with scopes already held (read/write:jira-work, storage:app).
import { kvs } from '@forge/kvs';
import { breakProjects, listBreaks, projectSettings, postComment, who } from './lib/store.js';
import { isOpen, escalationNoteLines } from './lib/break.js';

const MAX_PER_PROJECT = 10; // ponytail: at most 10 new comments per project per run; the rest follow next run only if still unclaimed

export async function onSchedule() {
  const projects = await breakProjects(); // at most 10 projects per run
  for (const p of projects) {
    try {
      const prev = await kvs.get(`watch:${p}`);
      const [all, settings] = await Promise.all([listBreaks(p), projectSettings(p)]);
      const open = all.filter((b) => isOpen(b) && !b.tampered);
      // Only a break seen calm on the previous run counts as "just crossed": the first run is a baseline, and a break
      // that was already escalated (or loaded that way) never gets a watch comment.
      const calm = new Set(prev?.calm || []);
      const fresh = open.filter((b) => b.escalated && calm.has(String(b.issueId))).slice(0, MAX_PER_PROJECT);
      let posted = 0;
      for (const b of fresh) {
        try { await kvs.set(`esc:${b.issueId}`, new Date().toISOString(), { keyPolicy: 'FAIL_IF_EXISTS' }); } catch { continue; } // duplicate run
        const person = b.triagedBy || b.closeRequestedBy;
        await postComment(b.issueKey, [escalationNoteLines(b, settings).join(' '), person ? who(person) : null]);
        posted += 1;
      }
      await kvs.set(`watch:${p}`, { calm: open.filter((b) => !b.escalated).map((b) => String(b.issueId)), at: new Date().toISOString() });
      console.log(`watch ${p}: ${open.length} open, ${posted} newly escalated`);
    } catch (e) {
      console.log(`watch ${p} failed: ${String(e.message).split(':')[0]}`);
    }
  }
  return { statusCode: 204 };
}
