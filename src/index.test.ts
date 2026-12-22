import { describe, expect, it, beforeEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import entry, { hoursBetween, parseLedger, summarise } from "./index.js";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";

const meta = getToolPluginMetadata(entry);

// The plugin registers its tools with the host through api.registerTool. Capture them
// the way the host would, so the tests exercise the real registered execute functions.
function toolsFor(config: Record<string, unknown> = {}) {
  const captured: Record<string, { execute: (a: any, b?: any) => Promise<any> }> = {};
  (entry as unknown as { register: (api: any) => void }).register({
    pluginConfig: config,
    registerTool: (tool: any) => {
      captured[tool.name] = tool;
    },
  });
  return captured;
}

describe("modshift metadata", () => {
  it("declares its three tools", () => {
    expect((meta?.tools ?? []).map((t) => t.name).sort()).toEqual([
      "modshift_report",
      "modshift_start",
      "modshift_stop",
    ]);
  });
});

describe("ledger parsing", () => {
  it("ignores blank and corrupt lines", () => {
    const text = [
      JSON.stringify({ id: "a", channel: "#general", note: "", startedAt: "2026-12-22T10:00:00.000Z", endedAt: "2026-12-22T12:00:00.000Z" }),
      "",
      "{not json",
      JSON.stringify({ id: "b", channel: "#help", note: "x", startedAt: "2026-12-22T13:00:00.000Z", endedAt: null }),
    ].join("\n");
    const rows = parseLedger(text);
    expect(rows).toHaveLength(2);
    expect(rows[1].endedAt).toBeNull();
  });

  it("computes hours and refuses negative spans", () => {
    expect(hoursBetween("2026-12-22T10:00:00.000Z", "2026-12-22T11:30:00.000Z")).toBe(1.5);
    expect(hoursBetween("2026-12-22T12:00:00.000Z", "2026-12-22T11:00:00.000Z")).toBe(0);
  });

  it("summarises closed shifts, keeps open ones separate and filters by date", () => {
    const rows = parseLedger(
      [
        JSON.stringify({ id: "a", channel: "#general", note: "", startedAt: "2026-12-20T10:00:00.000Z", endedAt: "2026-12-20T12:00:00.000Z" }),
        JSON.stringify({ id: "b", channel: "#general", note: "", startedAt: "2026-12-21T10:00:00.000Z", endedAt: "2026-12-21T11:00:00.000Z" }),
        JSON.stringify({ id: "c", channel: "#help", note: "", startedAt: "2026-12-22T10:00:00.000Z", endedAt: null }),
      ].join("\n"),
    );
    const all = summarise(rows);
    expect(all.shifts).toBe(3);
    expect(all.totalHours).toBe(3);
    expect(all.openShifts).toBe(1);
    expect(all.byChannel["#general"]).toBe(3);

    const recent = summarise(rows, "2026-12-21T00:00:00.000Z");
    expect(recent.shifts).toBe(2);
    expect(recent.totalHours).toBe(1);
  });
});

describe("start, stop and report against a real ledger file", () => {
  let dir = "";
  let config: { ledgerPath: string };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "modshift-"));
    config = { ledgerPath: join(dir, "shifts.jsonl") };
  });

  it("records a shift, refuses a second open one, then closes and reports it", async () => {
    const start = (await toolsFor(config).modshift_start.execute(undefined, { channel: "#general", note: "evening coverage" })).details;
    expect(start.channel).toBe("#general");
    expect(start.ledgerPath).toBe(config.ledgerPath);

    await expect(toolsFor(config).modshift_start.execute(undefined, { channel: "#help" })).rejects.toThrow(/already open/);

    const stop = (await toolsFor(config).modshift_stop.execute(undefined, { note: "quiet shift" })).details;
    expect(stop.channel).toBe("#general");
    expect(stop.hours).toBeGreaterThanOrEqual(0);
    expect(stop.endedAt).toBeTruthy();

    const report = (await toolsFor(config).modshift_report.execute(undefined, {})).details;
    expect(report.shifts).toBe(1);
    expect(report.openShifts).toBe(0);
    expect(report.summary).toContain("#general");

    const raw = await readFile(config.ledgerPath, "utf8");
    expect(raw.trim().split("\n")).toHaveLength(2); // one start line, one closed line
    await rm(dir, { recursive: true, force: true });
  });

  it("says so plainly when there is nothing to stop", async () => {
    await expect(toolsFor(config).modshift_stop.execute(undefined, {})).rejects.toThrow(/no open shift/i);
    await rm(dir, { recursive: true, force: true });
  });
});
