import type { Plugin } from "@opencode/plugin/tui"
import { summarizeUsage, type UsageRecord, type WorkerSpan } from "../shared/usage.mjs"
import { baseModel } from "./context"

const roleLabels: Record<string, string> = { fusion: "Lead", "fusion-sidekick": "Sidekick", "fusion-advisor": "Advisor", "fusion-reviewer": "Reviewer" }
const outcomes = { succeeded: "completed", failed: "failed", interrupted: "cancelled" } as const

export async function collectUsage(client: Pick<Plugin.Context["client"], "session" | "message" | "model">, sessionID: string, location?: Plugin.Context["location"]) {
  const catalog = (await client.model.list({ location })).data
  const records: Array<UsageRecord & { role: string }> = []
  const sessions = new Set([sessionID])
  const agents = new Map<string, string | undefined>(), parents = new Map<string, string>(), idle = new Map<string, number | undefined>()
  const spans: WorkerSpan[] = []
  const turns: Record<string, number> = {}
  const requests = { supervision: 0, progress: 0 }
  const rootEvents: Array<{ input?: string; description?: string }> = [], titles = new Set<string>()
  // Roles come from recorded agent IDs; an evidence sidekick belongs to an advisor or reviewer.
  const role = (agent: string | undefined, session: string) => {
    if (!agent) return "Unattributed"
    if (agent === "fusion-sidekick" && ["fusion-advisor", "fusion-reviewer"].includes(agents.get(parents.get(session) ?? "") ?? "")) return "Evidence sidekick"
    return roleLabels[agent] ?? "Non-Fusion"
  }
  for (const id of sessions) {
    let cursor: string | undefined
    const messages = new Set<string>(), pages = new Set<string>()
    let open: number | undefined
    do {
      const page = await client.message.list({ sessionID: id, limit: 100, ...(cursor ? { cursor } : { order: "asc" }) })
      for (const message of page.data) {
        if (messages.has(message.id)) continue
        messages.add(message.id)
        if (id !== sessionID) {
          // Each prompt in a worker session is an assignment; its idle record ends it.
          if (message.type === "user") open = message.time.created
          if (message.type === "idle" && open !== undefined) {
            spans.push({ id, start: open, end: message.time.created, status: outcomes[message.outcome] })
            open = undefined
          }
          if (message.type === "synthetic" && message.description === "Fusion progress request") requests.progress++
        } else {
          // Inputs are classified after traversal, once direct worker titles are known.
          if (message.type === "user") rootEvents.push({ input: "user input" })
          if (message.type === "synthetic") rootEvents.push({ input: "synthetic", description: message.description })
          if (message.type === "assistant") rootEvents.push({})
        }
        if (message.type === "assistant" && !agents.get(id)) agents.set(id, message.agent)
        if (message.type !== "assistant" && message.type !== "compaction") continue
        const tokens = "tokens" in message ? message.tokens : undefined
        const cost = "cost" in message ? message.cost : undefined
        const model = "model" in message ? message.model : undefined
        if (!tokens && cost === undefined) continue
        const native = model && baseModel(model.id).id
        const priced = model && catalog.some(item => item.providerID === model.providerID && item.id === native && item.cost.length > 0)
        records.push({ role: role(message.type === "assistant" ? message.agent : agents.get(id), id),
          model: model ? `${model.providerID}/${native}` : "Unattributed",
          input: tokens?.input, output: tokens?.output, cacheRead: tokens?.cache.read, cacheWrite: tokens?.cache.write,
          cost: cost !== undefined && (cost > 0 || priced) ? cost : undefined })
      }
      cursor = page.cursor.next ?? undefined
      if (cursor && pages.has(cursor)) throw new Error("Usage message pagination did not advance.")
      if (cursor) pages.add(cursor)
    } while (cursor)
    if (open !== undefined) {
      const ended = idle.get(id)
      spans.push(ended !== undefined && ended >= open ? { id, start: open, status: "unknown" } : { id, start: open, status: "active" })
    }
    pages.clear()
    do {
      const page = await client.session.list({ parentID: id, limit: 100, ...(cursor ? { cursor } : { order: "asc" }) })
      for (const child of page.data) if (child.parentID === id) {
        sessions.add(child.id)
        agents.set(child.id, child.agent)
        parents.set(child.id, id)
        idle.set(child.id, child.time?.idle)
        if (id === sessionID && child.title) titles.add(child.title)
      }
      cursor = page.cursor.next ?? undefined
      if (cursor && pages.has(cursor)) throw new Error("Usage session pagination did not advance.")
      if (cursor) pages.add(cursor)
    } while (cursor)
  }
  // OpenCode delivers a background worker's result as a synthetic input labelled with that worker's title.
  let cause: string | undefined, inTurn = false
  for (const event of rootEvents) {
    if (event.input) {
      cause = event.input === "user input" ? event.input : event.description === "Fusion worker progress" ? "supervision"
        : event.description && titles.has(event.description) ? "worker result" : "other input"
      if (cause === "supervision") requests.supervision++
      inTurn = false
    } else {
      if (cause || !inTurn) turns[cause ?? "unknown"] = (turns[cause ?? "unknown"] ?? 0) + 1
      cause = undefined; inTurn = true
    }
  }
  return { sessions: sessions.size, report: summarizeUsage(records), records, spans, turns, requests }
}
