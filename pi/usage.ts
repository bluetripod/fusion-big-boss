import { readdir, readFile } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionContext, FileEntry, SessionEntry } from '@earendil-works/pi-coding-agent';
import { summarizeUsage, type UsageRecord, type WorkerSpan } from '../shared/usage.mjs';
import { splitRuns } from './viewer.ts';
import type { ChildRole } from './worker.ts';

const roleLabels: Record<string, string> = { sidekick: 'Sidekick', advisor: 'Advisor', reviewer: 'Reviewer' };
const inputCauses: Record<string, string> = { 'fusion.pi.background-result': 'worker result', 'fusion.pi.supervision': 'supervision' };

export async function collectUsage(ctx: ExtensionContext, dir: string, live: ReadonlySet<string> = new Set()) {
  const root = ctx.sessionManager.getSessionId();
  const sessions = new Map<string, readonly SessionEntry[]>([[root, ctx.sessionManager.getEntries()]]);
  const children = new Map<string, { parent: string; entries: SessionEntry[]; role: string }>();
  const notes: string[] = [];
  let files: Dirent[];
  try { files = await readdir(dir, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; files = []; }
  // Read only: SessionManager.open can repair files. Do not count result-message copies of child usage.
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
    try {
      const text = await readFile(join(dir, file.name), 'utf8');
      const lines = text.split('\n');
      const entries: FileEntry[] = [];
      for (let index = 0; index < lines.length; index++) {
        if (!lines[index].trim()) continue;
        try { entries.push(JSON.parse(lines[index])); }
        catch (error) {
          if (index !== lines.length - 1) throw error;
          notes.push('An unfinished child history write was omitted; totals may be incomplete.');
        }
      }
      const header = entries[0];
      if (header?.type !== 'session' || header.cwd !== ctx.cwd || !header.parentSession) continue;
      const owner = entries.find(entry => entry?.type === 'custom' && entry.customType === 'fusion.pi.owner');
      const marker = owner?.type === 'custom' ? owner.data as { root?: string; caller?: string; role?: string } | undefined : undefined;
      if (marker?.root !== header.parentSession || (marker.caller ?? marker.root) !== header.parentSession
        || !['sidekick', 'advisor', 'reviewer'].includes(marker.role ?? '')) continue;
      children.set(header.id, { parent: header.parentSession, role: marker.role!,
        entries: entries.filter((entry): entry is SessionEntry => !!entry && entry.type !== 'session') });
    } catch {
      notes.push('A child history could not be read; totals may be incomplete.');
    }
  }
  for (const id of sessions.keys()) {
    for (const [child, data] of children) if (data.parent === id && !sessions.has(child)) sessions.set(child, data.entries);
  }
  const records: Array<UsageRecord & { role: string }> = [];
  const expected = new Set<string>();
  const spans: WorkerSpan[] = [];
  const turns: Record<string, number> = {};
  const delivered = { supervision: 0, results: 0 };
  for (const [session, entries] of sessions) {
    const child = children.get(session);
    // Root usage is Lead only while a Fusion setup is active on this branch.
    let role = child ? child.parent === root ? roleLabels[child.role] : 'Evidence sidekick' : 'Non-Fusion';
    let cause: string | undefined, inTurn = false;
    if (child) {
      const messages = entries.flatMap(entry => entry.type === 'message' ? [entry.message]
        : entry.type === 'custom_message' && entry.customType === 'fusion.pi.outcome'
          ? [{ role: 'custom' as const, customType: entry.customType, content: entry.content, details: entry.details, display: false, timestamp: Date.parse(entry.timestamp) }] : []);
      const runs = splitRuns(messages, { role: child.role as ChildRole, sessionID: session });
      runs.forEach((run, index) => {
        const current = index === runs.length - 1 && live.has(session);
        spans.push({ id: session, start: run.startedAt, end: current ? undefined : run.endedAt,
          status: current ? 'active' : run.status === 'done' ? 'completed' : run.status === 'failed' ? 'failed'
            : run.error === 'No final response recorded' ? 'unknown' : 'cancelled' });
      });
    }
    for (const entry of entries) {
      if (entry.type === 'custom' && ['fusion.pi.child', 'fusion.pi.evidence-sidekick'].includes(entry.customType)) {
        const id = (entry.data as { id?: unknown } | undefined)?.id;
        if (typeof id === 'string') expected.add(id);
      }
      if (!child && entry.type === 'custom' && entry.customType === 'fusion.pi.setup') role = 'Lead';
      if (!child && entry.type === 'custom' && entry.customType === 'fusion.pi.disabled') role = 'Non-Fusion';
      if (!child && entry.type === 'custom_message') {
        cause = inputCauses[entry.customType] ?? 'other input'; inTurn = false;
        if (entry.customType === 'fusion.pi.supervision') delivered.supervision++;
        if (entry.customType === 'fusion.pi.background-result') delivered.results++;
      }
      if (!child && entry.type === 'message' && entry.message.role === 'user') { cause = 'user input'; inTurn = false; }
      if (!child && entry.type === 'message' && entry.message.role === 'assistant') {
        if (cause || !inTurn) { const key = cause ?? 'unknown'; turns[key] = (turns[key] ?? 0) + 1; }
        cause = undefined; inTurn = true;
      }
      let model = 'Unattributed', usage, priced = false;
      if (entry.type === 'message' && entry.message.role === 'assistant' || entry.type === 'usage') {
        const source = entry.type === 'usage' ? entry : entry.message;
        if (!('provider' in source)) continue;
        const id = 'responseModel' in source ? source.responseModel ?? source.model : source.model;
        model = `${source.provider}/${id}`;
        usage = source.usage;
        const native = ctx.modelRegistry.find(source.provider, id);
        priced = !!native && [native.cost, ...(native.cost.tiers ?? [])].some(cost =>
          [cost.input, cost.output, cost.cacheRead, cost.cacheWrite].some(rate => rate > 0));
      } else if (entry.type === 'compaction' || entry.type === 'branch_summary') usage = entry.usage;
      else if (entry.type === 'message' && entry.message.role === 'toolResult' && entry.message.toolName !== 'fusion_delegate') usage = entry.message.usage;
      if (!usage) continue;
      records.push({ role, model, input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite,
        cost: usage.cost?.total > 0 || priced ? usage.cost?.total : undefined });
    }
  }
  const missing = [...expected].filter(id => !sessions.has(id)).length;
  if (missing) notes.push(`${missing} referenced subagent session(s) unavailable; totals are partial.`);
  return { sessions: sessions.size, report: summarizeUsage(records), notes: [...new Set(notes)], records, spans, turns, delivered };
}
