import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { collectUsage } from './usage.ts';
import { createFusion } from './index.ts';

const usage = (input: number) => ({ input, output: 10, cacheRead: 20, cacheWrite: 5, totalTokens: input + 35, cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.1 } });
const assistant = (id: string, model: string, input: number) => ({ type: 'message', id, message: { role: 'assistant', provider: 'p', model, usage: usage(input) } });
const owner = (root: string, role = 'sidekick') => ({ type: 'custom', customType: 'fusion.pi.owner', data: { root, caller: root, role } });

test('Pi usage counts stored descendants once, includes summaries, and excludes unrelated sessions and mirrored results', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-pi-usage-');
  const rootEntries = [assistant('a', 'one', 100), assistant('b', 'two', 200),
    { type: 'compaction', id: 'sum', usage: usage(50) },
    { type: 'usage', id: 'warm', provider: 'p', model: 'one', usage: usage(25) },
    { type: 'message', id: 'mirror', message: { role: 'toolResult', toolName: 'fusion_delegate', usage: usage(9999) } },
    { type: 'custom_message', customType: 'fusion.pi.background-result', details: { usage: usage(9999) } },
  ];
  const files: Record<string, any[]> = {
    child: [owner('root', 'advisor'), assistant('c', 'two', 300)],
    evidence: [owner('child'), assistant('d', 'one', 400)],
    foreign: [owner('other-root'), assistant('e', 'one', 10000)],
  };
  for (const [id, entries] of Object.entries(files)) {
    const parent = id === 'evidence' ? 'child' : id === 'foreign' ? 'other-root' : 'root';
    await writeFile(join(dir, `${id}.jsonl`), [JSON.stringify({ type: 'session', id, cwd: '/work', parentSession: parent }), ...entries.map(entry => JSON.stringify(entry))].join('\n') + '\n');
  }
  const ctx: any = { cwd: '/work', sessionManager: { getSessionId: () => 'root', getEntries: () => rootEntries }, modelRegistry: { find: () => undefined } };
  const result = await collectUsage(ctx, dir);
  assert.equal(result.sessions, 3);
  assert.equal(result.report.models.find(row => row.model === 'p/one')?.values.input, 525);
  assert.equal(result.report.models.find(row => row.model === 'p/two')?.values.input, 500);
  assert.equal(result.report.models.find(row => row.model === 'Unattributed')?.values.input, 50);
  assert.equal(result.report.total.values.input, 1075);
  assert.equal(result.report.total.values.cacheWrite, 30);
  assert.ok(Math.abs(result.report.total.values.cost - 0.6) < 1e-10);
  assert.deepEqual(result.notes, []);
});

test('Pi reports unavailable child histories and incomplete writes without repairing files or claiming complete totals', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-pi-usage-partial-');
  const file = join(dir, 'child.jsonl');
  const data = [
    { type: 'session', id: 'child', cwd: '/work', parentSession: 'root' }, owner('root'), assistant('a', 'one', 100),
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n{"type":';
  await writeFile(file, data);
  const ctx: any = { cwd: '/work', sessionManager: { getSessionId: () => 'root', getEntries: () => [
    { type: 'custom', customType: 'fusion.pi.child', data: { id: 'missing' } },
    { type: 'message', id: 'unpriced', message: { role: 'assistant', provider: 'p', model: 'two', usage: { ...usage(10), cost: { total: 0 } } } },
  ] }, modelRegistry: { find: () => undefined } };
  const result = await collectUsage(ctx, dir);
  assert.equal(result.report.total.values.input, 110);
  assert.equal(result.report.models.find(row => row.model === 'p/two')?.missing.cost, 1);
  assert.ok(result.notes.length > 0);
  assert.equal(await readFile(file, 'utf8'), data);
});

test('Pi usage recognizes tiered prices without counting thresholds as prices or recalculating recorded costs', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-pi-usage-tiers-');
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const models = {
    tiered: { cost: { ...zero, tiers: [{ ...zero, input: 2, inputTokensAbove: 100000 }] } },
    flat: { cost: { ...zero, input: 1 } },
    thresholdOnly: { cost: { ...zero, tiers: [{ ...zero, inputTokensAbove: 100000 }] } },
  };
  const entries = Object.keys(models).map(id => {
    const entry = assistant(id, id, 10);
    entry.message.usage.cost = { ...zero, total: 0 };
    return entry;
  });
  entries.push(assistant('recorded', 'tiered', 200000));
  const before = JSON.stringify(entries);
  const ctx: any = { cwd: '/work', sessionManager: { getSessionId: () => 'root', getEntries: () => entries },
    modelRegistry: { find: (_provider: string, id: keyof typeof models) => models[id] } };
  const result = await collectUsage(ctx, dir);
  const tiered = result.report.models.find(row => row.model === 'p/tiered')!;
  assert.equal(tiered.values.cost, 0.1);
  assert.equal(tiered.missing.cost, 0, 'a known zero cost must not become unavailable for a model with paid tiers');
  const flat = result.report.models.find(row => row.model === 'p/flat')!;
  assert.equal(flat.values.cost, 0);
  assert.equal(flat.missing.cost, 0);
  assert.equal(result.report.models.find(row => row.model === 'p/thresholdOnly')?.missing.cost, 1);
  assert.equal(JSON.stringify(entries), before, 'reporting must not recalculate or mutate recorded usage');
});

test('/usage works without Fusion setup and displays a report without changing model or history', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-pi-usage-command-');
  const commands = new Map<string, any>(), notices: string[] = [];
  createFusion({ registerCommand: (name: string, config: any) => commands.set(name, config.handler), registerTool() {}, on() {} } as any, undefined, dir);
  const entries = [assistant('a', 'one', 1234)];
  const before = JSON.stringify(entries);
  await commands.get('usage')('', { cwd: dir, sessionManager: { getSessionId: () => 'root', getEntries: () => entries },
    modelRegistry: { find: () => undefined }, ui: { notify: (text: string) => notices.push(text) } });
  assert.match(notices[0], /1,234/);
  assert.match(notices[0], /\$0\.1000/);
  assert.equal(JSON.stringify(entries), before);
});

const fusionSetup = { type: 'custom', customType: 'fusion.pi.setup', data: { lead: 'p/one', sidekick: 'p/one' } };
const reportCommand = (dir: string) => {
  const commands = new Map<string, any>();
  createFusion({ registerCommand: (name: string, config: any) => commands.set(name, config.handler), registerTool() {}, on() {} } as any, undefined, dir);
  return commands.get('fusion-report');
};
const reportContext = (entries: any[], notices: string[]) => ({ cwd: '/work', sessionManager: { getSessionId: () => 'root', getEntries: () => entries, getBranch: () => entries },
  modelRegistry: { find: () => undefined }, ui: { notify: (text: string) => notices.push(text) } });
// The command reads child histories from the root's private Fusion directory under the agent dir.
const childDir = async (dir: string) => {
  const path = join(dir, 'fusion', createHash('sha256').update('/work').digest('hex'), 'children', 'root');
  await mkdir(path, { recursive: true });
  return path;
};
const writeSession = async (dir: string, id: string, parentSession: string, entries: any[]) => writeFile(join(await childDir(dir), `${id}.jsonl`), [JSON.stringify({ type: 'session', id, cwd: '/work', parentSession }), ...entries.map(entry => JSON.stringify(entry))].join('\n') + '\n');

test('/fusion-report separates lead and sidekick input on the same line when both use one model', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-roles-');
  await writeSession(dir, 'child', 'root', [owner('root'), assistant('c', 'one', 2300)]);
  const notices: string[] = [];
  await reportCommand(dir)('', reportContext([fusionSetup, assistant('a', 'one', 1234)], notices));
  assert.match(notices[0], /Lead[^\n]*1,234/i);
  assert.match(notices[0], /Sidekick[^\n]*2,300/i);
});

test('/fusion-report counts nested valid child ownership once under the root setup', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-nested-');
  await writeSession(dir, 'child', 'root', [owner('root'), assistant('c', 'one', 2300)]);
  await writeSession(dir, 'evidence', 'child', [owner('child'), assistant('d', 'one', 400)]);
  const notices: string[] = [];
  await reportCommand(dir)('', reportContext([fusionSetup, assistant('a', 'one', 1234)], notices));
  assert.match(notices[0], /3,934/);
});

test('/fusion-report before Fusion setup shows root usage without lead or sidekick rows', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-nonfusion-');
  const notices: string[] = [];
  await reportCommand(dir)('', reportContext([assistant('a', 'one', 1234)], notices));
  assert.match(notices[0], /1,234/);
  assert.doesNotMatch(notices[0], /Lead|Sidekick/i);
});

test('/fusion-report repeated runs leave history and session files unchanged', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-repeat-');
  await writeSession(dir, 'child', 'root', [owner('root'), assistant('c', 'one', 2300)]);
  const file = join(await childDir(dir), 'child.jsonl');
  const before = await readFile(file, 'utf8');
  const entries = [fusionSetup, assistant('a', 'one', 1234)];
  const history = JSON.stringify(entries);
  const notices: string[] = [];
  const report = reportCommand(dir);
  await report('', reportContext(entries, notices));
  await report('', reportContext(entries, notices));
  assert.match(notices[1], /Lead[^\n]*1,234/i);
  assert.equal(JSON.stringify(entries), history);
  assert.equal(await readFile(file, 'utf8'), before);
});

test('/fusion-report omits raw prompt text, assistant content, and session paths', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-privacy-');
  await writeSession(dir, 'child', 'root', [owner('root'), assistant('c', 'one', 2300)]);
  const prompt = { type: 'message', id: 'p', message: { role: 'user', content: 'SECRET PROMPT TEXT' } };
  const output = { type: 'message', id: 'r', message: { role: 'assistant', provider: 'p', model: 'one', content: [{ type: 'text', text: 'SECRET OUTPUT TEXT' }], usage: usage(1234) } };
  const notices: string[] = [];
  await reportCommand(dir)('', reportContext([fusionSetup, prompt, output], notices));
  assert.equal(notices[0].includes('SECRET PROMPT TEXT'), false);
  assert.equal(notices[0].includes('SECRET OUTPUT TEXT'), false);
  assert.equal(notices[0].includes(dir), false);
  assert.equal(notices[0].includes('/work'), false);
});

test('/fusion-report ignores mirrored tool results and background result usage', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-mirror-');
  const mirrors = [
    { type: 'message', id: 'mirror', message: { role: 'toolResult', toolName: 'fusion_delegate', usage: usage(9999) } },
    { type: 'custom_message', customType: 'fusion.pi.background-result', details: { usage: usage(9999) } },
  ];
  const notices: string[] = [];
  await reportCommand(dir)('', reportContext([fusionSetup, assistant('a', 'one', 1234), ...mirrors], notices));
  assert.match(notices[0], /Lead[^\n]*1,234/i);
  assert.doesNotMatch(notices[0], /11,233/);
});

test('/fusion-report with incomplete writes and unpriced usage shows no percentage or inferred cost', async () => {
  const dir = await mkdtemp('/tmp/opencode/fusion-report-partial-');
  const file = join(await childDir(dir), 'child.jsonl');
  const data = [{ type: 'session', id: 'child', cwd: '/work', parentSession: 'root' }, owner('root'), assistant('c', 'one', 2300)]
    .map(entry => JSON.stringify(entry)).join('\n') + '\n{"type":';
  await writeFile(file, data);
  const unpriced = { ...usage(1234), cost: { total: 0 } };
  const entries = [fusionSetup, { type: 'message', id: 'a', message: { role: 'assistant', provider: 'p', model: 'one', usage: unpriced } },
    { type: 'custom', customType: 'fusion.pi.child', data: { id: 'missing' } }];
  const notices: string[] = [];
  await reportCommand(dir)('', reportContext(entries, notices));
  assert.match(notices[0], /Lead[^\n]*1,234/i);
  assert.doesNotMatch(notices[0], /%/);
  assert.doesNotMatch(notices[0], /\$\d/);
  assert.equal(await readFile(file, 'utf8'), data);
});
