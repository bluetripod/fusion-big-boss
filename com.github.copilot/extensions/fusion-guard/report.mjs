// Copilot reports usage only as live assistant.usage events, so this report covers
// what was observed since the extension attached. The event's cost field is a
// billing multiplier, not money, and is deliberately not shown.
const labels = { 'fusion-sidekick': 'Sidekick', 'fusion-advisor': 'Advisor', 'fusion-reviewer': 'Reviewer' };
const metrics = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
const clean = value => String(value ?? 'unknown model').replace(/[\x00-\x1f\x7f-\x9f]/g, '');
const short = n => n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e5 ? `${Math.round(n / 1e3)}k`
  : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : n.toLocaleString('en-US');

export function createUsageLog() {
  const records = new Map();
  return {
    clear: () => records.clear(),
    record(event) {
      if (typeof event?.id !== 'string' || records.has(event.id) || !event.data) return;
      records.set(event.id, { agentId: event.agentId, model: event.data.model,
        ...Object.fromEntries(metrics.map(key => [key, event.data[key]])) });
    },
    format(roles, root) {
      const role = agentId => {
        if (!agentId) return 'Root';
        const label = labels[roles.configurationForOrigin?.(agentId)?.role];
        if (!label) return 'Other agents';
        return label === 'Sidekick' && roles.isEvidenceOrigin?.(agentId, root) ? 'Evidence sidekick' : label;
      };
      const rows = new Map();
      const total = { label: 'Total', calls: 0 };
      for (const record of records.values()) {
        const label = `${role(record.agentId)} · ${clean(record.model)}`;
        if (!rows.has(label)) rows.set(label, { label, calls: 0 });
        for (const row of [rows.get(label), total]) {
          row.calls++;
          for (const key of metrics) {
            if (typeof record[key] === 'number' && Number.isFinite(record[key])) row[key] = (row[key] ?? 0) + record[key];
            else row[`${key}Missing`] = true;
          }
        }
      }
      const value = (row, key) => row[key] === undefined ? 'n/a' : `${short(row[key])}${row[`${key}Missing`] ? '*' : ''}`;
      const sorted = [...rows.values()].sort((a, b) => a.label.localeCompare(b.label));
      const width = Math.max(10, ...sorted.map(row => row.label.length)) + 2;
      const line = cells => cells.map((cell, index) => index ? cell.padStart([0, 7, 14, 9, 12, 13][index]) : cell.padEnd(width)).join('').trimEnd();
      const row = item => line([item.label, String(item.calls), value(item, 'inputTokens'), value(item, 'outputTokens'), value(item, 'cacheReadTokens'), value(item, 'cacheWriteTokens')]);
      return ['Fusion report · Copilot CLI · usage seen since the extension attached', '',
        ...(records.size ? [line(['Tokens', 'Calls', 'In incl. cache', 'Output', 'Cache read', 'Cache write']), ...sorted.map(row), row(total)] : ['No usage observed yet.']),
        '', 'Notes',
        '- Copilot reports usage only as live events: earlier usage, worker timing and turn causes are not shown.',
        '- No money is shown: the host reports a billing multiplier, not a price.',
        ...([...rows.values(), total].some(item => metrics.some(key => item[`${key}Missing`] && item[key] !== undefined)) ? ['- * known part only: some calls did not record this value. n/a = not recorded.'] : [])].join('\n');
    },
  };
}
