# deepseek-cost-omp

DeepSeek balance, local spend, and peak/off-peak pricing inside [OMP](https://github.com/can1357/oh-my-pi).

DeepSeek charges full price during peak hours and 50% off-peak. OMP already prices
DeepSeek requests with those windows, but it has no DeepSeek usage provider and no
visible peak/off-peak indicator. This extension fills both gaps:

- `/deepseek` — balance, OMP spend (today / 7d / 30d), current tier, and catalog rates.
- `/deepseek-status auto|always|off` — control a footer segment like
  `DS PEAK · 3h 56m left` or `DS OFF · peak in 5h 56m`.
- Native `/usage` and `omp usage --provider deepseek` — balance plus OMP spend rows for
  today, 7d, and 30d, with a compact ledger note (requests, tokens, cache rate).

## Install

From GitHub:

```sh
omp plugin install github:betizzel/deepseek-cost-omp
```

For local development, link the checkout instead:

```sh
omp plugin link .
```

Restart OMP after installing or linking; `/extensions` opens the Extension Control
Center to confirm it loaded. For development without installing, pass
`-e ./src/extension.ts` to an OMP command.

## Use

```text
/deepseek                    full report in the transcript
/deepseek-status always      show the tier segment on every model
/deepseek-status auto        show it only on the direct deepseek provider (default)
/deepseek-status off         hide it

omp usage --provider deepseek
omp usage --provider deepseek --json
```

The status segment only appears in the interactive TUI, with the host's
`statusLine.showHookStatus` setting on by default. `/deepseek-status` defaults to
`auto` and resets to `auto` when OMP restarts. The segment polls every 2 seconds
and redraws only when the text changes, so switching to a direct DeepSeek model
shows the tier within a couple of seconds; it also updates on every turn start.

## What the numbers mean

**Balance** comes from the only account endpoint an API key can read:

```text
GET https://api.deepseek.com/user/balance
```

A USD balance appears in `/usage` as USD. Non-USD balances (for example CNY
accounts) keep their currency in the row label, like `Balance (CNY)`, and render
their amount as `credits left`.

**Spend** comes from OMP's local ledger (`~/.omp/stats.db` or the host's
configured stats DB path, `messages` table, `provider = 'deepseek'`). OMP stores
each request's token counts and its time-aware `cost_total`, so this is
OMP-observed spend, not DeepSeek's account-wide billing total. Other clients, the
platform web UI, and other machines are not included.

In `/usage`, that ledger appears as three spend rows — today, 7d, and 30d —
each carrying its requests, token split, and cache-hit rate. Empty windows are
omitted, so a quiet account shows only the balance.

**Holiday correction.** OMP's catalog knows the weekday peak windows but not
Chinese public holidays. On a weekday holiday during a nominal peak window the
plugin halves OMP's recorded cost, matching DeepSeek's off-peak rate. Holiday
ranges for 2026 and 2027 come from the State Council notices and live in
`src/schedule.ts`; add 2028 when it is published.

**Rates** come from the loaded OMP model catalog (`ctx.models`), so a catalog
price update flows into the report automatically.

## Peak schedule

Source: <https://api-docs.deepseek.com/quick_start/pricing>

| Tier | When | Price |
| --- | --- | --- |
| Peak | 01:00–04:00 and 06:00–10:00 UTC, Monday–Friday | full |
| Off-peak | all other hours, plus weekends and Chinese public holidays | 50% |

The two windows are 09:00–12:00 and 14:00–18:00 Beijing time. DeepSeek does not
say whether a request crossing a boundary is billed by its start or end time;
leave a few minutes of margin around 01:00, 04:00, 06:00 and 10:00 UTC.

## Scope and limits

- Direct `deepseek` provider only. DeepSeek models served through Mistral Vibe,
  OpenRouter, or another gateway are billed by that gateway, not by DeepSeek's
  peak/off-peak schedule, so they are excluded from spend and from the `auto`
  status segment.
- DeepSeek's official per-day usage and cost endpoints require a
  `platform.deepseek.com` **web login token**, not an API key. They also include
  every client on the account. This plugin deliberately stays on the API-key
  surface and labels spend as OMP-local.
- The key is only sent to `api.deepseek.com`; it is never written to the report
  or logged. The `/deepseek` report is a `custom_message` with
  `excludeFromContext: true`, so it is not sent to the model.
- The balance request runs when OMP refreshes usage reports and when you invoke
  `/deepseek`; both have timeouts and fail soft to `unavailable`.

## Development

```sh
bun install
bun test
bun run typecheck
bun run check:live    # live balance + local spend through OMP's usage CLI
```

The extension has no runtime dependency on `@oh-my-pi/pi-coding-agent`; its
`src/types.ts` declares the small Extension API surface it uses. OMP supplies
`@oh-my-pi/pi-utils` at runtime; it is a devDependency here for tests and
typecheck. `bun:sqlite` reads the local ledger.
