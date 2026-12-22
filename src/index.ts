import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { appendFile, readFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { homedir } from "node:os";

// Modshift: a small shift ledger for community moderators.
//
// Moderators are usually paid, or judged, on hours nobody records. This plugin
// lets the assistant log a shift from the chat the moderator is already in, and
// report the hours back in plain text. It stores one JSON object per line, so the
// ledger stays readable with cat/grep and can be handed to an employer.
//
// It is deliberately small: it records what it is told, does no rounding tricks,
// and never invents hours. An open shift that is stopped after a restart is
// closed with the time it was actually stopped.

export const DEFAULT_LEDGER = `${homedir()}/.modshift/shifts.jsonl`;

export type Shift = {
  id: string;
  channel: string;
  note: string;
  startedAt: string;
  endedAt: string | null;
};

export function newId(now: Date, seq: number): string {
  return `${now.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${seq}`;
}

// The ledger is append-only: a shift is written when it starts and written again
// when it stops. Later rows win, so a shift is counted once no matter how often it
// was updated, and the file stays easy to audit or hand to an employer.
export function parseLedger(text: string): Shift[] {
  const byId = new Map<string, Shift>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as Shift;
      if (!row || typeof row.startedAt !== "string" || typeof row.channel !== "string") continue;
      const id = typeof row.id === "string" && row.id ? row.id : `${row.channel}@${row.startedAt}`;
      byId.set(id, { ...row, id });
    } catch {
      // A corrupt line should not hide the rest of the ledger.
      continue;
    }
  }
  return [...byId.values()];
}

export function hoursBetween(startIso: string, endIso: string): number {
  const ms = Date.parse(endIso) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.round((ms / 3_600_000) * 100) / 100;
}

export function summarise(shifts: Shift[], sinceIso?: string) {
  const since = sinceIso ? Date.parse(sinceIso) : null;
  const rows = shifts.filter((s) => (since === null ? true : Date.parse(s.startedAt) >= since));
  let total = 0;
  let open = 0;
  const byChannel: Record<string, number> = {};
  for (const s of rows) {
    if (!s.endedAt) {
      open += 1;
      continue;
    }
    const h = hoursBetween(s.startedAt, s.endedAt);
    total += h;
    byChannel[s.channel] = Math.round(((byChannel[s.channel] ?? 0) + h) * 100) / 100;
  }
  return {
    shifts: rows.length,
    openShifts: open,
    totalHours: Math.round(total * 100) / 100,
    byChannel,
  };
}

async function readLedger(path: string): Promise<Shift[]> {
  try {
    return parseLedger(await readFile(path, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function appendLedger(path: string, shift: Shift): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, JSON.stringify(shift) + "\n", "utf8");
}

export default defineToolPlugin({
  id: "modshift",
  name: "Modshift",
  description: "Log community moderation shifts and report the hours worked.",
  configSchema: Type.Object({
    ledgerPath: Type.Optional(
      Type.String({ description: "Where the shift ledger lives. Defaults to ~/.modshift/shifts.jsonl" }),
    ),
  }),
  tools: (tool) => [
    tool({
      name: "modshift_start",
      label: "Start shift",
      description: "Start a moderation shift and record it in the ledger.",
      parameters: Type.Object({
        channel: Type.String({ description: "Channel or community being moderated, e.g. #general on Discord." }),
        note: Type.Optional(Type.String({ description: "What this shift covers." })),
      }),
      outputSchema: Type.Object(
        {
          id: Type.String(),
          channel: Type.String(),
          startedAt: Type.String(),
          ledgerPath: Type.String(),
        },
        { additionalProperties: false },
      ),
      execute: async ({ channel, note }, ctx) => {
        const ledgerPath = (ctx as { ledgerPath?: string } | undefined)?.ledgerPath || DEFAULT_LEDGER;
        const now = new Date();
        const existing = await readLedger(ledgerPath);
        const openShift = existing.find((s) => !s.endedAt);
        if (openShift) {
          throw new Error(
            `A shift in ${openShift.channel} is already open since ${openShift.startedAt}. Stop it before starting another.`,
          );
        }
        const shift: Shift = {
          id: newId(now, existing.length + 1),
          channel,
          note: note ?? "",
          startedAt: now.toISOString(),
          endedAt: null,
        };
        await appendLedger(ledgerPath, shift);
        return { id: shift.id, channel: shift.channel, startedAt: shift.startedAt, ledgerPath };
      },
    }),
    tool({
      name: "modshift_stop",
      label: "Stop shift",
      description: "Close the open moderation shift and return its length in hours.",
      parameters: Type.Object({
        note: Type.Optional(Type.String({ description: "Anything worth recording about the shift." })),
      }),
      outputSchema: Type.Object(
        {
          id: Type.String(),
          channel: Type.String(),
          startedAt: Type.String(),
          endedAt: Type.String(),
          hours: Type.Number(),
        },
        { additionalProperties: false },
      ),
      execute: async ({ note }, ctx) => {
        const ledgerPath = (ctx as { ledgerPath?: string } | undefined)?.ledgerPath || DEFAULT_LEDGER;
        const existing = await readLedger(ledgerPath);
        const openShift = existing.find((s) => !s.endedAt);
        if (!openShift) throw new Error("There is no open shift to stop.");
        const endedAt = new Date().toISOString();
        const closed: Shift = {
          ...openShift,
          endedAt,
          note: note ? (openShift.note ? `${openShift.note}; ${note}` : note) : openShift.note,
        };
        await appendLedger(ledgerPath, closed);
        return {
          id: closed.id,
          channel: closed.channel,
          startedAt: closed.startedAt,
          endedAt,
          hours: hoursBetween(closed.startedAt, endedAt),
        };
      },
    }),
    tool({
      name: "modshift_report",
      label: "Shift report",
      description: "Report recorded shift hours, optionally since a date.",
      parameters: Type.Object({
        since: Type.Optional(
          Type.String({ description: "ISO date to count from, e.g. 2026-12-01. Defaults to the whole ledger." }),
        ),
      }),
      outputSchema: Type.Object(
        {
          shifts: Type.Number(),
          openShifts: Type.Number(),
          totalHours: Type.Number(),
          byChannel: Type.Record(Type.String(), Type.Number()),
          summary: Type.String(),
        },
        { additionalProperties: false },
      ),
      execute: async ({ since }, ctx) => {
        const ledgerPath = (ctx as { ledgerPath?: string } | undefined)?.ledgerPath || DEFAULT_LEDGER;
        const shifts = await readLedger(ledgerPath);
        const stats = summarise(shifts, since);
        const channels = Object.entries(stats.byChannel)
          .map(([name, hours]) => `${name}: ${hours}h`)
          .join(", ");
        const summary =
          `${stats.totalHours}h across ${stats.shifts} shift(s)` +
          (channels ? ` (${channels})` : "") +
          (stats.openShifts ? `, ${stats.openShifts} still open` : "");
        return { ...stats, summary };
      },
    }),
  ],
});
