// src/trigger.js
// Autonomous first look: when a Jira issue is created, and it is a Break Room break, the app posts one comment
// (owner, age clock, escalation, proposed next step) without being asked. Read-then-comment only: never triages,
// closes, approves or changes status. Runs on avi:jira:created:issue (scope read:jira-work, already held).
import { kvs } from '@forge/kvs';
import { getBreak, listBreaks, projectSettings, postComment, projectOfIssue } from './lib/store.js';
import { autoNoteLines } from './lib/break.js';

export async function onIssueCreated(event) {
  const { key, id, fields } = event?.issue || {};
  if (!key || !id) return;
  // Cheap skip for ordinary issues when the payload carries labels; if it doesn't, getBreak below decides.
  if (Array.isArray(fields?.labels) && !fields.labels.includes('breakroom')) return;
  const seen = `auto:${id}`;
  if (await kvs.get(seen)) return; // events can be delivered twice: one comment per break
  let b = await getBreak(key);
  // The control copy is written just after the issue exists, so a fresh break can look tampered for a moment: re-read once.
  if (b?.tampered) { await new Promise((r) => setTimeout(r, 4000)); b = await getBreak(key); }
  if (!b || b.status !== 'Open' || b.tampered) return;
  if (b.source === 'demo') return; // loaded sample data: no autonomous comment, only breaks a person adds or imports
  // Claim before the heavy read so two concurrent deliveries cannot both comment.
  try { await kvs.set(seen, new Date().toISOString(), { keyPolicy: 'FAIL_IF_EXISTS' }); } catch { return; }
  const project = projectOfIssue(key);
  const [all, settings] = await Promise.all([listBreaks(project), projectSettings(project)]);
  await postComment(key, [autoNoteLines(b, all.filter((x) => x.status === 'Closed' && !x.tampered), settings).join(' ')]);
  console.log(`trigger issue-created ${key} commented`);
}
