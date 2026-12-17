// Pure safety-checklist helpers for Prairie Site (Scene 4). No Forge imports.

export const SAFETY_CHECKLIST = [
  'Make the area safe',
  'Notify site lead',
  'File the safety report',
  'Hold affected work',
];

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function isIncident(issue) {
  const labels = issue.fields ? issue.fields.labels : issue.labels;
  return (labels || []).some((l) => String(l).toLowerCase() === 'incident');
}

// subtasks: Jira subtask objects ({ key, fields: { summary, status } }) or flat ({ key, summary, status }).
export function checklistState(subtasks) {
  const flat = (subtasks || []).map((s) => ({
    key: s.key,
    summary: s.fields ? s.fields.summary : s.summary,
    status: s.fields ? (s.fields.status && s.fields.status.name) || '' : s.status || '',
    statusCategory: s.fields
      ? s.fields.status && s.fields.status.statusCategory && s.fields.status.statusCategory.key
      : s.statusCategory,
  }));
  const items = SAFETY_CHECKLIST.map((summary) => {
    const match = flat.find((s) => norm(s.summary) === norm(summary));
    return {
      summary,
      exists: Boolean(match),
      key: match ? match.key : null,
      status: match ? match.status : null,
      done: match ? match.statusCategory === 'done' : false,
    };
  });
  const templateNames = new Set(SAFETY_CHECKLIST.map(norm));
  const others = flat.filter((s) => !templateNames.has(norm(s.summary)));
  const missing = items.filter((i) => !i.exists).map((i) => i.summary);
  return { items, others, missing, ready: missing.length === 0, createdCount: items.length - missing.length };
}
