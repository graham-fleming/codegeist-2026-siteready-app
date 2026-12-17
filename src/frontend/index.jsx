import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

const toneToLozenge = {
  success: 'success',
  danger: 'removed',
  warning: 'moved',
};

const headlineAppearance = (headline) => {
  if (headline === 'Blocked') return 'removed';
  if (headline === 'Ready' || headline === 'Completed' || headline === 'Cleared') return 'success';
  return 'inprogress';
};

const IssueLink = ({ issueKey, siteUrl }) =>
  siteUrl ? (
    <Link href={`${siteUrl}/browse/${issueKey}`} openNewTab>
      {issueKey}
    </Link>
  ) : (
    <Text>{issueKey}</Text>
  );

const Row = ({ item, siteUrl }) => (
  <Box padding="space.100" backgroundColor="color.background.neutral.subtle">
    <Inline spread="space-between" alignBlock="center" space="space.100">
      <Stack space="space.0">
        <Inline space="space.050" alignBlock="center">
          <Text>{item.done ? '✓' : '✕'}</Text>
          <Text weight="medium">{item.summary}</Text>
          <IssueLink issueKey={item.key} siteUrl={siteUrl} />
        </Inline>
        <Text size="small" color="color.text.subtle">
          {[item.status, item.reason, !item.done && item.dueDate ? `due ${item.dueDate}` : null]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </Stack>
      <Lozenge appearance={toneToLozenge[item.badge.tone] || 'default'}>{item.badge.text}</Lozenge>
    </Inline>
  </Box>
);

const WorkPackage = ({ r, siteUrl }) => {
  const open = r.items.filter((i) => !i.done);
  return (
    <Stack space="space.150">
      <Inline spread="space-between" alignBlock="center">
        <Heading size="small">{r.summary} readiness</Heading>
        <Lozenge appearance={headlineAppearance(r.headline)} isBold>
          {r.headline}
        </Lozenge>
      </Inline>
      {r.completed ? (
        <SectionMessage appearance={r.readiness === 'ready' ? 'confirmation' : 'info'} title="Work package completed">
          <Text>
            {r.readiness === 'ready'
              ? 'All prerequisites were met. Shown as Ready for reference.'
              : 'Completed while some prerequisites were still open.'}
          </Text>
        </SectionMessage>
      ) : r.readiness === 'blocked' ? (
        <SectionMessage appearance="error" title={`Not ready to start — ${open.length} open prerequisite${open.length === 1 ? '' : 's'}`}>
          <Text>{open.map((i) => i.summary).join(', ')} still open.</Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="confirmation" title="Ready to start">
          <Text>All permits, inspections and linked blockers are cleared.</Text>
        </SectionMessage>
      )}
      {r.completed && r.readiness === 'ready' ? (
        <Inline space="space.100" alignBlock="center">
          <Text>Prerequisites:</Text>
          <Lozenge appearance="success">Ready</Lozenge>
        </Inline>
      ) : null}
      <Stack space="space.050">
        {r.items.length === 0 ? <Text>No prerequisites found for this work package.</Text> : null}
        {r.items.map((item) => (
          <Row key={item.key} item={item} siteUrl={siteUrl} />
        ))}
      </Stack>
      {r.blocks.length ? (
        <Text size="small" color="color.text.subtle">
          Downstream: blocks {r.blocks.map((b) => `${b.summary} (${b.key})`).join(', ')}
        </Text>
      ) : null}
    </Stack>
  );
};

const Related = ({ r, siteUrl }) => (
  <Stack space="space.150">
    <Inline spread="space-between" alignBlock="center">
      <Heading size="small">{r.summary}</Heading>
      <Lozenge appearance={toneToLozenge[r.badge.tone] || 'default'} isBold>
        {r.badge.text}
      </Lozenge>
    </Inline>
    <Text size="small" color="color.text.subtle">
      {r.status}
      {r.dueDate ? ` · due ${r.dueDate}` : ''}
    </Text>
    {r.affects.length ? (
      <Stack space="space.050">
        <Text weight="medium">{r.done ? 'Cleared the way for' : 'Holding up'}</Text>
        {r.affects.map((a) => (
          <Inline key={a.key} space="space.100" alignBlock="center">
            <Text>{a.summary}</Text>
            <IssueLink issueKey={a.key} siteUrl={siteUrl} />
            <Lozenge appearance="default">{a.relation}</Lozenge>
          </Inline>
        ))}
      </Stack>
    ) : (
      <Text>No work packages depend on this yet.</Text>
    )}
  </Stack>
);

const Job = ({ r, siteUrl }) => (
  <Stack space="space.150">
    <Heading size="small">{r.summary} · work packages</Heading>
    <Stack space="space.050">
      {r.rows.map((row) => (
        <Box key={row.key} padding="space.100" backgroundColor="color.background.neutral.subtle">
          <Inline spread="space-between" alignBlock="center">
            <Inline space="space.050">
              <Text weight="medium">{row.summary}</Text>
              <IssueLink issueKey={row.key} siteUrl={siteUrl} />
            </Inline>
            <Lozenge appearance={headlineAppearance(row.headline)}>{row.headline}</Lozenge>
          </Inline>
        </Box>
      ))}
    </Stack>
    {r.openChecks.length ? (
      <Text size="small" color="color.text.subtle">
        Open permits / inspections: {r.openChecks.map((c) => c.summary).join(', ')}
      </Text>
    ) : null}
  </Stack>
);

const SLIP_OPTIONS = [1, 2, 3, 5];

const fmt = (d) => d || '—';

const ShiftSection = ({ shift, siteUrl, busy, onConfirm, result }) => {
  const [days, setDays] = useState(shift.days || 2);
  const [previewing, setPreviewing] = useState(false);
  // Proposed dates are current + days; the resolver recomputes the same plan on Confirm.
  const rows = shift.items.map((i) => ({ ...i, proposed: i.currentDueDate ? addDaysIso(i.currentDueDate, days) : null }));

  return (
    <Stack space="space.150">
      <Inline spread="space-between" alignBlock="center">
        <Heading size="small">Shift downstream</Heading>
        <Lozenge appearance="default">{shift.items.length} downstream</Lozenge>
      </Inline>
      {result ? (
        result.failures && result.failures.length ? (
          <SectionMessage appearance="warning" title="Some dates could not be updated">
            <Text>{result.failures.join('; ')}</Text>
          </SectionMessage>
        ) : (
          <SectionMessage appearance="confirmation" title={`Shifted ${result.updated.length} downstream date${result.updated.length === 1 ? '' : 's'} +${result.days} day${result.days === 1 ? '' : 's'}`}>
            <Text>
              {result.updated.map((u) => `${u.summary}: ${u.from} → ${u.to}`).join(' · ')}
              {result.commentPosted ? ' · Logged as a comment on this issue.' : ''}
            </Text>
          </SectionMessage>
        )
      ) : null}
      <Stack space="space.050">
        <Text size="small" color="color.text.subtle">
          If this slips, move everything it blocks (directly or further down the chain) by:
        </Text>
        <ButtonGroup label="Slip days">
          {SLIP_OPTIONS.map((d) => (
            <Button
              key={d}
              appearance={d === days ? 'primary' : 'default'}
              isDisabled={busy}
              onClick={() => setDays(d)}
            >
              {`+${d} day${d === 1 ? '' : 's'}`}
            </Button>
          ))}
        </ButtonGroup>
      </Stack>
      {previewing ? (
        <Stack space="space.050">
          <Text weight="medium">{`Preview: +${days} day${days === 1 ? '' : 's'}`}</Text>
          {rows.map((i) => (
            <Box key={i.key} padding="space.100" backgroundColor="color.background.neutral.subtle">
              <Inline spread="space-between" alignBlock="center" space="space.100">
                <Inline space="space.050" alignBlock="center">
                  <Text weight="medium">{i.summary}</Text>
                  <IssueLink issueKey={i.key} siteUrl={siteUrl} />
                  {i.depth > 1 ? <Lozenge appearance="default">via chain</Lozenge> : null}
                </Inline>
                {i.proposed ? (
                  <Text>
                    {fmt(i.currentDueDate)} → <Text weight="medium">{i.proposed}</Text>
                  </Text>
                ) : (
                  <Text size="small" color="color.text.subtle">no due date · unchanged</Text>
                )}
              </Inline>
            </Box>
          ))}
          <Text size="small" color="color.text.subtle">Nothing changes until you confirm.</Text>
          <ButtonGroup label="Confirm shift">
            <Button appearance="primary" isDisabled={busy} onClick={() => onConfirm(days, () => setPreviewing(false))}>Confirm shift</Button>
            <Button isDisabled={busy} onClick={() => setPreviewing(false)}>Cancel</Button>
          </ButtonGroup>
        </Stack>
      ) : (
        <ButtonGroup label="Preview shift">
          <Button appearance="primary" isDisabled={busy} onClick={() => setPreviewing(true)}>Preview shift</Button>
        </ButtonGroup>
      )}
    </Stack>
  );
};

function addDaysIso(iso, days) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const SafetySection = ({ safety, siteUrl, busy, onCreate, result }) => (
  <Stack space="space.150">
    <Inline spread="space-between" alignBlock="center">
      <Heading size="small">Safety checklist</Heading>
      <Lozenge appearance={safety.ready ? 'success' : 'moved'} isBold>
        {safety.ready ? 'Checklist ready' : `${safety.createdCount}/4 created`}
      </Lozenge>
    </Inline>
    {result && result.failures && result.failures.length ? (
      <SectionMessage appearance="warning" title="Some checklist items could not be created">
        <Text>{result.failures.join('; ')}</Text>
      </SectionMessage>
    ) : result && result.created && result.created.length ? (
      <SectionMessage appearance="confirmation" title={`Created ${result.created.length} safety subtask${result.created.length === 1 ? '' : 's'}`}>
        <Text>{result.created.join(', ')}</Text>
      </SectionMessage>
    ) : null}
    <Stack space="space.050">
      {safety.items.map((i) => (
        <Box key={i.summary} padding="space.100" backgroundColor="color.background.neutral.subtle">
          <Inline spread="space-between" alignBlock="center" space="space.100">
            <Inline space="space.050" alignBlock="center">
              <Text>{i.exists ? (i.done ? '✓' : '•') : '○'}</Text>
              <Text weight="medium">{i.summary}</Text>
              {i.key ? <IssueLink issueKey={i.key} siteUrl={siteUrl} /> : null}
            </Inline>
            <Lozenge appearance={i.done ? 'success' : i.exists ? 'inprogress' : 'default'}>
              {i.exists ? i.status || 'Open' : 'Not created'}
            </Lozenge>
          </Inline>
        </Box>
      ))}
      {safety.others.map((o) => (
        <Box key={o.key} padding="space.100" backgroundColor="color.background.neutral.subtle">
          <Inline spread="space-between" alignBlock="center" space="space.100">
            <Inline space="space.050" alignBlock="center">
              <Text>{o.statusCategory === 'done' ? '✓' : '•'}</Text>
              <Text>{o.summary}</Text>
              <IssueLink issueKey={o.key} siteUrl={siteUrl} />
            </Inline>
            <Lozenge appearance="default">{o.status || 'Open'}</Lozenge>
          </Inline>
        </Box>
      ))}
    </Stack>
    {safety.ready ? (
      <Text size="small" color="color.text.subtle">All four safety subtasks exist. Clicking again will not create duplicates.</Text>
    ) : (
      <ButtonGroup label="Safety checklist">
        <Button appearance="primary" isDisabled={busy} onClick={onCreate}>
          {safety.createdCount ? `Create missing checklist items (${safety.missing.length})` : 'Create safety checklist'}
        </Button>
      </ButtonGroup>
    )}
  </Stack>
);

const DailyReportSection = ({ busy, onDraft, result }) => (
  <Stack space="space.150">
    <Inline spread="space-between" alignBlock="center">
      <Heading size="small">Daily site report</Heading>
      <Lozenge appearance="new">Confluence</Lozenge>
    </Inline>
    <Text size="small" color="color.text.subtle">
      Turns today’s board into a dated Confluence page in this project’s space. Clicking again refreshes the same page.
    </Text>
    {result && result.error ? (
      <SectionMessage appearance="warning" title="Report not drafted">
        <Text>{result.error}</Text>
      </SectionMessage>
    ) : result && result.title ? (
      <SectionMessage appearance="confirmation" title={result.created ? 'Report page created' : 'Report page updated'}>
        <Stack space="space.050">
          {result.url ? (
            <Link href={result.url} openNewTab>
              {`Open ${result.title}`}
            </Link>
          ) : (
            <Text>{result.title}</Text>
          )}
          <Text size="small">
            {`${result.counts.completed} completed · ${result.counts.inProgress} in progress · ${result.counts.blocked} blocked · ${result.counts.openIncidents} open incident${result.counts.openIncidents === 1 ? '' : 's'}`}
          </Text>
        </Stack>
      </SectionMessage>
    ) : null}
    <ButtonGroup label="Daily site report">
      <Button appearance="primary" isDisabled={busy} onClick={onDraft}>
        {busy ? 'Drafting…' : 'Draft today’s report'}
      </Button>
    </ButtonGroup>
  </Stack>
);

const App = () => {
  const [data, setData] = useState(null);
  const [siteUrl, setSiteUrl] = useState(null);
  const [busy, setBusy] = useState(false);
  const [shiftResult, setShiftResult] = useState(null);
  const [checklistResult, setChecklistResult] = useState(null);
  const [draftResult, setDraftResult] = useState(null);

  useEffect(() => {
    invoke('getReadiness').then(setData).catch(() => setData({ error: 'Could not load readiness.' }));
    view.getContext().then((ctx) => setSiteUrl(ctx?.siteUrl || null)).catch(() => {});
  }, []);

  const onConfirm = async (days, done) => {
    setBusy(true);
    try {
      const next = await invoke('confirmShift', { days });
      if (next.error) setShiftResult({ failures: [next.error] });
      else {
        setData(next);
        setShiftResult(next.shiftResult);
        if (done) done();
      }
    } catch {
      setShiftResult({ failures: ['Could not shift the downstream dates.'] });
    } finally {
      setBusy(false);
    }
  };

  const onCreate = async () => {
    setBusy(true);
    try {
      const next = await invoke('createSafetyChecklist');
      if (next.error) setChecklistResult({ failures: [next.error] });
      else {
        setData(next);
        setChecklistResult(next.checklistResult);
      }
    } catch {
      setChecklistResult({ failures: ['Could not create the safety checklist.'] });
    } finally {
      setBusy(false);
    }
  };

  const onDraft = async () => {
    setBusy(true);
    try {
      const next = await invoke('draftDailyReport', { siteUrl });
      setDraftResult(next.draftResult || { error: 'Could not draft today’s report.' });
    } catch {
      setDraftResult({ error: 'Could not draft today’s report.' });
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <Spinner label="Checking readiness" />;
  if (data.error) {
    return (
      <SectionMessage appearance="warning">
        <Text>{data.error}</Text>
      </SectionMessage>
    );
  }
  const r = data.result;
  let main = null;
  if (r.view === 'work-package') main = <WorkPackage r={r} siteUrl={siteUrl} />;
  else if (r.view === 'related') main = <Related r={r} siteUrl={siteUrl} />;
  else if (r.view === 'job') main = <Job r={r} siteUrl={siteUrl} />;
  else if (!data.safety && !(data.shift && data.shift.available)) {
    main = <Text>Prairie Site tracks readiness on work packages, permits, inspections and pours.</Text>;
  }

  return (
    <Stack space="space.300">
      {main}
      {data.shift && data.shift.available ? (
        <ShiftSection shift={data.shift} siteUrl={siteUrl} busy={busy} onConfirm={onConfirm} result={shiftResult} />
      ) : null}
      {data.safety ? (
        <SafetySection safety={data.safety} siteUrl={siteUrl} busy={busy} onCreate={onCreate} result={checklistResult} />
      ) : null}
      <DailyReportSection busy={busy} onDraft={onDraft} result={draftResult} />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
