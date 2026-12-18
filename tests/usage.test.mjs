import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeUsage, formatUsage } from '../shared/usage.mjs';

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
