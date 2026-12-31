export const progressRequest = 'Give a concise progress update, including any blocker and the detail needed to understand it. Avoid unnecessary logs or task repetition. Continue your assigned work.';

function clean(value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ').trim();
}

function render(records, time) {
  const ordered = [...records].sort((a, b) =>
    Number(b.quiet || b.unavailable || b.observation.status === 'blocked') -
    Number(a.quiet || a.unavailable || a.observation.status === 'blocked'));
  return ordered.map(({ observation, quiet, unavailable }) => {
    const elapsed = Math.floor(Math.max(0, time - observation.startedAt) / 1000);
    const age = Number.isFinite(elapsed) ? `${elapsed}s` : 'unknown age';
    const state = clean(observation.status) || 'unknown';
    const flags = `${unavailable ? 'request unavailable; ' : ''}${quiet ? 'no observed progress; ' : ''}`;
    const unknown = observation.version === undefined ? '; progress unknown' : '';
    const prefix = `${clean(observation.id)} ${age} ${flags}${state}${unknown}`;
    const activity = clean(observation.activity);
    return `${prefix}${activity ? `: ${activity}` : ''}`;
  }).join('\n');
}

// Healthy states never wake an owner by themselves; other states need attention.
const steady = new Set(['running', 'idle', 'waiting for workers']);
const reminderMinutes = [2, 4, 8, 15];
// One second of slack keeps timer jitter from postponing a reminder by a whole sample.
const reminderGap = step => reminderMinutes[Math.min(step, reminderMinutes.length - 1)] * 60000 - 1000;

function attention(observation, quiet) {
  if (observation.version === undefined) return 'unknown';
  if (!steady.has(observation.status)) return `status:${observation.status}`;
  return quiet && observation.status === 'running' ? 'quiet' : undefined;
}

// notify(owner, text, alert) runs on every sample so adapters can refresh state
// for busy owners. Only alert === true may wake an owner. An alert result of
// false (or a throw) means it was not admitted and stays due while current.
export function createSupervisor({ sample, notify, request, now = () => Date.now(), schedule = setInterval, unschedule = clearInterval }) {
  let timer;
  let active = false;
  let generation = 0;
  let busy;
  let owners = new Map();
  let outage = new Map();

  function stop() {
    active = false;
    generation++;
    if (timer !== undefined) unschedule(timer);
    timer = undefined;
    owners = new Map();
    outage = new Map();
    busy = undefined;
  }

  async function deliver(owner, text, alert) {
    try { return await notify(owner, text, alert) !== false; } catch { return false; }
  }

  async function tick() {
    if (!active || busy) return;
    const token = {};
    busy = token;
    const current = generation;
    const live = () => active && generation === current;
    try {
      let observations;
      try {
        observations = await sample();
      } catch {
        for (const owner of owners.keys()) {
          if (!live()) return;
          const time = now();
          const state = outage.get(owner) ?? { step: 0, due: time };
          outage.set(owner, state);
          const alert = time >= state.due;
          if (await deliver(owner, 'worker status unavailable', alert) && alert && live()) {
            state.due = time + reminderGap(state.step++);
          }
        }
        return;
      }
      if (!live()) return;
      outage = new Map();
      if (!observations.length) {
        stop();
        return;
      }

      const time = now();
      const next = new Map();
      for (const observation of observations) {
        const previous = owners.get(observation.owner)?.get(observation.id);
        const quiet = observation.version !== undefined && previous?.version !== undefined &&
          observation.version === previous.version;
        const reason = attention(observation, quiet);
        const continuing = reason !== undefined && previous?.reason === reason;
        const record = {
          observation,
          version: observation.version,
          quiet,
          outstanding: quiet && previous.outstanding,
          unavailable: quiet && previous.unavailable,
          reason,
          step: continuing ? previous.step : 0,
          due: continuing ? previous.due : time,
        };
        if (!next.has(observation.owner)) next.set(observation.owner, new Map());
        next.get(observation.owner).set(observation.id, record);
      }
      owners = next;

      for (const [owner, records] of next) {
        for (const record of records.values()) {
          if (!live()) return;
          const observation = record.observation;
          if (record.quiet && !record.outstanding && observation.status === 'running' && observation.requestable === true) {
            record.outstanding = true;
            try {
              record.unavailable = await request(observation, progressRequest) !== true;
            } catch {
              record.unavailable = true;
            }
            if (!live()) return;
          }
        }
        if (!live()) return;
        const due = [...records.values()].filter(record => record.reason !== undefined && time >= record.due);
        const admitted = await deliver(owner, render([...records.values()], now()), due.length > 0);
        if (!live()) return;
        if (admitted) for (const record of due) record.due = time + reminderGap(record.step++);
      }
    } finally {
      if (busy === token) busy = undefined;
    }
  }

  function start() {
    if (active) return;
    active = true;
    const current = ++generation;
    timer = schedule(() => {
      if (active && generation === current) return tick();
    }, 60000);
    timer?.unref?.();
  }

  return { start, stop, tick };
}
