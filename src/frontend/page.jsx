// src/frontend/page.jsx
// Break Room project page: three UI Kit tabs. "Breaks" is the dashboard (p01 3A first run, 3B),
// "Import" pastes breaks found by a matching tool, "Settings" holds this project's limits, teams
// and playbook. UI Kit only, design tokens only (no hex), so it follows Jira's light/dark theme.
// All data comes from src/resolver.js; shared rules and words come from src/lib/break.js.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, CodeBlock, DynamicTable, Heading, HelperMessage, Inline, Label, Link, LoadingButton, Lozenge,
  Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle, ModalTransition, ProgressBar,
  SectionMessage, Select, Spinner, Stack, StackBarChart, Tab, TabList, TabPanel, Strong, Tabs, Text, TextArea, Textfield, Tooltip, User, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import {
  AGE_LOOK, BUCKETS, DIRECTIONS, DISCLAIMER, HOME_OWNER, IMPORT_EXAMPLE, IMPORT_HEADER, IMPORT_MAX_ROWS, RECONS, STATUS_LOOK,
  inView, isOpen, money, parseImport, plain,
} from '../lib/break.js';

const VIEWS = [
  { label: 'All open', value: 'open' },
  { label: 'Untriaged', value: 'untriaged' },
  { label: 'Escalated', value: 'escalated' },
  { label: 'Closed', value: 'closed' },
];
const TAB = { breaks: 0, import: 1, settings: 2 };

const card = xcss({
  padding: 'space.200',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.small',
  backgroundColor: 'elevation.surface',
  flexGrow: '1',
});
const statCard = xcss({
  paddingBlock: 'space.100',
  paddingInline: 'space.150',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.small',
  backgroundColor: 'elevation.surface',
  flexGrow: '1',
});
const pushRight = xcss({ marginInlineStart: 'auto' });
const selectBox = xcss({ width: '200px' });
const MEASURES = [{ label: 'Count', value: 'count' }, { label: 'Amount (USD)', value: 'amount' }];
const tabBody = xcss({ paddingBlock: 'space.200' });

const DEMO_TOTAL = 40;

// Select options are {label, value}.
const RECON_OPTS = RECONS.map((r) => ({ label: r, value: r }));
const DIRECTION_OPTS = DIRECTIONS.map((d) => ({ label: plain(d), value: d }));
const opt = (v) => (v ? { label: v, value: v } : null);

/** invoke() that never throws: a network failure comes back as { error } like a resolver error. */
const call = (name, payload) => invoke(name, payload).catch((e) => ({ error: e.message || String(e) }));
/** Error banner title: a missing Jira permission gets its own title so it never reads like a bug. */
const errTitle = (label, text) => (/permission/i.test(text || '') ? 'You need more Jira permission' : `${label} failed`);
/** This project's escalation rule in words, from its saved settings. */
const limitsText = (s) => (s && !s.error
  ? `older than ${s.ageLimit} days or over ${Number(s.amountLimit).toLocaleString('en-US')}`
  : "past this project's age or amount limit");

/** One stat card: small label over a big number. */
const Stat = ({ label, value }) => (
  <Box xcss={statCard}>
    <Inline space="space.100" alignBlock="center" spread="space-between">
      <Text size="small" color="color.text.subtle">{label}</Text>
      <Heading size="small">{String(value)}</Heading>
    </Inline>
  </Box>
);

/** Error / success banner. `items` is an optional list of extra lines (e.g. skipped reasons). */
const Notice = ({ notice }) => notice && (
  <SectionMessage appearance={notice.appearance} title={notice.title}>
    <Text>{notice.text}</Text>
    {notice.progress !== undefined && <ProgressBar value={notice.progress} ariaLabel="Demo data loading" />}
    {(notice.items || []).map((line) => <Text key={line}>{line}</Text>)}
  </SectionMessage>
);
const errorNotice = (label, text) => ({ appearance: 'error', title: errTitle(label, text), text });

const Disclaimer = ({ text }) => <Text size="small" color="color.text.subtlest">{text || DISCLAIMER}</Text>;

/** Chart rows: every bucket in order, split Untriaged vs Triaged, zero rows kept so all 5 bars show. */
const isUsd = (b) => (b.currency || 'USD') === 'USD';
// measure 'count' = number of breaks; 'amount' = USD total (other currencies are not added up).
const chartData = (shown, measure = 'count') => BUCKETS.flatMap((bucket) => ['Untriaged', 'Triaged'].map((group) => {
  const rows = shown.filter((b) => b.ageBucket === bucket && (b.cause === 'untriaged') === (group === 'Untriaged'));
  return { bucket, group, count: measure === 'amount' ? rows.filter(isUsd).reduce((t, b) => t + Math.abs(b.amount), 0) : rows.length };
}));

// Aged items report: one row per recon, one column per age bucket (count · USD amount), plus a total row.
const AGED_HEAD = { cells: [{ key: 'recon', content: 'Recon' }, ...BUCKETS.map((x) => ({ key: x, content: `${x} days` })), { key: 'total', content: 'Total' }] };
const agedCell = (rows) => (rows.length ? `${rows.length} · ${money(rows.filter(isUsd).reduce((t, b) => t + Math.abs(b.amount), 0))}` : '-');
const agedRows = (open) => {
  const line = (name, rows, bold) => ({
    key: name,
    cells: [name, ...BUCKETS.map((x) => agedCell(rows.filter((b) => b.ageBucket === x))), agedCell(rows)]
      .map((c, i) => ({ key: `${name}-${i}`, content: bold ? <Strong>{c}</Strong> : c })),
  });
  const names = [...new Set([...RECONS, ...open.map((b) => b.reconName)])].filter((n) => open.some((b) => b.reconName === n));
  return [...names.map((n) => line(n, open.filter((b) => b.reconName === n))), line('Total', open, true)];
};

// Table columns. Each cell's `key` is its sort value (DynamicTable sorts on it).
const HEAD = {
  cells: [
    ['break', 'Break'], ['recon', 'Recon'], ['age', 'Age'], ['amount', 'Amount'], ['direction', 'Direction'],
    ['cause', 'Cause'], ['owner', 'Owner team'], ['status', 'Status'], ['escalated', 'Escalated'],
  ].map(([key, content]) => ({ key, content, isSortable: true })),
};
// Cause cell: the label, plus the agent's reason (2 lines max, full text on hover) when there is one.
const causeCell = (b) => (b.triageReason ? (
  <Stack space="space.025">
    <Text>{plain(b.cause)}</Text>
    <Tooltip content={b.triageReason}>
      <Text size="small" color="color.text.subtlest" maxLines={2}>{`Why: ${b.triageReason}`}</Text>
    </Tooltip>
  </Stack>
) : plain(b.cause));
const toRow = (b) => ({
  key: b.issueKey || b.breakId,
  cells: [
    { key: b.breakId, content: <Link href={`/browse/${b.issueKey}`}>{b.breakId}</Link> },
    { key: b.reconName, content: b.reconName },
    { key: b.ageDays, content: <Lozenge appearance={AGE_LOOK[b.ageBucket] || 'neutral'}>{`${b.ageDays}d`}</Lozenge> },
    { key: b.amount, content: `${money(b.amount)} ${b.currency || ''}` },
    { key: b.direction || '', content: plain(b.direction) },
    { key: b.cause || '', content: causeCell(b) },
    { key: b.ownerTeam || '', content: b.ownerTeam || '' },
    {
      key: b.tampered ? 'zz' : b.status,
      content: b.tampered
        ? <Lozenge appearance="danger">Changed outside Break Room</Lozenge>
        : <Lozenge appearance={STATUS_LOOK[b.status] || 'neutral'}>{b.status}</Lozenge>,
    },
    { key: b.escalated ? 1 : 0, content: b.escalated ? <Lozenge appearance="danger">Escalated</Lozenge> : '' },
  ],
});

/** Label + control + optional helper line. `id` links the label to the input. */
const Field = ({ id, label, help, children }) => (
  <Stack space="space.050">
    <Label labelFor={id}>{label}</Label>
    {children}
    {help && <HelperMessage>{help}</HelperMessage>}
  </Stack>
);

/** "Add break" modal (p01 Should 3). The resolver validates every field; errors show in the modal. */
const AddBreak = ({ onClose, onAdded, settings }) => {
  const [f, setF] = useState({ recon: null, amount: '', direction: null, ageDays: '0', sideA: '', sideB: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const set = (k) => (v) => setF((old) => ({ ...old, [k]: v }));
  const typed = (k) => (e) => set(k)(e.target.value); // Textfield/TextArea pass an event

  const submit = async () => {
    setSaving(true);
    setError(null);
    const r = await call('addBreak', {
      reconName: f.recon?.value, amount: f.amount, direction: f.direction?.value,
      ageDays: f.ageDays, sideA: f.sideA, sideB: f.sideB,
    });
    setSaving(false);
    if (r.error) return setError(r.error);
    onAdded(r);
  };

  return (
    <Modal onClose={onClose}>
      <ModalHeader><ModalTitle>Add break</ModalTitle></ModalHeader>
      <ModalBody>
        <Stack space="space.100">
          {error && <SectionMessage appearance="error" title={errTitle('Add break', error)}><Text>{error}</Text></SectionMessage>}
          <Field id="recon" label="Recon"><Select id="recon" options={RECON_OPTS} value={f.recon} onChange={set('recon')} /></Field>
          <Field id="amount" label="Amount"><Textfield id="amount" type="number" defaultValue={f.amount} onChange={typed('amount')} /></Field>
          <Field id="direction" label="Direction"><Select id="direction" options={DIRECTION_OPTS} value={f.direction} onChange={set('direction')} /></Field>
          <Field id="age" label="Age in days" help={`Breaks ${limitsText(settings)} are escalated.`}>
            <Textfield id="age" type="number" defaultValue={f.ageDays} onChange={typed('ageDays')} />
          </Field>
          <Field id="sideA" label="Side A (our ledger)"><TextArea id="sideA" defaultValue={f.sideA} onChange={typed('sideA')} /></Field>
          <Field id="sideB" label="Side B (other record)"><TextArea id="sideB" defaultValue={f.sideB} onChange={typed('sideB')} /></Field>
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
        <LoadingButton appearance="primary" isLoading={saving} onClick={submit}>Add break</LoadingButton>
      </ModalFooter>
    </Modal>
  );
};

/** First run: no breaks yet. Three steps, and the two ways to get breaks in. */
const FirstRun = ({ busy, onLoadDemo, onImport }) => (
  <Box xcss={card}>
    <Stack space="space.150">
      <Heading size="medium">No breaks yet: start here</Heading>
      <Text>1. Load 40 demo breaks (about 40 seconds), or import breaks your matching tool found.</Text>
      <Text>2. Ask the Break Room Triage agent in Rovo chat to triage the open breaks, then apply its plan here.</Text>
      <Text>3. When the agent asks to close a break, a second person approves it on the Jira issue.</Text>
      <Inline space="space.100">
        <LoadingButton appearance="primary" isLoading={busy === 'load'} onClick={onLoadDemo}>Load demo data</LoadingButton>
        <Button onClick={onImport}>Import breaks</Button>
      </Inline>
    </Stack>
  </Box>
);

// ---------- Import tab ----------
// Check runs parseImport here in the browser and writes nothing; Import (importBreaks) checks again and creates the rows.
const IMPORT_HEAD = {
  cells: [['line', 'Line'], ['recon', 'Recon'], ['amount', 'Amount'], ['direction', 'Direction'], ['date', 'Date found'], ['description', 'Description']]
    .map(([key, content]) => ({ key, content })),
};
// Row shape from parseImport in break.js: { line, reconName, amount, direction, currency, detectedDate, description }.
const importRow = (r) => ({
  key: String(r.line),
  cells: [
    { content: String(r.line) },
    { content: r.reconName },
    { content: `${money(r.amount)} ${r.currency || ''}` },
    { content: plain(r.direction) },
    { content: r.detectedDate },
    { content: r.description },
  ],
});

const ImportTab = ({ onImported }) => {
  const [text, setText] = useState('');
  const [boxKey, setBoxKey] = useState(0); // remounts the uncontrolled TextArea to clear it
  const [check, setCheck] = useState(null); // parseImport answer for the current text
  const [busy, setBusy] = useState(null); // 'import' while it runs
  const [notice, setNotice] = useState(null);

  const doCheck = () => {
    setNotice(null);
    setCheck(parseImport(text));
  };
  const doImport = async () => {
    setBusy('import');
    const r = await call('importBreaks', { text });
    setBusy(null);
    if (r.error) return setNotice(errorNotice('Import', r.error));
    setCheck(null);
    setText('');
    setBoxKey((x) => x + 1);
    setNotice({
      appearance: r.rejected?.length ? 'warning' : 'success',
      title: `Imported ${r.created} ${r.created === 1 ? 'break' : 'breaks'}`,
      text: 'They are on the Breaks tab now, untriaged. Ask the Break Room Triage agent to triage them.',
      items: (r.rejected || []).map((x) => `Line ${x.line} not imported: ${x.reason}`),
    });
    onImported();
  };

  const rows = check?.rows || [];
  return (
    <Stack space="space.200">
      <Text>Break Room picks up after a matching tool has found the breaks. Paste them here and each one becomes a Jira issue in this project.</Text>
      <Stack space="space.050">
        <Heading size="xsmall">Columns, in this order</Heading>
        <CodeBlock language="text" showLineNumbers={false} shouldWrapLongLines text={IMPORT_HEADER} />
        <Heading size="xsmall">Example</Heading>
        <CodeBlock language="text" showLineNumbers={false} shouldWrapLongLines text={IMPORT_EXAMPLE} />
      </Stack>
      <Field id="importText" label="Breaks to import" help={`Paste CSV text or rows copied from a spreadsheet, up to ${IMPORT_MAX_ROWS} at a time. The header line is optional. A negative amount means our ledger shows less.`}>
        <TextArea
          key={`import-${boxKey}`}
          id="importText"
          isMonospaced
          minimumRows={8}
          maxLength={200000}
          defaultValue={text}
          onChange={(e) => { const v = e.target.value; setText(v); setCheck(null); }}
        />
      </Field>
      <Notice notice={notice} />
      <Inline space="space.100">
        <Button isDisabled={!text.trim() || busy === 'import'} onClick={doCheck}>Check</Button>
        {check && (
          <LoadingButton appearance="primary" isLoading={busy === 'import'} isDisabled={!rows.length} onClick={doImport}>
            {`Import ${rows.length} ${rows.length === 1 ? 'break' : 'breaks'}`}
          </LoadingButton>
        )}
      </Inline>
      {check && (
        <Stack space="space.100">
          <DynamicTable
            caption={`${rows.length} ${rows.length === 1 ? 'break' : 'breaks'} will be created. Nothing is saved until you click Import.`}
            head={IMPORT_HEAD}
            rows={rows.map(importRow)}
            rowsPerPage={10}
            emptyView="No line can be imported. See the reasons below."
          />
          {check.rejected?.length > 0 && (
            <SectionMessage appearance="warning" title={`${check.rejected.length} ${check.rejected.length === 1 ? 'line' : 'lines'} will be skipped`}>
              {check.rejected.map((x) => <Text key={`${x.line}-${x.reason}`}>{`Line ${x.line}: ${x.reason}`}</Text>)}
            </SectionMessage>
          )}
        </Stack>
      )}
    </Stack>
  );
};

// ---------- Settings tab ----------
const SettingsTab = ({ settings, onSaved, accuracy }) => {
  // Form copy of the saved settings; numbers stay strings while typing.
  const fromSaved = (s) => ({
    ageLimit: String(s.ageLimit ?? ''),
    amountLimit: String(s.amountLimit ?? ''),
    teams: (s.teams || []).join('\n'),
    playbook: s.playbook || [],
  });
  const [f, setF] = useState(() => fromSaved(settings));
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(null);
  const [ver, setVer] = useState(0); // remounts uncontrolled inputs when saved settings change
  useEffect(() => { setF(fromSaved(settings)); setVer((x) => x + 1); }, [settings]);

  const ro = !settings.canEdit;
  const teams = f.teams.split('\n').map((t) => t.trim()).filter(Boolean);
  // Owner choices: the recon's home team, the team list, plus any saved owner not in it so the current value still shows.
  const teamOpts = [...new Set([HOME_OWNER, ...teams, ...f.playbook.map((p) => p.owner).filter(Boolean)])].map(opt);
  const setRow = (i, k, v) => setF((old) => ({ ...old, playbook: old.playbook.map((p, j) => (j === i ? { ...p, [k]: v } : p)) }));

  const save = async () => {
    setSaving(true);
    setNotice(null);
    const r = await call('saveSettings', {
      ageLimit: Number(f.ageLimit), amountLimit: Number(f.amountLimit), teams, playbook: f.playbook,
    });
    setSaving(false);
    if (r.error) return setNotice(errorNotice('Save settings', r.error));
    setNotice({ appearance: 'success', title: 'Settings saved', text: 'The Breaks tab and the agent now use these settings.' });
    onSaved(r.settings);
  };

  return (
    <Stack space="space.200">
      {ro && (
        <SectionMessage appearance="information">
          <Text>Only project admins can change these settings. You can see what this project uses.</Text>
        </SectionMessage>
      )}
      {accuracy && (
        <Stack space="space.050">
          <Heading size="small">Agent check</Heading>
          <Text>{`Labeled sample set (written by the author): agent matched ${accuracy.matched} of ${accuracy.total}.`}</Text>
          <Text size="small" color="color.text.subtle">Test it on your own break with Add break.</Text>
        </Stack>
      )}
      <Heading size="small">Escalation limits</Heading>
      <Inline space="space.200" shouldWrap>
        <Field id="ageLimit" label="Age limit (days)" help="Open breaks older than this are escalated and need a person to approve closing them.">
          <Textfield key={`age-${ver}`} id="ageLimit" type="number" min={1} defaultValue={f.ageLimit} isReadOnly={ro} onChange={(e) => { const v = e.target.value; setF((old) => ({ ...old, ageLimit: v })); }} />
        </Field>
        <Field id="amountLimit" label="Amount limit" help="Breaks over this amount are escalated, whatever their age.">
          <Textfield key={`amt-${ver}`} id="amountLimit" type="number" min={0} defaultValue={f.amountLimit} isReadOnly={ro} onChange={(e) => { const v = e.target.value; setF((old) => ({ ...old, amountLimit: v })); }} />
        </Field>
      </Inline>

      <Heading size="small">Teams</Heading>
      <Field id="teams" label="Owner teams" help="One team per line. These are the teams you can pick as owners in the playbook below.">
        <TextArea key={`teams-${ver}`} id="teams" minimumRows={4} defaultValue={f.teams} isReadOnly={ro} onChange={(e) => { const v = e.target.value; setF((old) => ({ ...old, teams: v })); }} />
      </Field>

      <Heading size="small">Playbook</Heading>
      <Text color="color.text.subtle">For each cause: the team that owns the break once it is triaged, and the next step shown on the issue.</Text>
      {f.playbook.map((p, i) => (
        <Box key={p.cause} xcss={card}>
          <Stack space="space.100">
            <Heading size="xsmall">{plain(p.cause)}</Heading>
            <Field id={`owner-${p.cause}`} label="Owner team" help="Triage sets this team as the owner.">
              <Select id={`owner-${p.cause}`} options={teamOpts} value={opt(p.owner)} isDisabled={ro} onChange={(o) => setRow(i, 'owner', o?.value || '')} />
            </Field>
            <Field id={`step-${p.cause}`} label="Next step" help="Shown on the Jira issue and in the agent's plan.">
              <Textfield key={`step-${p.cause}-${ver}`} id={`step-${p.cause}`} defaultValue={p.nextStep || ''} isReadOnly={ro} onChange={(e) => setRow(i, 'nextStep', e.target.value)} />
            </Field>
          </Stack>
        </Box>
      ))}

      <Notice notice={notice} />
      {!ro && (
        <Inline>
          <LoadingButton appearance="primary" isLoading={saving} onClick={save}>Save settings</LoadingButton>
        </Inline>
      )}

      <Heading size="small">Change history</Heading>
      <Text color="color.text.subtle">Every saved change, newest first. Raising a limit never un-escalates a break that was already escalated.</Text>
      {(settings.log || []).length === 0 && <Text>No changes yet. This project uses the settings shown above.</Text>}
      {(settings.log || []).map((e) => (
        <Box key={e.at} xcss={card}>
          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>
                {`${String(e.at).slice(0, 16).replace('T', ' ')} UTC, by `}
                {e.by ? <User accountId={e.by} /> : 'unknown'}
              </Text>
              {e.loosened && <Lozenge appearance="warning">Limit raised</Lozenge>}
            </Inline>
            {e.changes.map((c) => <Text key={c} size="small">{c}</Text>)}
          </Stack>
        </Box>
      ))}
    </Stack>
  );
};

// ---------- Page ----------
const App = () => {
  const [data, setData] = useState(null); // dashboard payload from the resolver
  const [settings, setSettings] = useState(null); // getSettings payload (limits, teams, playbook, canEdit)
  const [tab, setTab] = useState(TAB.breaks);
  const [view, setView] = useState(VIEWS[0]); // Select wants the whole {label, value} option
  const [busy, setBusy] = useState(null); // 'load' | 'apply' | 'refresh' while a call runs
  const [notice, setNotice] = useState(null); // banner shown above the dashboard
  const [adding, setAdding] = useState(false); // "Add break" modal open
  const [updated, setUpdated] = useState(null); // when the Breaks tab data last arrived

  useEffect(() => {
    call('getBreaks').then(setData);
    call('getSettings').then(setSettings);
  }, []);
  useEffect(() => { if (data && !data.error) setUpdated(new Date()); }, [data]);

  // While a triage plan waits, the agent may apply it from Rovo chat: quietly re-check every 20 s,
  // at most 15 times (5 minutes). Stops as soon as the plan is applied or the page closes.
  const waitingPlan = data?.plan?.planId;
  useEffect(() => {
    if (!waitingPlan) return undefined;
    let n = 0;
    const timer = setInterval(() => {
      n += 1;
      if (n > 15) clearInterval(timer);
      // Ignore a poll answer that lands after the plan was applied (it read the plan before that).
      else call('getBreaks').then((r) => !r.error && setData((cur) => (cur?.plan?.planId === waitingPlan ? r : cur)));
    }, 20000);
    return () => clearInterval(timer);
  }, [waitingPlan]);

  // Runs a resolver call with a busy flag. On error shows the text and keeps the current screen.
  const run = async (flag, label, name, payload, onOk) => {
    setBusy(flag);
    const r = await call(name, payload);
    setBusy(null);
    if (r.error) return setNotice(errorNotice(label, r.error));
    setData(r);
    setNotice(onOk ? onOk(r) : null);
  };

  // Jira takes about 0.6 s per created issue, so the 40 breaks load in parts of 10 (about 7 s
  // each), each call well inside the 25 s resolver limit. The server says `next` until done.
  // The banner names the part in flight so the ~40 s load never looks frozen.
  const loadDemo = async () => {
    setBusy('load');
    let r = { next: true, created: data?.breaks?.length || 0 }; // a resumed load starts where it stopped
    while (r.next && !r.error) {
      const done = r.created || 0;
      setNotice({
        appearance: 'information',
        title: 'Loading demo data (about 40 seconds)',
        text: `Creating breaks ${Math.min(done + 1, DEMO_TOTAL)} to ${Math.min(done + 10, DEMO_TOTAL)} of ${DEMO_TOTAL}...`,
        progress: done / DEMO_TOTAL,
      });
      r = await call('loadDemo');
    }
    setBusy(null);
    if (r.error) return setNotice(errorNotice('Demo data load', r.error));
    setData(r);
    setNotice(null);
  };
  const refresh = () => run('refresh', 'Refresh', 'getBreaks');
  const resync = () => run('resync', 'Re-sync', 'resync', undefined, (r) => ({ appearance: 'success', text: `Re-synced ${r.resynced} ${r.resynced === 1 ? 'break' : 'breaks'}. Each one's activity log says what was restored.` }));
  const applyPlan = () => run('apply', 'Apply plan', 'applyPlan', { planId: data.plan.planId }, ({ result }) => ({
    appearance: result.failed.length ? 'warning' : 'success',
    title: `Applied ${result.applied} of ${data.plan.count} proposed breaks${result.skipped.length ? `. Skipped ${result.skipped.length}` : ''}${result.failed.length ? `. Failed ${result.failed.length}` : ''}.`,
    text: 'Applied breaks are now Triaged with a cause and owner team.',
    items: [...result.skipped.map((s) => `Skipped ${s.entry}: ${s.reason}`), ...result.failed.map((f) => `Failed ${f.entry}: ${f.reason}`)],
  }));
  // After an import or a settings save, reload the Breaks tab quietly (escalation may have changed).
  const reload = () => call('getBreaks').then((r) => (r.error ? setNotice(errorNotice('Refresh', r.error)) : setData(r)));
  const saved = (s) => { setSettings({ ...settings, ...s }); reload(); };

  if (!data) return <Spinner label="Loading breaks" />;
  if (data.error) {
    return <SectionMessage appearance="error" title={errTitle('Loading breaks', data.error)}><Text>{data.error}</Text></SectionMessage>;
  }

  return (
    <Stack space="space.200">
      <Disclaimer text={data.disclaimer} />
      <Tabs id="breakroom-tabs" selected={tab} onChange={setTab}>
        <TabList>
          <Tab>Breaks</Tab>
          <Tab>Import</Tab>
          <Tab>Settings</Tab>
        </TabList>
        <TabPanel>
          <Box xcss={tabBody}>
            <BreaksTab
              data={data} setData={setData} settings={settings} view={view} setView={setView} busy={busy}
              notice={notice} setNotice={setNotice} adding={adding} setAdding={setAdding}
              loadDemo={loadDemo} refresh={refresh} applyPlan={applyPlan} goImport={() => setTab(TAB.import)} updated={updated} resync={resync}
            />
          </Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={tabBody}><ImportTab onImported={reload} /></Box>
        </TabPanel>
        <TabPanel>
          <Box xcss={tabBody}>
            {!settings && <Spinner label="Loading settings" />}
            {settings?.error && (
              <SectionMessage appearance="error" title={errTitle('Loading settings', settings.error)}><Text>{settings.error}</Text></SectionMessage>
            )}
            {settings && !settings.error && <SettingsTab settings={settings} onSaved={saved} accuracy={data.accuracy} />}
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

/** The dashboard (Breaks tab): first-run steps when empty, otherwise plan, stats, chart and table. */
const BreaksTab = ({
  data, setData, settings, view, setView, busy, notice, setNotice, adding, setAdding, loadDemo, refresh, applyPlan, goImport, updated, resync,
}) => {
  const [measure, setMeasure] = useState('count'); // aging chart: 'count' | 'amount'
  // A demo load that stopped part way (error or timeout) can be finished; it never duplicates.
  const finishLoad = data.demoIncomplete && data.breaks.length > 0 && (
    <SectionMessage appearance="warning" title="Demo data is only partly loaded">
      <Stack space="space.100">
        <Text>{`${data.breaks.length} of ${DEMO_TOTAL} demo breaks exist. Finish loading to create the rest.`}</Text>
        <Inline><LoadingButton appearance="primary" isLoading={busy === 'load'} onClick={loadDemo}>Finish loading demo data</LoadingButton></Inline>
      </Stack>
    </SectionMessage>
  );

  if (!data.breaks.length) {
    return (
      <Stack space="space.200">
        <Notice notice={notice} />
        <FirstRun busy={busy} onLoadDemo={loadDemo} onImport={goImport} />
      </Stack>
    );
  }

  // Stats use ALL breaks; chart and table use the selected view.
  const open = data.breaks.filter(isOpen);
  const shown = data.breaks.filter((b) => inView(b, view.value));
  const added = (r) => {
    setAdding(false);
    setData(r);
    setNotice({ appearance: 'success', text: `Added ${r.added}. Ask the Break Room Triage agent to triage it.` });
  };
  const plan = data.plan;
  const changed = data.breaks.filter((b) => b.tampered);

  const jql = `project = "${data.projectKey}" AND labels = breakroom ORDER BY created ASC`;
  const usdOpen = open.filter(isUsd).reduce((sum, b) => sum + b.amount, 0);

  return (
    <Stack space="space.200">
      <Notice notice={notice} />
      {finishLoad}

      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Label labelFor="view">View</Label>
        <Box xcss={selectBox}>
          <Select id="view" options={VIEWS} value={view} onChange={(o) => o && setView(o)} />
        </Box>
        <Label labelFor="measure">Chart shows</Label>
        <Box xcss={selectBox}>
          <Select id="measure" options={MEASURES} value={MEASURES.find((m) => m.value === measure)} onChange={(o) => o && setMeasure(o.value)} />
        </Box>
        <LoadingButton isLoading={busy === 'refresh'} onClick={refresh}>Refresh</LoadingButton>
        {updated && (
          <Text size="small" color="color.text.subtlest">
            {`Updated ${updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`}
          </Text>
        )}
        <Box xcss={pushRight}>
          <Inline space="space.150" alignBlock="center">
            <Link href={`/issues/?jql=${encodeURIComponent(jql)}`}>Open in Jira</Link>
            <Button appearance="primary" onClick={() => setAdding(true)}>Add break</Button>
          </Inline>
        </Box>
      </Inline>

      <ModalTransition>
        {adding && <AddBreak onClose={() => setAdding(false)} onAdded={added} settings={settings} />}
      </ModalTransition>

      {shown.length > 0 && (
        <StackBarChart
          title={`${view.label} breaks by age`}
          subtitle={measure === 'amount'
            ? `${view.label} view: USD amount by days since detected (other currencies not included)`
            : `${view.label} view: ${shown.length} breaks, by days since detected`}
          data={chartData(shown, measure)}
          xAccessor="bucket"
          yAccessor="count"
          colorAccessor="group"
          height={300}
        />
      )}

      <Inline space="space.100">
        <Stat label="Open breaks" value={open.length} />
        <Stat label="Untriaged" value={open.filter((b) => b.cause === 'untriaged').length} />
        <Stat label="Escalated" value={open.filter((b) => b.escalated).length} />
        <Stat label="Open exposure (USD)" value={money(usdOpen)} />
      </Inline>
      <Text size="small" color="color.text.subtle">{`Escalated means open and ${limitsText(settings)}. Change the limits on the Settings tab. Changes made in Rovo chat show after Refresh.`}</Text>

      {changed.length > 0 && (
        <SectionMessage appearance="error" title={`${changed.length} ${changed.length === 1 ? 'record was' : 'records were'} changed outside Break Room`}>
          <Stack space="space.100">
            <Text>{`${changed.map((b) => b.breakId).slice(0, 10).join(', ')}${changed.length > 10 ? ' and more' : ''}: someone edited the Break Room record in Jira directly. Break Room treats them as escalated and won't close or approve them until a project admin re-syncs them. Re-sync restores Break Room's own copy of status, cause, people, amount and date.`}</Text>
            {settings?.canEdit && <Inline><LoadingButton isLoading={busy === 'resync'} onClick={resync}>Re-sync records</LoadingButton></Inline>}
          </Stack>
        </SectionMessage>
      )}

      {plan && (
        <SectionMessage appearance="discovery" title={`Triage plan ${plan.planId} is ready`}>
          <Stack space="space.100">
            <Text>{`${plan.count} breaks proposed by the Break Room agent. Applying sets cause, owner team and status Triaged. Nothing is closed.`}</Text>
            {plan.rows.slice(0, 5).map((r) => (
              <Stack key={r.breakId} space="space.0">
                <Text size="small">{`${r.breakId}: ${plain(r.cause)} → ${r.ownerTeam}`}</Text>
                {r.triageReason && <Text size="small" color="color.text.subtlest" maxLines={2}>{`Why: ${r.triageReason}`}</Text>}
              </Stack>
            ))}
            {plan.count > 5 && <Text size="small">{`and ${plan.count - 5} more`}</Text>}
            <Inline>
              <LoadingButton appearance="primary" isLoading={busy === 'apply'} onClick={applyPlan}>Apply plan</LoadingButton>
            </Inline>
          </Stack>
        </SectionMessage>
      )}

      <DynamicTable
        caption={`${shown.length} breaks. Click a break ID to open its Jira issue.`}
        head={HEAD}
        rows={shown.map(toRow)}
        rowsPerPage={10}
        defaultSortKey="age"
        defaultSortOrder="DESC"
        isLoading={busy === 'refresh' || busy === 'apply'}
        emptyView="No breaks match this view."
      />

      <Heading size="small">Aged items report</Heading>
      <Text>Open breaks by recon and age. Each cell is count · USD amount; non-USD breaks are counted but not added to the amount.</Text>
      <DynamicTable
        head={AGED_HEAD}
        rows={agedRows(open)}
        emptyView="No open breaks."
      />
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
