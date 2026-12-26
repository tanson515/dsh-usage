# dsh-go-quota

[简体中文](README.md) | English

OpenCode Go usage panel for DeepSeek Harness (DSH). Open **Settings → Usage** to see:

- **Official OpenCode Go quota**: used percentage, reset time and rate-limit status for the rolling 5-hour / weekly / monthly windows;
- **Local token statistics**: uncached input / output / cache read / cache write, cache hit rate, sessions and usage by day (this machine's DSH sessions only, all accounts combined; other agents are not included);
- **Official Console usage by model**: the OpenCode Console usage export for each account (workspace-wide, covering every member and agent on the account): monthly limit, official cost, share of limit (official cost ÷ that model's monthly limit), requests; aggregated by the account's own billing period (UTC-day approximation), with a total row;
- **Retired / free models are never dropped**: retired models or models without a current monthly limit keep their official cost, are labelled "retired" and do not count toward the share total; free models are labelled "Free" at $0;
- **One-click Go model list refresh**: pulls the latest catalog from the official `/inference/go/v1/models` and updates `llm-pi-ai` through Config Editor. Models already known to the installed catalog are written to `opencode-go`; models newer than the installed DSH 0.3 catalog go to plugin-managed separate routes (`opencode-go-extra-*`) and move back automatically once DSH knows them. Models with an undetermined protocol are skipped with a panel notice instead of failing the whole refresh;
- **Reconciliation**: the local token card shows "in this period / outside period & unallocated / all history", so that in-period + outside = all;
- **Multi-account switching**: discovers `OPENCODE_GO_API_KEY`, `OPENCODE_GO_API_KEY_2`, … in `.credentials.yaml`; top tabs switch accounts to see each plan's quota and model usage; merges several protocol routes of one account (e.g. `opencode-go-2/-3/-4`) by the provider's `apiKeyEnv`; the local token card is the sum across accounts. Credentials are re-read on every refresh; replacing a key needs no restart.

Data comes from the local session cache (`$DSH_HOME/storages/session_projcache` and session logs) and official OpenCode APIs: quota is cached for up to 30 seconds and official Console usage per account for 5 minutes (manual refresh forces a new pull). The panel is read-only and uploads no local data.

## Installation

From the plugin market (Discover):

```sh
dsh plugin add dsh-go-quota
```

Or from this repository's directory:

```sh
dsh plugin add github:tanson515/dsh-usage
```

After installing, restart/refresh DSH and open **Settings → Usage** (no Host restart needed; it is hot-loaded).

## Requirements

- DSH runtime `>= 0.2.3` (Settings routes use DSH's host-authenticated Connection Fetch `/api` channel);
- Configure `OPENCODE_GO_API_KEY` in `$DSH_HOME/.credentials.yaml` (the API key of an OpenCode Go subscription; optional `_2`/`_3`… for more accounts). Without a key the panel still opens, but shows only local statistics and the official quota block explains that the key is missing.
- **The key needs the `usage:read` scope**: the "Official Console usage by model" card calls `usage/export`; without the scope it shows a 403 hint. To enable it without creating or replacing a key: OpenCode Console → **API → Service accounts** → the account → **Sign-in methods** near the bottom of the page → the key's `…` → **Edit…** → **Custom** permissions → keep **Models: Callable**, set **Workspace management → Usage** to **Read only** → **Save**. Do not choose the preset "Read only": it removes the ability to call models.

## Panel notes

- Official quota API: `GET https://opencode.ai/zen/go/v1/usage` (Bearer key);
- Official Console usage: `GET https://opencode.ai/console/api/v2/usage/export?range=90d` (Bearer key, needs `usage:read`). The CSV aggregates the whole workspace by **UTC day** across members and service accounts; only `provider === "opencode-go"` is counted, filtered to the UTC start day of that account's own billing period (one month before `monthly.resetsAt`, keeping `day >= startDay`). Usage from the previous period before the reset time (00:00–reset time) on the first day is therefore included: this is an **approximation** (measured: go-2 differs from the official meter by ~0.02pp; go by ~1.8pp because its reset is at 04:47Z). The official monthly quota remains authoritative on the top card / official API;
- Model catalog: `GET https://opencode.ai/inference/go/v1/models` (monthly limit from `go.monthly_usage.go`);
- Local statistics source: `$DSH_HOME/storages/session_projcache/sessions/*.json` and session logs (zstd); the local token card contains this machine's DSH only, all accounts combined, without other agents;
- Official cost sums the export's `cost_micro_cents` / `cost_usd` (all workspace members and service accounts, official multipliers included); "share of limit" = official cost ÷ that model's monthly limit; the total is the sum of model shares and broadly matches the official monthly quota at the top, with a possible 1–2pp difference (see above);
- Caching: official quota up to 30 seconds; official Console usage per account for 5 minutes; clicking Refresh sends `?refresh=1` to force a new pull; on failure the last successful data for the same period is kept with a stale notice, otherwise an error is shown; a 403 / missing scope shows instructions to add the scope;
- Accounts: each account has its own billing period (e.g. go on the 19th at 04:47Z, go-2 on the 24th at 05:14Z); the Console table is per account; the local token card cannot be split by account and is labelled "all accounts combined";
- Free models (no monthly limit) show official cost $0 and share "—" and use no quota; retired models keep their official cost but are excluded from the share total; the model table lists only Go models with requests in the current period; non-Go providers (`opencode`) are excluded from the Go quota table;
- Separate routes: DSH 0.3's pi-ai validation rejects models that the built-in catalog does not know when the provider spans multiple API protocols. New such models from the official catalog appear first under an `opencode-go-extra-<protocol>` group (e.g. `OpenCode Go · extra (Responses)`); this is not double billing;
- The billing period is one month before the official `monthly.resetsAt`; if the official quota API is unavailable, the local token card falls back to the local calendar month and the official Console card shows the official last 30 days with a note.

## Release history

- **1.2.2** (2026-12-26): model usage now uses the official OpenCode Console usage export (workspace-wide, covering every agent); removed the local estimated cost display; aggregates by each account's own billing period (UTC-day approximation) with official cost, share of limit and a total row; fixed the legacy `summarizeModelRows` bug where a model on multiple routes kept only the last route's cost; adds a `consoleUsage` payload field. See [CHANGELOG.md](CHANGELOG.md).
- **1.2.1** (2026-12-22): the Settings → Usage backend routes moved to DSH's host-authenticated Connection Fetch channel (`/api/dsh-usage/*`, requires DSH `>= 0.2.3`); features and appearance unchanged. See [CHANGELOG.md](CHANGELOG.md).
- **1.2.0** (2026-12-17): multi-account switching (accounts are discovered from `OPENCODE_GO_API_KEY` / `_2`… in `.credentials.yaml` and several protocol routes of one account are merged by `apiKeyEnv`); fixed the DSH 0.3 "Refresh model list" rejecting the whole set because of models newer than the installed catalog — those now live on plugin-managed separate routes `opencode-go-extra-*`, move back after the catalog catches up, and the panel reports them and any skipped models. See [CHANGELOG.md](CHANGELOG.md).
- **1.1.0**: fixed "Refresh model list" reporting `maxTokens expected number >= 1 but got 0` (upstream catalog contains decision / embedding models; non-chat models and non-positive limits are filtered out); the quota card keeps retired models for the current period, marks them "retired" and clears them when the next period starts; the token card adds the in-period / out-of-period / all-history reconciliation; fallback period is the local calendar month when the official quota API is unavailable.
- **1.0.0**: first release.

## Development

```sh
# Local link install (in a DSH profile)
dsh plugin add link:/path/to/this/repo
```

Structure:

| File | Role |
|---|---|
| `index.js` | Host half: provides the host-authenticated HTTP routes `/api/dsh-usage/state` and `/api/dsh-usage/refresh-models` |
| `client.js` | Client half: registers the Settings → Usage section and polls the host snapshot |
| `cordis.patch.yml` | bundle manifest: inserts the `dsh-go-quota` row into the loader |
| `locale/*.json` | Chinese / English metadata copy |
| `CHANGELOG.md` | Version history (including root cause, verification and compatibility notes) |
| `docs/PRD.md` | 1.2.2 requirement confirmation, official Console usage definitions and acceptance notes |

The Host half uses only Node builtins with no third-party dependencies; the Client half takes React from the browser module table and bundles no extra dependencies.

## Disclaimer

Community-maintained; not affiliated with OpenCode / Anomaly. OpenCode Go is their subscription service; fees and quotas are as officially reported. The plugin reads DSH data and session logs locally and uses the key in `.credentials.yaml` to make read-only queries to official OpenCode endpoints; it uploads no local data to any third party.

## License

MIT © 2026 tanson515

## Documentation changelog

- 2026-12-26: Added this complete English README (`README.en.md`) and a language switch at the top of both READMEs; the GitHub Release v1.2.2 notes and repository description are bilingual too. No functional or published-package changes (npm 1.2.2 is unchanged). Basis: owner request 2026-12-26 (“github上需要写中英文双版面的说明”).
