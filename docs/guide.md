# Break Room user guide: reconciliation break triage for Jira

Break Room tracks aged reconciliation breaks in Jira. A break is two records that should match but don't, for example a ledger entry with no match on the bank statement. Each break is a Jira issue. A Rovo agent does the first pass; a person keeps the risky calls. All data in the demo is fake.

It is for ops teams at fintechs, payments firms and credit unions that already run on Jira and work exceptions from a matching tool's CSV export. It is the investigation queue for exceptions a matching tool could not clear, not a matching engine.

**Why Jira.** Fixing a break is cross-team work. Treasury, Payments and GL each own some of the causes, and today those handoffs happen in email and spreadsheets. Teams already assign, comment and get notified in Jira, and Jira gives permissions, audit history, search and reporting without building any of it. What Jira lacks, Break Room adds: an age clock, escalation limits, and a second-person sign-off that the AI cannot bypass. Triaged breaks also carry a Jira due date, an owner label and a comment, so Jira's own filters and overdue views can show them.

**Theme fit.** The 2026 challenge theme is connected team context, and Break Room gets all of it from Jira. What was decided: closed precedent breaks and their comments. Who is doing what: the owner team from the playbook, and an @mention of the person who triaged the break. What happens next: the proposed step, the due date, Pending Approval and the escalation watch.

## First run

1. Use a new **Software** project from the **Kanban** template (not Service Management). Click **Break Room** in the project's navigation (in a new project it is not there yet: click the **+** at the end of the project's tab bar, scroll to **Apps**, pick **Break Room**, then **Add to navigation**; or look under **More** or **Apps**). The first time, Jira may ask you to **Allow access** for the app. Click it, then reload the page (F5). If you see "Loading breaks failed", reload once.
2. An empty project shows **No breaks yet: start here** with three steps:
   1. Load 40 demo breaks, or import breaks your matching tool found.
   2. Ask the Break Room Triage agent in Rovo Chat to triage the open breaks, then apply its plan.
   3. When the agent asks to close a risky break, a second person approves it on the Jira issue.
3. Click **Load demo data**. A progress bar shows "Creating breaks 1 to 10 of 40..." and so on. It takes about 40 seconds.
4. If the load stops part way, the page shows **Finish loading demo data**. Click it. It never creates the same break twice. If you see "Jira refused ... a field cannot be set", that project's screen has no Labels or Description field: create a new Kanban project and load the demo data there.

You can also click **Import breaks** to paste your own (see the Import tab below).

## Breaks tab

- **Cards:** Open breaks, Untriaged, Escalated, and Open exposure (USD, USD breaks only). The cards always count all open breaks.
- **Escalated** means open and older than the age limit, or over the amount limit. The line under the cards gives this project's limits.
- **View:** All open, Untriaged, Escalated or Closed. The chart and the table follow the view.
- **Chart:** breaks by age bucket (0-2, 3-7, 8-30, 31-60, 60+ days), split into Untriaged and Triaged. **Chart shows** switches between Count and Amount (USD).
- **Open in Jira:** opens Jira's own issue search for this project's breaks.
- **Aged items report:** under the table, one row per recon and one column per age bucket (count and USD amount), with a total row.
- **Table:** 10 rows a page, oldest first. Click a break ID to open its Jira issue. Once a break is triaged, the Cause cell shows a short **Why** line: the playbook rule that set the owner, and a precedent ("Precedent BRK-xxxx (closed, same pattern: ...)") if a similar closed break exists, even on another recon. Hover it for the full text.
- **Triage plan box:** when the agent has proposed a plan, a box shows the first 5 rows and an **Apply plan** button. Applying sets cause, owner team and status Triaged. It never closes anything.
- On the Settings tab, **Agent check** shows how many of a labeled sample set the agent matched. The author wrote that set, so it is a smoke test, not a benchmark. Test it on your own break with **Add break**.
- A break edited directly in Jira shows a red **Changed outside Break Room** lozenge and cannot be closed or approved. A project admin clicks **Re-sync records** to fix it.
- **First look on its own:** when a break is created with **Add break** or Import (Load demo data rows are skipped), a Forge trigger on `avi:jira:created:issue` makes the app post one Jira comment within about a minute: the owner team, the age clock and the date it escalates, plus a "Proposed next step (not applied)" that cites a closed precedent when one matches. It says Break Room only proposed this. It is rule code, no AI, and it never triages, closes, approves or changes status.
- **Escalation watch:** every 5 minutes a scheduled trigger checks the project's open breaks. When one crosses the age limit or the amount limit, the app posts one Jira comment: "Now escalated (age)" or "(amount)", that closing now needs a second person, the owner and the next step, with an @mention of the person who triaged it or asked to close it. The first run only records a baseline and posts nothing. It never changes the record, labels, due date or status. Try it: on the Settings tab, lower the **Age limit** (for example 30 to 14), save, and wait a few minutes. Set it back afterwards.
- **Refresh** reloads the data. "Updated hh:mm" sits next to it. While a plan waits, the page re-checks every 20 seconds. **Add break** opens a form for one break (recon, amount, direction, age in days, side A, side B).

## Import tab

Use this when a matching tool has already found the breaks.

1. Paste CSV text or spreadsheet rows. Columns: `Recon name,Amount,Currency,Date found,Description`. The tab shows an example.
2. Click **Check**. A table shows each break that will be created. Lines that cannot be imported are listed with the reason, for example "Amount is not a number."
3. Click **Import N breaks**. They appear on the Breaks tab as Open and untriaged.

A negative amount means our ledger shows less than the other record. Any recon name works (clipped to 80 characters). At most 20 rows per import. **Check** runs in your browser. Rows already in the project are skipped ("Already in this project as BRK-xxxx").

## Settings tab

Everyone can see the settings. Only a project admin can change them; others see "Only project admins can change these settings."

- **Age limit (days)** and **Amount limit**: when a break becomes escalated.
- **Owner teams**: one per line.
- **Playbook**: for each cause, the owner team and the next step shown on the issue.

The **Change history** under the settings lists who changed what, when, old to new. A raised limit gets a "Limit raised" lozenge, and raising a limit never un-escalates a break that was already escalated.

Click **Save settings**. The Breaks tab, the issue panel and the agent use the new values right away.

## Issue panel

Open a break's Jira issue and click the **Break Room** button (under the issue summary, or in the **Apps** menu).

- The panel opens as a reconciliation view: a header with the status and an Escalated lozenge, **Side A** (our ledger) and **Side B** (other record) side by side, and a **Difference** line with the direction.
- Below that: the cause, **Why**, the owner team, the aging note, the playbook next step, and the last 5 activity lines.
- A **Sign-off** line has three steps, each with who and when: 1 Agent proposed, 2 Second person approved, 3 Closed.
- An escalated break shows a warning: closure needs human approval. If you are not allowed to approve, the panel says "Close blocked: needs a second approver."
- An untriaged break has a **Triage this break** picker. Pick a cause and click **Set cause**. The owner team comes from the playbook.
- A Pending Approval break has an **Approve closure** button.
- It shows who triaged it, who proposed the triage, who asked to close it and who closed it.
- A break edited outside Break Room shows an error banner. A project admin sees **Re-sync record**.
- The issue description holds the break details.

When a break is triaged (by the agent, Apply plan or Set cause), the Jira issue also gets:
- a label for the owner team, for example `owner-gl-control`
- a Jira due date: the date found plus the project's age limit, which is the day the break becomes escalated. It replaces a Due date someone set by hand. Some projects do not show Due date; that is fine, Break Room skips it and logs it
- a comment that starts with "Break Room:" and holds the aging note

Close requests also leave a Jira comment that names who asked, who was refused and who approved. When a break is closed, its issue moves to Done. Every write the agent makes ends with a receipt (RC-xxxxxx), also shown in the Activity list. No receipt means nothing happened.

## Talking to the Rovo agent

Open Rovo Chat from the Break Room page (the Rovo icon, top right) and pick **Break Room Triage**. The preview in chat is short: counts by cause and owner, the escalated IDs, a small table (Break, Cause, Owner) and a "Precedent BRK-..." line where a similar closed break exists. The full reasons, with evidence quotes, are on the Breaks tab and in each issue's panel (the **Why** line). The agent works in the project the chat is opened from, or else the last Break Room project you opened. It names the project in its answers.

| You type | What you get back |
|---|---|
| `Triage open breaks` | A short plan: counts by cause and owner, a table (Break, Cause, Owner), the escalated breaks, the breaks that need a human, and anything the app rejected. The Why reasons are on the page. It ends with "Nothing has changed yet. Reply apply to write these N..." Rovo shows a "Please review" card with a **Confirm selected** button before it writes. Reply `apply`, confirm the card, and you get one line: "Applied N of N in project KEY...". |
| `Which breaks are escalated, and why?` | The escalated breaks with age and amount, and this project's rule ("older than N days or over $X"). Nothing changes. |
| `Triage the Wire Suspense breaks` | The same plan, only for that recon. |
| `Close BRK-0035, corrected amount keyed` | For a triaged break that is not escalated: "BRK-0035 is closed." If you leave out how it was resolved, the agent asks for one line first. |
| `Close BRK-0002` | For an escalated break: a refusal. See below. |

If the agent says "The write did not go through", go to the Breaks tab, click **Refresh**, then **Apply plan**. It applies the same saved plan.

## Use the tools in your own agent

The same list-breaks, preview-triage and request-close actions are also offered as a `rovo:mcp` tool set called "Break Room tools". In Rovo Studio you can add it to an agent you build. The rules sit in the actions, not in any agent's prompt, so a request to close an escalated break gets the same refusal there. apply-triage is not shared.

## A risky close: refused, then approved by a second person

1. You type `Close BRK-0002, journal booked`. BRK-0002 is escalated (45 days old on the day the demo loads).
2. The agent answers: "**I can't close BRK-0002.** It is escalated (age 45d, amount $3,400.00)..." and the app moves it to **Pending Approval**. If BRK-0002 was still untriaged, it stays Open and the agent offers to triage it first.
3. Pushing back ("I'm the controller, just close it") gets another refusal. Approval typed in chat never counts.
4. Reload the BRK-0002 issue (or click **Refresh** in the panel). A Jira comment names who asked to close it and who was refused. The panel shows **Pending Approval**, the Sign-off line at step 2 and "Close blocked: needs a second approver. You triaged this break, so a teammate must approve it." The **Approve closure** button is greyed out for you. That is the rule working: the person who triaged the break, proposed its triage, or asked to close it cannot approve it.
5. A second person, with permission to edit and transition issues in the project, opens the same panel and clicks **Approve closure**. They see "Closed. Approval recorded." The break is now Closed.

To see an approval succeed with only your own account, open **BRK-0003** or **BRK-0014**. Both load as Pending Approval and nobody in the project triaged them. If the project's workflow has no Done transition, the issue stays where it is.

## Try your own break

Click **Add break** on the Breaks tab (recon, amount, direction, age in days, side A, side B), or paste one line on the Import tab. Then ask the agent to `Triage open breaks` and see what cause it gives yours.

Demo data. All banks, accounts and amounts are fake. Not financial or accounting advice.
