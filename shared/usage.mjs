const metrics = /** @type {const} */ (['input', 'output', 'cacheRead', 'cacheWrite', 'cost']);
/** @typedef {typeof metrics[number]} Metric */
/** @typedef {{model: string} & Partial<Record<Metric, number>>} UsageRecord */
/** @typedef {{model: string, records: number, values: Record<Metric, number>, missing: Record<Metric, number>}} UsageRow */
/** @param {string} model @returns {UsageRow} */
function row(model) {
  return { model, records: 0, values: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, missing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };
}

/** @param {UsageRecord[]} records */
export function summarizeUsage(records) {
  const models = new Map();
  const providers = new Map();
  const total = row('Total');
  for (const record of records) {
    // Model ids are "providerID/model"; usage without a provider is grouped under its own name.
    const provider = record.model.split('/')[0];
    if (!models.has(record.model)) models.set(record.model, row(record.model));
    if (!providers.has(provider)) providers.set(provider, row(provider));
    for (const target of [models.get(record.model), providers.get(provider), total]) {
      target.records++;
      for (const metric of metrics) {
        const value = record[metric];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) target.values[metric] += value;
        else target.missing[metric]++;
      }
    }
  }
  /** @param {Map<string, UsageRow>} map */
  const sorted = map => /** @type {UsageRow[]} */ ([...map.values()]).sort((a, b) => a.model.localeCompare(b.model));
  // For provider rows, `model` holds the provider id.
  return { models: sorted(models), providers: sorted(providers), total };
}

/** @param {ReturnType<typeof summarizeUsage>} report @param {number} sessions @param {string[]} [notes] */
export function formatUsage(report, sessions, notes = []) {
  if (!report.total.records) return ['No recorded usage yet.', ...notes].join('\n');
  /** @param {UsageRow} row @param {Metric} metric */
  const value = (row, metric) => row.missing[metric] === row.records ? 'n/a'
    : (metric === 'cost' ? `$${row.values[metric].toFixed(4)}` : row.values[metric].toLocaleString('en-US')) + (row.missing[metric] ? ' (partial)' : '');
  /** @param {UsageRow} row */
  const block = row => [row.model.replace(/[\x00-\x1f\x7f-\x9f]/g, ''),
    `  Input ${value(row, 'input')} · Output ${value(row, 'output')}`,
    `  Cache read ${value(row, 'cacheRead')} · Cache write ${value(row, 'cacheWrite')}`,
    `  Cost (USD) ${value(row, 'cost')}`, ''];
  const lines = [`Recorded usage · ${sessions} session${sessions === 1 ? '' : 's'} (including descendants)`, ''];
  if (report.providers.length > 1) {
    lines.push('By provider', '');
    for (const row of report.providers) lines.push(...block(row));
    lines.push('By model', '');
  }
  for (const row of [...report.models, report.total]) lines.push(...block(row));
  lines.push('Recorded costs are estimates, not invoices. Unpriced/subscription costs may be unavailable.',
    'n/a = not recorded; partial = known subtotal only. In-flight or unrecorded requests may be absent.', ...notes);
  return lines.join('\n');
}

/** @typedef {{id: string, start: number, end?: number, status: 'active' | 'completed' | 'failed' | 'cancelled' | 'unknown'}} WorkerSpan */
/**
 * Observed worker time. An open span counts up to `now` only while it is known to be active.
 * @param {WorkerSpan[]} spans @param {number} now
 */
export function summarizeActivity(spans, now) {
  /** @type {Record<string, number>} */
  const outcomes = { completed: 0, failed: 0, cancelled: 0, active: 0, unknown: 0 };
  const byWorker = new Map();
  let partial = false;
  for (const span of spans) {
    outcomes[span.status] = (outcomes[span.status] ?? 0) + 1;
    const end = span.end ?? (span.status === 'active' ? now : undefined);
    if (end === undefined || !Number.isFinite(span.start) || end < span.start) { partial = true; continue; }
    if (!byWorker.has(span.id)) byWorker.set(span.id, []);
    byWorker.get(span.id).push([span.start, end]);
  }
  // Merge each worker's own spans first so one worker never counts as parallel work.
  const edges = [];
  for (const intervals of byWorker.values()) {
    intervals.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [start, end] of intervals) {
      const last = merged.at(-1);
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    for (const [start, end] of merged) edges.push([start, 1], [end, -1]);
  }
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let running = 0, previous = 0, activeMs = 0, parallelMs = 0;
  for (const [time, change] of edges) {
    if (running >= 1) activeMs += time - previous;
    if (running >= 2) parallelMs += time - previous;
    running += change;
    previous = time;
  }
  const workers = new Set(spans.map(span => span.id)).size;
  return { workers, continuations: spans.length - workers, activeMs, parallelMs, outcomes, partial };
}

const roleOrder = ['Lead', 'Sidekick', 'Advisor', 'Reviewer', 'Evidence sidekick', 'Non-Fusion', 'Unattributed'];
/** @param {number} ms */
const duration = ms => {
  const seconds = Math.round(ms / 1000);
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
};
/** Short token counts: 1,234 · 28.2k · 557k · 3.36M. @param {number} n */
export const shortNumber = n => n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e5 ? `${Math.round(n / 1e3)}k`
  : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : n.toLocaleString('en-US');
/** @param {number} n */
const usd = n => n > 0 && n < 0.01 ? '<0.01' : n.toFixed(2);
/** @param {string[]} cells @param {number[]} widths */
const columns = (cells, widths) => cells.map((cell, index) => index ? cell.padStart(widths[index]) : cell.padEnd(widths[0])).join('').trimEnd();
const turnLabels = /** @type {Record<string, string>} */ ({ 'user input': 'you', 'worker result': 'worker results', supervision: 'supervision', 'other input': 'other', unknown: 'unknown cause' });
const outcomeLabels = /** @type {Record<string, string>} */ ({ completed: 'done', failed: 'failed', cancelled: 'cancelled', active: 'running or unfinished', unknown: 'no recorded end' });

/**
 * Local operational report. Cost shares appear only when every record is priced and `notes` (missing history) is empty.
 * `caveats` are neutral limitations that do not affect totals.
 * @param {{records: Array<UsageRecord & {role?: string}>, sessions: number, host: string, notes?: string[], caveats?: string[],
 *   activity?: ReturnType<typeof summarizeActivity>, turns?: Record<string, number>, supervision?: string[]}} input
 */
export function formatReport({ records, sessions, host, notes = [], caveats = [], activity, turns, supervision = [] }) {
  const roles = new Map();
  for (const record of records) {
    const role = (record.role ?? 'Unattributed').replace(/[\x00-\x1f\x7f-\x9f]/g, '');
    if (!roles.has(role)) roles.set(role, []);
    roles.get(role).push({ ...record, model: role });
  }
  const rank = (/** @type {string} */ role) => roleOrder.includes(role) ? roleOrder.indexOf(role) : roleOrder.length;
  const rows = [...roles].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([role, items]) => ({ ...summarizeUsage(items).total, model: role }));
  const total = summarizeUsage(records).total;
  const complete = !notes.length && total.records > 0 && total.missing.cost === 0;
  const shares = complete && total.values.cost > 0;
  const partial = rows.some(row => metrics.some(metric => row.missing[metric] && row.missing[metric] < row.records));
  /** @param {UsageRow} row @param {Metric} metric */
  const value = (row, metric) => row.missing[metric] === row.records ? 'n/a'
    : (metric === 'cost' ? usd(row.values.cost) : shortNumber(row.values[metric])) + (row.missing[metric] ? '*' : '');
  /** @param {UsageRow} row */
  const share = row => { const percent = row.values.cost / total.values.cost * 100; return percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`; };

  const workers = sessions - 1;
  const lines = [`Fusion report · ${host} · this session${workers ? ` + ${workers} worker session${workers === 1 ? '' : 's'}` : ''}`];
  if (!total.records) lines.push('', 'No recorded usage yet.');
  else {
    lines.push(shares ? `Estimated cost $${usd(total.values.cost)} · ${rows.map(row => `${row.model} $${usd(row.values.cost)} (${share(row)})`).join(' · ')}`
      : total.missing.cost === total.records ? 'Estimated cost unavailable: no recorded prices.'
        : `Estimated cost incomplete · known part ${usd(total.values.cost)} USD`);
    const width = Math.max(10, ...rows.map(row => row.model.length)) + 2;
    lines.push('', columns(['Cost', 'Est. USD', ...(shares ? ['Share'] : [])], [width, 10, 8]),
      ...[...rows, { ...total, model: 'Total' }].map(row => columns([row.model, value(row, 'cost'), ...(shares ? [share(row)] : [])], [width, 10, 8])));
    lines.push('', columns(['Tokens', 'Uncached in', 'Output', 'Cache read', 'Cache write'], [width, 12, 9, 12, 13]),
      ...[...rows, ...(rows.length > 1 ? [{ ...total, model: 'Total' }] : [])]
        .map(row => columns([row.model, value(row, 'input'), value(row, 'output'), value(row, 'cacheRead'), value(row, 'cacheWrite')], [width, 12, 9, 12, 13])));
    // A call that writes most of its context to cache rebuilt it rather than extending it.
    const lead = records.filter(record => record.role === 'Lead' && typeof record.cacheWrite === 'number');
    const rebuilt = lead.filter(record => {
      const context = (record.input ?? 0) + (record.cacheRead ?? 0) + (record.cacheWrite ?? 0);
      return context > 0 && (record.cacheWrite ?? 0) >= context / 2;
    });
    if (lead.length) lines.push('', `Lead cache     ${lead.length} model call${lead.length === 1 ? '' : 's'} · ${rebuilt.length} rebuilt most of their context`
      + ` · largest write ${shortNumber(Math.max(...lead.map(record => record.cacheWrite ?? 0)))}`);
  }

  const summary = [];
  if (turns && Object.keys(turns).length) {
    const count = Object.values(turns).reduce((sum, value) => sum + value, 0);
    const causes = { ...turns, supervision: turns.supervision ?? 0 };
    summary.push(`${(roles.has('Lead') ? 'Lead turns' : 'Session turns').padEnd(15)}${count} · ${Object.entries(causes).map(([cause, value]) => `${turnLabels[cause] ?? cause} ${value}`).join(' · ')}`);
  }
  if (activity?.workers) {
    const assignments = activity.workers + activity.continuations;
    const outcomes = Object.entries(activity.outcomes).filter(([, value]) => value).map(([name, value]) => `${value} ${outcomeLabels[name] ?? name}`).join(' · ');
    summary.push(`Assignments    ${assignments} · ${activity.workers} new worker${activity.workers === 1 ? '' : 's'} + ${activity.continuations} follow-up${activity.continuations === 1 ? '' : 's'} · ${outcomes}`,
      `Worker time    ${duration(activity.activeMs)} running · ${duration(activity.parallelMs)} with 2+ in parallel`);
  }
  // Supervision applies only to Fusion sessions.
  if (roles.has('Lead')) summary.push(...supervision);
  if (summary.length) lines.push('', ...summary);

  lines.push('', 'Notes');
  if (total.records && !shares) lines.push('- Cost shares are hidden because pricing or history is incomplete.');
  if (partial) lines.push('- * known part only: some calls did not record this value. n/a = not recorded.');
  if (activity?.partial) lines.push('- Some assignments have no recorded end; their time is excluded.');
  lines.push('- Costs are estimates recorded by the host, not invoices.',
    '- Uncached in excludes tokens served from or written to the prompt cache.',
    '- A rebuild happens on a new conversation, after the provider cache expires, or when earlier context changes.',
    '- Counts describe what happened, not time saved or solution quality.', ...[...notes, ...caveats].map(note => `- ${note}`));
  return lines.join('\n');
}
