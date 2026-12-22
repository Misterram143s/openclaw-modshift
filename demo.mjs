// A real run of the plugin's tools, the way the gateway calls them.
// Seed rows are written first so the report has history; every start/stop/report
// below goes through the plugin's own code.
import { mkdir, writeFile, rm } from "node:fs/promises";
import { dirname } from "node:path";

const ledger = "/tmp/modshift-demo/shifts.jsonl";
await rm("/tmp/modshift-demo", { recursive: true, force: true });
await mkdir(dirname(ledger), { recursive: true });

const seed = [
  { id: "20261220180000-1", channel: "#support", note: "evening queue", startedAt: "2026-12-20T18:00:00.000Z", endedAt: "2026-12-20T21:30:00.000Z" },
  { id: "20261221140000-2", channel: "#general", note: "weekend coverage", startedAt: "2026-12-21T14:00:00.000Z", endedAt: "2026-12-21T16:45:00.000Z" },
];
await writeFile(ledger, seed.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");

const mod = await import("./dist/index.js");
const plugin = mod.default ?? mod;

// Register the plugin exactly the way the gateway does: it hands us registerTool
// and our config. Nothing here reaches into the plugin's internals.
const byName = new Map();
plugin.register({
  pluginConfig: { ledgerPath: ledger },
  registerTool: (def) => byName.set(def.name, def),
});
console.log("plugin:", plugin.id, "| tools:", [...byName.keys()].join(", "));

const ctx = { ledgerPath: ledger };
const call = async (name, params) => {
  console.log(`\n> ${name} ${JSON.stringify(params)}`);
  try {
    // The registered handler takes (toolCall, args, signal, onUpdate): the SDK wraps
    // our execute(args, config) behind that. Call it the way the gateway does.
    const out = await byName.get(name).execute({ toolCallId: "demo-" + name }, params, undefined, () => {});
    console.log(JSON.stringify(out, null, 2));
    return out;
  } catch (err) {
    console.log("refused:", err.message);
    return null;
  }
};

await call("modshift_start", { channel: "#support", note: "morning queue" });
await call("modshift_start", { channel: "#general" });
await call("modshift_stop", { note: "two escalations, one ban" });
await call("modshift_report", {});
console.log("\nledger on disk:");
console.log((await (await import("node:fs/promises")).readFile(ledger, "utf8")).trim());
