import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  useConfig,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

const toneToLozenge = { danger: 'removed', warning: 'moved', neutral: 'default', success: 'success' };

const IssueLink = ({ issueKey, siteUrl }) =>
  siteUrl ? (
    <Link href={siteUrl + '/browse/' + issueKey} openNewTab>
      {issueKey}
    </Link>
  ) : (
    <Text>{issueKey}</Text>
  );

const Stat = ({ label, value, appearance }) => (
  <Box padding="space.150" backgroundColor="color.background.neutral.subtle">
    <Stack space="space.050" alignInline="center">
      <Heading size="medium">{String(value)}</Heading>
      <Lozenge appearance={appearance}>{label}</Lozenge>
    </Stack>
  </Box>
);

const Card = ({ children }) => (
  <Box padding="space.100" backgroundColor="color.background.neutral.subtle">
    {children}
  </Box>
);

const Section = ({ title, count, empty, children }) => (
  <Stack space="space.100">
    <Inline space="space.100" alignBlock="center">
      <Heading size="small">{title}</Heading>
      <Lozenge>{String(count)}</Lozenge>
    </Inline>
    {count ? <Stack space="space.050">{children}</Stack> : <Text color="color.text.subtle">{empty}</Text>}
  </Stack>
);

const Report = ({ r, siteUrl }) => (
  <Stack space="space.300">
    <Stack space="space.050">
      <Inline spread="space-between" alignBlock="center">
        <Heading size="medium">{'Daily Site Report — ' + r.date}</Heading>
        <Lozenge appearance={r.counts.blocked ? 'removed' : 'success'} isBold>
          {r.counts.blocked ? 'Crew blocked' : 'Clear to work'}
        </Lozenge>
      </Inline>
      <Text color="color.text.subtle">
        {(r.jobName ? r.jobName + ' · ' : '') + r.projectName + ' (' + r.projectKey + ') · live from Jira at ' + r.time + ' MT'}
      </Text>
    </Stack>
    <Inline space="space.100" shouldWrap>
      <Stat label="Completed" value={r.counts.completed} appearance="success" />
      <Stat label="In progress" value={r.counts.inProgress} appearance="inprogress" />
      <Stat label="Blocked" value={r.counts.blocked} appearance="removed" />
      <Stat label="Open incidents" value={r.counts.openIncidents} appearance="moved" />
    </Inline>

    <Section title="Blocked" count={r.blocked.length} empty="Nothing blocked. Crew is clear to start.">
      {r.blocked.map((b) => (
        <Card key={b.key}>
          <Stack space="space.050">
            <Inline space="space.050" alignBlock="center">
              <Text weight="bold">{b.summary}</Text>
              <IssueLink issueKey={b.key} siteUrl={siteUrl} />
              {b.dueDate ? <Text size="small" color="color.text.subtle">{'due ' + b.dueDate}</Text> : null}
            </Inline>
            {b.blockers.map((x) => (
              <Inline key={x.key} space="space.050" alignBlock="center">
                <Text>↳ blocked by</Text>
                <Text weight="medium">{x.summary}</Text>
                <IssueLink issueKey={x.key} siteUrl={siteUrl} />
                <Lozenge appearance={x.kind === 'permit' || x.kind === 'inspection' ? 'removed' : 'moved'}>{x.why}</Lozenge>
              </Inline>
            ))}
          </Stack>
        </Card>
      ))}
    </Section>

    <Section title="Active and due soon" count={r.active.length} empty="No work in progress or due this week.">
      {r.active.map((a) => (
        <Card key={a.key}>
          <Inline spread="space-between" alignBlock="center" space="space.100">
            <Inline space="space.050" alignBlock="center">
              <Text weight="medium">{a.summary}</Text>
              <IssueLink issueKey={a.key} siteUrl={siteUrl} />
              <Text size="small" color="color.text.subtle">{a.status + (a.dueDate ? ' · due ' + a.dueDate : '')}</Text>
            </Inline>
            <Inline space="space.050">
              {a.blocked ? <Lozenge appearance="removed">Blocked</Lozenge> : null}
              <Lozenge appearance={toneToLozenge[a.note.tone] || 'default'}>{a.note.text}</Lozenge>
            </Inline>
          </Inline>
        </Card>
      ))}
    </Section>

    <Section title="Open safety incidents" count={r.incidents.length} empty="No open safety incidents.">
      {r.incidents.map((i) => (
        <Card key={i.key}>
          <Inline spread="space-between" alignBlock="center" space="space.100">
            <Inline space="space.050" alignBlock="center">
              <Text weight="medium">{i.summary}</Text>
              <IssueLink issueKey={i.key} siteUrl={siteUrl} />
              <Text size="small" color="color.text.subtle">{i.status}</Text>
            </Inline>
            <Lozenge appearance={i.checklist.total && i.checklist.done === i.checklist.total ? 'success' : 'moved'}>
              {i.checklist.total ? 'Checklist ' + i.checklist.done + '/' + i.checklist.total : 'No checklist yet'}
            </Lozenge>
          </Inline>
        </Card>
      ))}
    </Section>

    <Section title="Permits and inspections outstanding" count={r.openChecks.length} empty="All permits approved and inspections passed.">
      {r.openChecks.map((o) => (
        <Card key={o.key}>
          <Inline spread="space-between" alignBlock="center" space="space.100">
            <Inline space="space.050" alignBlock="center">
              <Text weight="medium">{o.summary}</Text>
              <IssueLink issueKey={o.key} siteUrl={siteUrl} />
            </Inline>
            <Lozenge appearance="removed">{o.why + (o.note ? ' · ' + o.note.text : '')}</Lozenge>
          </Inline>
        </Card>
      ))}
    </Section>
  </Stack>
);

const Config = () => (
  <>
    <Label>Jira project key</Label>
    <Textfield name="projectKey" placeholder="PBC" />
  </>
);

const App = () => {
  const config = useConfig();
  const [data, setData] = useState(null);
  const [siteUrl, setSiteUrl] = useState(null);
  const projectKey = (config && config.projectKey) || 'PBC';

  useEffect(() => {
    setData(null);
    invoke('getSiteReport', { projectKey })
      .then(setData)
      .catch(() => setData({ error: 'Could not load the daily site report.' }));
    view.getContext().then((ctx) => setSiteUrl(ctx?.siteUrl || null)).catch(() => {});
  }, [projectKey]);

  if (!data) return <Spinner label="Loading daily site report" />;
  if (data.error) {
    return (
      <SectionMessage appearance="warning" title="Daily site report unavailable">
        <Text>{data.error}</Text>
      </SectionMessage>
    );
  }
  return <Report r={data.report} siteUrl={siteUrl} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

ForgeReconciler.addConfig(<Config />);
