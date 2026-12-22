# Modshift — an OpenClaw plugin for moderator shift hours

Moderators are paid, or judged, on hours that nobody records. Modshift lets the assistant
log a shift from the chat the moderator is already in, and report the hours back.

Three tools:

| Tool | What it does |
| --- | --- |
| `modshift_start` | Opens a shift for a channel and writes it to the ledger. Refuses to open a second one while another is running. |
| `modshift_stop` | Closes the open shift and returns its length in hours. |
| `modshift_report` | Totals the recorded hours, per channel, optionally since a date. Open shifts are counted separately and never included in the total. |

## Ledger format

One JSON object per line in `~/.modshift/shifts.jsonl` (configurable with `ledgerPath`):

```json
{"id":"20261222023604-1","channel":"#general","note":"evening coverage","startedAt":"2026-12-22T02:36:04.197Z","endedAt":null}
{"id":"20261222023604-1","channel":"#general","note":"evening coverage; quiet shift","startedAt":"2026-12-22T02:36:04.197Z","endedAt":"2026-12-22T05:06:04.197Z"}
```

The file is append-only: a shift is written when it starts and written again when it stops.
Later rows win when the ledger is read, so a shift is counted once, and the file stays easy to
audit, grep or hand to an employer.

## What it cannot do

- It does not talk to Discord, Telegram or any chat platform. The assistant calls the tools; the
  plugin never reads a channel itself.
- It does not verify that work happened. It records what the moderator tells it, and a moderator
  can log a shift that never happened. Treat it as a self-report, not proof.
- No rounding, no billing, no currency. Hours only.
- One open shift at a time, per ledger.

## Build and test

Requires Node 24.16+ or 26.1+.

```bash
npm install
npm test                 # 6 tests: parsing, hour maths, and start/stop/report against a temp ledger
npm run plugin:build     # tsc + openclaw plugins build
npm run plugin:validate  # openclaw plugins validate -> "Plugin modshift is valid."
```

## Status

Built for the OpenClaw Challenge: Round 2 on DEV. The plugin is validated by OpenClaw's own
validator and covered by tests; it has not been run inside a live OpenClaw gateway with a model
attached, because that needs a provider login this build does not have.
