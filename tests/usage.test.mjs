import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeUsage, formatUsage, summarizeActivity, formatReport } from '../shared/usage.mjs';

test('worker timing counts overlapping spans once and distinguishes a continuation from a new worker', () => {
  const activity = summarizeActivity([
    { id: 'a', start: 0, end: 6000, status: 'completed' },
    { id: 'b', start: 2000, end: 8000, status: 'failed' },
    { id: 'c', start: 3000, end: 4000, status: 'cancelled' },
    { id: 'a', start: 10000, status: 'active' },
  ], 12000);
  assert.equal(activity.workers, 3);
  assert.equal(activity.continuations, 1);
  assert.equal(activity.activeMs, 10000);
  assert.equal(activity.parallelMs, 4000);
  assert.equal(activity.outcomes.active, 1);
  assert.equal(activity.outcomes.failed, 1);
});

test('operational report distinguishes same-model roles and hides cost shares for incomplete data', () => {
  const records = [
    { role: 'Lead', model: 'provider/model', input: 1250, cost: 0.75 },
    { role: 'Sidekick', model: 'provider/model', input: 2500, cost: 0.25 },
  ];
  const report = formatReport({ records, sessions: 2, host: 'Pi' });
  assert.match(report, /^Lead[^\n]*0\.75[^\n]*75%/m);
  assert.match(report, /^Sidekick[^\n]*0\.25[^\n]*25%/m);
  assert.match(report, /^Lead[^\n]*1,250/m);
  assert.match(report, /^Sidekick[^\n]*2,500/m);
  const partial = formatReport({ records: [...records, { model: 'provider/model', input: 10 }], sessions: 2, host: 'Pi' });
  assert.doesNotMatch(partial, /\d%/);
  assert.match(partial, /incomplete/i);
  assert.match(partial, /Unattributed[^\n]*10/);
  const missingChild = formatReport({ records, sessions: 2, host: 'Pi', notes: ['One child history was omitted.'] });
  assert.doesNotMatch(missingChild, /\d%/);
  const caveated = formatReport({ records, sessions: 2, host: 'Pi', caveats: ['Status checks are not recorded.'] });
  assert.match(caveated, /75%/, 'a neutral caveat does not hide complete cost shares');
});

test('large token counts are abbreviated and lead calls that rebuild their cache are counted', () => {
  const report = formatReport({ host: 'OpenCode', sessions: 1, records: [
    { role: 'Lead', model: 'p/m', input: 10, cacheRead: 0, cacheWrite: 90000, cost: 1 },
    { role: 'Lead', model: 'p/m', input: 10, cacheRead: 3270000, cacheWrite: 4000, cost: 1 },
  ] });
  assert.match(report, /^Lead[^\n]*3\.27M[^\n]*94\.0k/m);
  assert.match(report, /2 model calls · 1 rebuilt most of their context · largest write 90\.0k/);
});

test('overlapping records from a single worker do not imply parallelism; unfinished history is not live', () => {
  const activity = summarizeActivity([
    { id: 'a', start: 1000, end: 4000, status: 'completed' },
    { id: 'a', start: 3000, end: 6000, status: 'completed' },
    { id: 'b', start: 7000, status: 'unknown' },
  ], 12000);
  assert.equal(activity.activeMs, 5000);
  assert.equal(activity.parallelMs, 0);
  assert.equal(activity.outcomes.unknown, 1);
  assert.equal(activity.partial, true);
});

test('usage combines model calls and preserves partial token and cost coverage', () => {
  const report = summarizeUsage([
    { model: 'p/a', input: 1000, output: 80, cacheRead: 200, cacheWrite: 30, cost: 0.12 },
    { model: 'p/b', input: 400, output: 20, cacheRead: 0, cacheWrite: 0, cost: 0 },
    { model: 'p/a', input: 50, output: 10, cacheRead: 100, cacheWrite: 0 },
    { model: 'p/c' },
  ]);
  assert.equal(report.models.find(row => row.model === 'p/a').values.input, 1050);
  assert.equal(report.models.find(row => row.model === 'p/a').values.cacheRead, 300);
  assert.equal(report.total.values.output, 110);
  assert.equal(report.total.values.cacheWrite, 30);
  assert.equal(report.total.values.cost, 0.12);
  assert.equal(report.total.missing.input, 1);
  assert.equal(report.total.missing.cost, 2);
  assert.equal(report.models.find(row => row.model === 'p/b').missing.cost, 0);
  const rendered = formatUsage(report, 3);
  assert.match(rendered, /1,450 \(partial\)/);
  assert.match(rendered, /\$0\.1200 \(partial\)/);
  assert.match(rendered, /\$0\.0000/);
  assert.match(rendered, /n\/a/);
});

test('provider totals appear only when more than one provider has usage', () => {
  const multi = summarizeUsage([
    { model: 'kpn-claude/sonnet', input: 100, output: 10, cacheRead: 0, cacheWrite: 0, cost: 1 },
    { model: 'kpn-claude/haiku', input: 50, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.5 },
    { model: 'kpn-openai/gpt', input: 7, output: 3, cacheRead: 0, cacheWrite: 0, cost: 0.25 },
  ]);
  const claude = multi.providers.find(row => row.model === 'kpn-claude');
  assert.equal(claude.values.input, 150);
  assert.equal(claude.values.cost, 1.5);
  assert.equal(multi.providers.length, 2);
  assert.match(formatUsage(multi, 1), /By provider[\s\S]*kpn-claude[\s\S]*kpn-openai[\s\S]*By model/);

  const single = summarizeUsage([{ model: 'kpn-claude/sonnet', input: 1 }, { model: 'kpn-claude/haiku', input: 2 }]);
  assert.doesNotMatch(formatUsage(single, 1), /By provider/);
});

test('empty sessions and invalid metrics never masquerade as measured zero usage', () => {
  assert.match(formatUsage(summarizeUsage([]), 1), /No recorded usage/);
  const report = summarizeUsage([{ model: 'p/a', input: NaN, output: -1, cacheRead: Infinity }]);
  assert.equal(report.total.missing.input, 1);
  assert.equal(report.total.missing.output, 1);
  assert.equal(report.total.missing.cacheRead, 1);
});
