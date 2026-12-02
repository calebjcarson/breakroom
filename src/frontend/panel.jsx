// src/frontend/panel.jsx
// Jira issue panel (p01 3C). Shows one break, its age, the playbook next step and the activity log.
// "Approve closure" is the human half of maker-checker: the server (approveClosure) decides,
// this panel only shows the answer.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Heading, Inline, Lozenge, LoadingButton, SectionMessage, Select, Spinner, Stack, Strong, Text, User, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { money, plain, AGE_LOOK, STATUS_LOOK, CAUSES, TAMPERED } from '../lib/break.js';

/** Error title: a missing Jira permission gets its own title so it never reads like a bug. */
const errTitle = (text) => (/permission/i.test(text || '') ? 'You need more Jira permission' : 'Something went wrong');
const CAUSE_OPTIONS = CAUSES.map((c) => ({ label: plain(c), value: c }));
// "2026-11-18T14:05:09.000Z" -> "2026-11-18 14:05 UTC"
const when = (iso) => `${String(iso).slice(0, 10)} ${String(iso).slice(11, 16)} UTC`;

// One small "Label: value" line.
const Field = ({ label, value }) => (
  <Text>
    <Strong>{`${label}: `}</Strong>
    {value === undefined || value === null || value === '' ? '-' : String(value)}
  </Text>
);

// "Label: <avatar and name>" for a person on the two-person rule.
const Person = ({ label, id }) => (id ? <Text><Strong>{`${label}: `}</Strong><User accountId={id} /></Text> : null);

const side = xcss({
  padding: 'space.150', flexGrow: '1', flexBasis: '0',
  borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'radius.small',
  backgroundColor: 'elevation.surface',
});

// One side of the compare box.
const Side = ({ title, text }) => (
  <Box xcss={side}>
    <Stack space="space.050">
      <Text size="small" color="color.text.subtle"><Strong>{title}</Strong></Text>
      <Text>{text || '-'}</Text>
    </Stack>
  </Box>
);

// One step of the sign-off line: lozenge (done = green, waiting = neutral, blocked = red), who, when.
const Step = ({ n, label, state, id, at }) => (
  <Stack space="space.050">
    <Lozenge appearance={{ done: 'success', todo: 'neutral', blocked: 'danger' }[state]}>{`${n}. ${label}`}</Lozenge>
    <Text size="small" color="color.text.subtle">
      {id ? <User accountId={id} /> : state === 'blocked' ? 'Needs a second person' : 'Waiting'}
      {at ? ` ${when(at)}` : ''}
    </Text>
  </Stack>
);

// Newest log line whose text starts with `start` (the record keeps who and when only in its log).
const logAt = (log, start) => (log || []).find((l) => String(l.text).startsWith(start))?.at;

const App = () => {
  const [data, setData] = useState(null); // whatever getIssueBreak / approveClosure returned
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null); // { look, text } after a button click
  const [cause, setCause] = useState(null); // Select option {label, value} for manual triage
  const [limits, setLimits] = useState(null); // this project's escalation limits (getSettings)

  useEffect(() => {
    invoke('getIssueBreak').then(setData).catch((e) => setData({ error: e.message }));
    invoke('getSettings').then((s) => !s?.error && setLimits(s)).catch(() => {}); // optional: the warning just drops the numbers
  }, []);

  // Shared by both buttons: call the resolver, show its answer, re-render with the fresh break.
  const act = async (fn, payload, okText, refusedTitle) => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await invoke(fn, payload);
      if (r.error) setNotice({ look: 'error', title: errTitle(r.error), text: r.error });
      else {
        if (r.break) setData(r); // fresh break from the server either way
        // A refusal (e.g. "You proposed the triage for this break...") is a rule, not a failure.
        setNotice(r.refused ? { look: 'information', title: refusedTitle, text: r.refused } : { look: 'success', text: okText });
      }
    } catch (e) {
      setNotice({ look: 'error', title: errTitle(e.message), text: e.message });
    }
    setBusy(false);
  };
  const approve = () => act('approveClosure', undefined, 'Closed. Approval recorded.', 'Close blocked: needs a second approver');
  const triage = () => act('setCause', { cause: cause.value }, 'Triaged. Owner team set from the playbook.', 'Not triaged');
  const resync = () => act('resync', undefined, 'Re-synced. The activity log says what was restored.', 'Not re-synced');
  // The panel loads once; a close asked for in Rovo Chat meanwhile shows only after this re-read (same resolver as on load).
  const refresh = () => act('getIssueBreak', undefined, 'Refreshed.', 'Not refreshed');

  if (!data) return <Spinner />;
  if (data.error) return <SectionMessage appearance="error" title={errTitle(data.error)}><Text>{data.error}</Text></SectionMessage>;
  if (!data.break) return <Text>This issue is not a Break Room break.</Text>;

  const b = data.break;
  const log = (b.log || []).slice(0, 5); // newest first already
  const closed = b.status === 'Closed';
  const pending = b.status === 'Pending Approval';
  const diff = Number.isFinite(Number(b.amount)) ? `${money(b.amount)} ${b.currency || ''}`.trim() : '-';
  const proposer = b.triageProposedBy || b.triagedBy;

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading size="small">{b.breakId}</Heading>
        <Lozenge appearance={STATUS_LOOK[b.status] || 'neutral'}>{b.status}</Lozenge>
        <Lozenge appearance={AGE_LOOK[b.ageBucket] || 'neutral'}>{`${b.ageDays}d`}</Lozenge>
        {b.escalated && <Lozenge appearance="danger" isBold>Escalated</Lozenge>}
        <LoadingButton isLoading={busy} onClick={refresh}>Refresh</LoadingButton>
      </Inline>
      <Text size="small" color="color.text.subtle">{`${b.reconName} · detected ${b.detectedDate}${b.escalated && limits ? ` · limit: older than ${limits.ageLimit} days or over ${Number(limits.amountLimit).toLocaleString('en-US')}` : ''}`}</Text>

      {b.tampered && (
        <SectionMessage appearance="error" title="This record was changed outside Break Room">
          <Stack space="space.100">
            <Text>{TAMPERED}</Text>
            {limits?.canEdit && <Box><LoadingButton isLoading={busy} onClick={resync}>Re-sync record</LoadingButton></Box>}
          </Stack>
        </SectionMessage>
      )}

      {notice && (
        <SectionMessage appearance={notice.look} title={notice.title}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}

      <Stack space="space.100">
        <Inline space="space.100" alignBlock="stretch">
          <Side title="Side A (our ledger)" text={b.sideA} />
          <Side title="Side B (other record)" text={b.sideB} />
        </Inline>
        <Text><Strong>{'Difference: '}</Strong>{`${diff} (${plain(b.direction) || 'direction not set'})`}</Text>
      </Stack>

      <Stack space="space.050">
        <Field label="Cause" value={plain(b.cause)} />
        {b.triageReason && <Field label="Why" value={b.triageReason} />}
        <Field label="Owner team" value={b.ownerTeam} />
        <Field label="Next step" value={data.nextStep || 'Triage this break first.'} />
        {b.agingNote && <Field label="Aging note" value={b.agingNote} />}
      </Stack>

      <Stack space="space.050">
        <Heading size="xsmall">Sign-off</Heading>
        <Inline space="space.150" shouldWrap>
          <Step n={1} label="Agent proposed" state={proposer || (b.cause && b.cause !== 'untriaged') || pending || closed ? 'done' : 'todo'} id={proposer} at={logAt(b.log, 'Triaged as')} />
          <Step n={2} label="Second person approved" state={closed ? 'done' : pending ? 'blocked' : 'todo'} id={closed ? b.closedBy : null} at={closed ? b.log?.[0]?.at : undefined} />
          <Step n={3} label="Closed" state={closed ? 'done' : 'todo'} id={closed ? b.closedBy : null} at={closed ? b.log?.[0]?.at : undefined} />
        </Inline>
        {b.closeRequestedBy && <Person label="Close requested by" id={b.closeRequestedBy} />}
      </Stack>

      {b.status === 'Open' && b.cause === 'untriaged' && (
        <Stack space="space.100">
          <Heading size="xsmall">Triage this break</Heading>
          <Select options={CAUSE_OPTIONS} value={cause} onChange={setCause} placeholder="Pick a cause" />
          <Box>
            <LoadingButton appearance="primary" isLoading={busy} isDisabled={!cause} onClick={triage}>
              Set cause
            </LoadingButton>
          </Box>
          <Text color="color.text.subtle">The owner team comes from the playbook.</Text>
        </Stack>
      )}

      {pending && (
        <Stack space="space.100">
          <Box>
            <LoadingButton appearance="primary" isLoading={busy} isDisabled={data.youTriaged} onClick={approve}>
              Approve closure
            </LoadingButton>
          </Box>
          {data.youTriaged && (
            <Text><Strong>Close blocked: needs a second approver.</Strong> You triaged this break, so a teammate must approve it.</Text>
          )}
        </Stack>
      )}

      {log.length > 0 && (
        <Stack space="space.050">
          <Heading size="xsmall">Activity</Heading>
          {/* Who did it is left out: the log stores raw accountIds. */}
          {log.map((l, i) => <Text key={`${l.at}-${i}`}>{`${when(l.at)} — ${l.text}`}</Text>)}
        </Stack>
      )}

      <Text size="small" color="color.text.subtlest">{data.disclaimer}</Text>
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
