/**
 * dsh-go-quota — Host half.
 *
 * Serves two JSON endpoints consumed by the Client half's Settings → Usage panel:
 *
 *  - `GET /api/dsh-usage/state` — read-only snapshot:
 *      1. OpenCode Go plan quota from `https://opencode.ai/zen/go/v1/usage`
 *         (official rolling/weekly/monthly percentages, key bearer token).
 *      2. Local token totals from the session projection cache under
 *         `$DSH_HOME/storages/session_projcache/sessions/*.json`.
 *      3. Local per-model usage rows (the legacy `models` block, kept for API
 *         compatibility and token reconciliation), aggregated from the session
 *         logs and priced with the official Go model catalog.
 *      4. Official Console usage by model for each account, exported as CSV by
 *         `https://opencode.ai/console/api/v2/usage/export` (workspace-wide,
 *         UTC-day granularity; needs `usage:read` on the key). The model
 *         allowance card now reads this instead of local estimates.
 *
 *  - `POST /api/dsh-usage/refresh-models` — pull the current official Go model
 *    catalog once and rewrite the `llm-pi-ai` profile config through the Config
 *    Editor, so newly listed models appear and removed ones disappear without
 *    hand-editing `cordis.patch.yml`. The primary plan keeps the
 *    `opencode-go` + `opencode-go-extra-*` split; every numbered plan in
 *    `.credentials.yaml` receives the same protocol-grouped list copied onto
 *    its own four routes (missing routes are created, never probed per plan).
 *
 * The API key is re-read on every refresh, so replacing it in
 * `.credentials.yaml` is followed without restarting the Host. The key itself
 * never leaves this file: payloads carry a fingerprint only.
 *
 * Node builtins only; no dependencies, no timers of its own.
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** Loader row name; also the module id the Client artifact registers under. */
export const name = 'dsh-go-quota'

/** Settings page routes use DSH's owner-authenticated Connection Fetch channel. */
export const inject = ['connection']

/** Credential reference in `.credentials.yaml`. */
const CREDENTIAL_REF = 'OPENCODE_GO_API_KEY'

/** Official Go usage endpoint (verified: 200 with a plain bearer token). */
const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'

/** Official Go model catalog (id, name, limits, token prices). */
const CATALOG_URL = 'https://opencode.ai/inference/go/v1/models'

/** Official Zen catalog, used for the local shim's free-model list. */
const ZEN_CATALOG_URL = 'https://opencode.ai/zen/v1/models'

/** Loader entry carrying the pi-ai multi-provider config. */
const LLM_ENTRY_ID = 'llm-pi-ai'

/** Settings namespace under which the pi-ai adapter registers model discovery. */
const PI_AI_SETTINGS_NAMESPACE = 'llm-pi-ai'

/** Provider id of the auto-managed full Go catalog. */
const GO_PROVIDER_ID = 'opencode-go'

/** Provider id of the shim-backed Zen free list, when present. */
const ZEN_PROVIDER_ID = 'opencode-zen-free'

/** Official Go catalog protocol key -> Harness pi-ai wire protocol. */
const GO_API_FOR_PROTOCOL = Object.freeze({
  'chat-completions': 'openai-completions',
  'responses': 'openai-responses',
  'messages': 'anthropic-messages',
  'generate-content': 'google-generative-ai',
  'interactions': 'google-generative-ai',
})

/** Provider-id prefix of the plugin-managed routes for catalog models newer than DSH's own catalog. */
const EXTRA_ROUTE_PREFIX = 'opencode-go-extra-'

/** Display-name prefix that marks a plug-in-managed extra route. */
const EXTRA_DISPLAY_PREFIX = 'OpenCode Go · extra'

/** Credential reference pattern for numbered (non-primary) OpenCode Go plans. */
const PLAN_REF_PATTERN = /^OPENCODE_GO_API_KEY_(\d+)$/

/**
 * Wire protocols a numbered plan's routes can serve, in creation order.
 * `label` builds the display name; `baseURL` is only the last-resort default
 * when the profile has no existing Go route of the same protocol to copy from.
 * Note: the official catalog's `messages` base_url ends with `/v1`, while the
 * pi-ai anthropic-messages route (and the profile's opencode-go-N-anthropic
 * routes) use the root without `/v1`.
 */
const PLAN_PROTOCOLS = Object.freeze([
  Object.freeze({ api: 'openai-completions', suffix: '', label: 'Chat', baseURL: 'https://opencode.ai/inference/go/openai/v1' }),
  Object.freeze({ api: 'openai-responses', suffix: '-responses', label: 'Responses', baseURL: 'https://opencode.ai/inference/go/openai/v1' }),
  Object.freeze({ api: 'anthropic-messages', suffix: '-anthropic', label: 'Qwen', baseURL: 'https://opencode.ai/inference/go/anthropic' }),
  Object.freeze({ api: 'google-generative-ai', suffix: '-gemini', label: 'Gemini', baseURL: 'https://opencode.ai/inference/go/google/v1beta' }),
])

const PLAN_PROTOCOL_BY_API = new Map(PLAN_PROTOCOLS.map((protocol) => [protocol.api, protocol]))

/** Thinking levels accepted by the pi-ai `reasoningEfforts` model field. */
const GO_REASONING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** Serve a cached quota/token snapshot for this long. */
const CACHE_TTL_MS = 30_000

/** The model usage scan is heavier; keep its own snapshot a bit longer. */
const MODEL_CACHE_TTL_MS = 60_000

/** The model catalog changes rarely; one hour is plenty. */
const CATALOG_TTL_MS = 60 * 60 * 1000

/** Official Console usage export (CSV per UTC day / user / provider / model; needs `usage:read`). */
const CONSOLE_USAGE_URL = 'https://opencode.ai/console/api/v2/usage/export'

/** Console usage is reported by whole UTC days and changes slowly; cache five minutes. */
const CONSOLE_USAGE_TTL_MS = 5 * 60 * 1000

/** Console export is a larger read; allow a little longer than the quota calls. */
const CONSOLE_USAGE_TIMEOUT_MS = 20_000

/** Per-attempt network timeout. */
const REQUEST_TIMEOUT_MS = 15_000

/** Attempts for one refresh; the network on this machine drops single packets. */
const MAX_ATTEMPTS = 3

/** Delay between attempts. */
const RETRY_DELAY_MS = 2_000

/** How many day rows the payload keeps (the panel shows at most ten). */
const MAX_DAY_ROWS = 10

/** Skip session logs above this size; one pathological file must not hang the panel. */
const MAX_SESSION_LOG_BYTES = 128 * 1024 * 1024

/** Local reporting timezone for the day buckets. */
const DAY_TIME_ZONE = 'Asia/Shanghai'

/** Token counters summed across sessions. */
const TOKEN_KEYS = Object.freeze([
  'uncachedInputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
])

/** zstd frame magic, little-endian `0xFD2FB528`. DSH appends one frame per write. */
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The Harness home directory: `DSH_HOME`, else the default below the user profile. */
function dshHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.length > 0) return configured
  return join(homedir(), '.dsh')
}

/** Zero counters with the stable token-key shape. */
function zeroTotals() {
  const totals = {}
  for (const key of TOKEN_KEYS) totals[key] = 0
  return totals
}

/** Human message of an unknown thrown value. */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * Read the current Go API key. Always re-read, never cached: swapping the key in
 * `.credentials.yaml` must take effect on the next refresh.
 * @returns the key text, or a reason code when there is none.
 */

/**
 * Every OpenCode Go account the credentials file declares, primary key first.
 *
 * The primary key is `OPENCODE_GO_API_KEY`; further plans use numbered
 * suffixes (`OPENCODE_GO_API_KEY_2`, `..._3`, ...), each spending through the
 * matching `opencode-go-N` provider route. A file with one key therefore yields
 * one account, which is the pre-multi-account shape.
 * @returns the accounts, plus a reason when none could be read.
 */

/**
 * Every OpenCode Go account the credentials file declares, primary key first.
 *
 * The primary key is `OPENCODE_GO_API_KEY`; further plans use numbered
 * suffixes (`OPENCODE_GO_API_KEY_2`, `..._3`, ...). One plan can power several
 * LLM routes (one per wire protocol), so each account carries every route its
 * key is configured for; the naming convention is the fallback when the profile
 * configuration cannot be read.
 * @param providerMap - credential reference -> provider ids, from the LLM config.
 * @returns the accounts, plus a reason when none could be read.
 */
async function readAccounts(providerMap) {
  let text
  try {
    text = await readFile(join(dshHome(), '.credentials.yaml'), 'utf8')
  } catch (error) {
    return { accounts: [], reason: 'credentials-unreadable', message: messageOf(error) }
  }
  // Only the `refs:` block holds credential references; scanning the whole file
  // could pick up an identically named key inside some other section.
  const refsAt = text.indexOf('\nrefs:')
  const scope = refsAt === -1 ? text : text.slice(refsAt)
  const accounts = []
  const pattern = new RegExp('^\\s+(OPENCODE_GO_API_KEY(?:_\\d+)?):\\s*(\\S+)\\s*$', 'gm')
  let match
  while ((match = pattern.exec(scope)) !== null) {
    const numbered = /^OPENCODE_GO_API_KEY_(\d+)$/.exec(match[1])
    const ordinal = numbered === null ? null : numbered[1]
    const key = match[2]
    const configured = providerMap instanceof Map ? providerMap.get(match[1]) : undefined
    const providers = Array.isArray(configured) && configured.length > 0
      ? [...configured]
      : [ordinal === null ? GO_PROVIDER_ID : `${GO_PROVIDER_ID}-${ordinal}`]
    accounts.push({
      id: ordinal === null ? 'go' : `go-${ordinal}`,
      ref: match[1],
      providers,
      key,
      fingerprint: fingerprintOf(key),
    })
  }
  accounts.sort((left, right) => {
    if (left.ref === CREDENTIAL_REF) return -1
    if (right.ref === CREDENTIAL_REF) return 1
    return left.id.localeCompare(right.id, 'en', { numeric: true })
  })
  if (accounts.length === 0) return { accounts: [], reason: 'key-missing', message: null }
  return { accounts, reason: null, message: null }
}

/**
 * Map each credential reference to the LLM routes that spend it.
 *
 * Reading the map from the profile configuration (instead of assuming one route
 * per key) is what lets a single plan cover several per-protocol routes: those
 * requests all belong to the same account even though they carry different
 * provider ids. An unavailable config editor degrades to the naming convention.
 * @param ctx - plugin context.
 * @returns credential reference -> provider ids; empty when unavailable.
 */

/**
 * Whether one loader entry is the pi-ai carrier this plugin prices against.
 * @param id - the entry's patch id.
 * @returns whether it names the LLM entry.
 */
function isLlmEntryId(id) {
  return typeof id === 'string'
    && (id === LLM_ENTRY_ID || id === `include:${LLM_ENTRY_ID}` || id.endsWith(`:${LLM_ENTRY_ID}`))
}

/**
 * Read every configured provider profile for the pi-ai entry.
 *
 * The config editor exposes the entry in two shapes (a layered
 * `configuration()` view and the raw loader entries), so both are consulted and
 * merged rather than betting on one internal shape. A later layer wins field by
 * field, which is the same precedence the loader applies.
 * @param editor - the config editor service.
 * @returns provider id -> profile, as configured.
 */
function collectProviderProfiles(editor) {
  const merged = {}
  const absorb = (config) => {
    const providers = config?.providers
    if (providers === null || typeof providers !== 'object') return
    Object.assign(merged, providers)
  }
  if (typeof editor.configuration === 'function') {
    try {
      for (const row of editor.configuration()) {
        if (!isLlmEntryId(row?.entry?.options?.id)) continue
        absorb(row.inherited)
        absorb(row.override)
      }
    } catch {
      // A shape this version does not expose; the fallback below still applies.
    }
  }
  if (typeof editor.entries === 'function') {
    try {
      for (const entry of editor.entries()) {
        if (!isLlmEntryId(entry?.options?.id)) continue
        absorb(entry.options?.config)
        absorb(entry.config)
      }
    } catch {
      // Same: the naming convention still maps the accounts.
    }
  }
  return merged
}

/**
 * Map each credential reference to the LLM routes that spend it.
 *
 * Reading the map from the profile configuration (instead of assuming one route
 * per key) is what lets a single plan cover several per-protocol routes: those
 * requests all belong to the same account even though they carry different
 * provider ids. An unavailable config editor degrades to the naming convention.
 * @param ctx - plugin context.
 * @returns credential reference -> provider ids; empty when unavailable.
 */
function resolveAccountProviders(ctx) {
  const map = new Map()
  let editor
  try {
    editor = ctx.get('configEditor')
  } catch {
    editor = undefined
  }
  if (editor === undefined || editor === null) return map
  for (const [providerId, profile] of Object.entries(collectProviderProfiles(editor))) {
    const ref = profile?.apiKeyEnv
    if (typeof ref !== 'string' || ref.length === 0) continue
    const list = map.get(ref)
    if (list === undefined) map.set(ref, [providerId])
    else list.push(providerId)
  }
  return map
}

/**
 * Display-safe key fingerprint: 14 leading and 4 trailing characters. Short keys
 * keep a smaller head so a fingerprint is never the whole key.
 * @param key - the credential text.
 * @returns the fingerprint shown in the panel.
 */
function fingerprintOf(key) {
  const tail = key.slice(-4)
  const headLength = key.length > 18 ? 14 : Math.max(2, key.length - 5)
  return `${key.slice(0, headLength)}…${tail}`
}

/** Shape one quota window, tolerating missing or mistyped fields. */
function shapeWindow(raw) {
  if (raw === null || typeof raw !== 'object') {
    return { percent: null, status: 'unknown', resetsAt: null }
  }
  return {
    percent: typeof raw.percent === 'number' && Number.isFinite(raw.percent) ? raw.percent : null,
    status: typeof raw.status === 'string' ? raw.status : 'unknown',
    resetsAt: typeof raw.resetsAt === 'string' ? raw.resetsAt : null,
  }
}

/** Unavailable quota result for a reason that needs no network call. */
function unavailableQuota(reason, message) {
  return {
    ok: false,
    error: reason,
    message: message ?? null,
    rolling: null,
    weekly: null,
    monthly: null,
  }
}

/**
 * Fetch the Go quota with bounded retries.
 * 403 means this key has no Go subscription/permission: report it as an
 * unavailable quota rather than a broken plugin.
 * @param key - the bearer token.
 * @returns the quota block of the payload.
 */
async function fetchQuota(key) {
  let lastError = null
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(USAGE_URL, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          authorization: `Bearer ${key}`,
          accept: 'application/json',
          'user-agent': 'dsh-go-quota/1.0',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (response.status === 403) {
        return {
          ok: false,
          error: 'forbidden',
          message: 'HTTP 403: this key has no OpenCode Go subscription or permission',
          rolling: null,
          weekly: null,
          monthly: null,
        }
      }
      if (!response.ok) {
        lastError = `HTTP ${response.status}`
        // 4xx other than rate limiting will not improve by retrying.
        if (response.status < 500 && response.status !== 429) break
      } else {
        const body = await response.json()
        const usage = body?.usage
        if (usage === null || typeof usage !== 'object') {
          return {
            ok: false,
            error: 'bad-payload',
            message: 'the official endpoint returned no usage object',
            rolling: null,
            weekly: null,
            monthly: null,
          }
        }
        return {
          ok: true,
          error: null,
          message: null,
          rolling: shapeWindow(usage.rolling),
          weekly: shapeWindow(usage.weekly),
          monthly: shapeWindow(usage.monthly),
        }
      }
    } catch (error) {
      lastError = messageOf(error)
    }
    if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS)
  }
  return unavailableQuota('request-failed', lastError)
}

/** Local calendar day (Asia/Shanghai) of an epoch-millisecond instant. */
function localDay(epochMs) {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: DAY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(epochMs))
  // en-CA renders YYYY-MM-DD; normalize separators defensively.
  return formatted.replaceAll('/', '-')
}

/** Read one token counter from a possibly absent totals object. */
function tokenCount(source, key) {
  if (source === null || typeof source !== 'object') return 0
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Summarize the local session projection cache.
 *
 * A session's counters are cumulative for that session, so they are all
 * attributed to the session's creation day. The active session may not be on
 * disk yet — that is a documented limitation, not an error.
 * @returns the tokens block of the payload.
 */
async function summarizeTokens() {
  const directory = join(dshHome(), 'storages', 'session_projcache', 'sessions')
  let names
  try {
    names = (await readdir(directory)).filter((name) => name.endsWith('.json'))
  } catch (error) {
    return {
      ok: false,
      error: 'sessions-unreadable',
      message: messageOf(error),
      sessions: 0,
      skipped: 0,
      totals: zeroTotals(),
      cacheHitRate: null,
      byDay: [],
    }
  }

  const totals = zeroTotals()
  const days = new Map()
  let sessions = 0
  let skipped = 0

  for (const fileName of names) {
    let document
    try {
      document = JSON.parse(await readFile(join(directory, fileName), 'utf8'))
    } catch {
      skipped += 1
      continue
    }
    const createdAt = document?.record?.identity?.createdAt
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
      skipped += 1
      continue
    }
    sessions += 1
    const sessionTotals = document?.record?.rows?.tokenUsage?.val?.totals
    if (sessionTotals === null || typeof sessionTotals !== 'object') continue
    const day = localDay(createdAt)
    let bucket = days.get(day)
    if (bucket === undefined) {
      bucket = { date: day, ...zeroTotals() }
      days.set(day, bucket)
    }
    for (const key of TOKEN_KEYS) {
      const count = tokenCount(sessionTotals, key)
      totals[key] += count
      bucket[key] += count
    }
  }

  const hitBase = totals.cacheReadTokens + totals.uncachedInputTokens
  const byDay = [...days.values()]
    .sort((left, right) => left.date.localeCompare(right.date))
    .slice(-MAX_DAY_ROWS)

  return {
    ok: true,
    error: null,
    message: null,
    sessions,
    skipped,
    totals,
    cacheHitRate: hitBase === 0 ? null : totals.cacheReadTokens / hitBase,
    byDay,
  }
}

/**
 * Decompress a session log: DSH appends one zstd frame per write, so the file
 * is a concatenation of frames rather than a single stream. Corrupt or
 * half-written frames are skipped.
 * @param buffer - the raw file bytes.
 * @returns the decoded UTF-8 text, or null when the file carries no frame.
 */
function decompressZstdFrames(buffer) {
  const offsets = []
  let cursor = 0
  while (true) {
    const index = buffer.indexOf(ZSTD_MAGIC, cursor)
    if (index === -1) break
    offsets.push(index)
    cursor = index + 4
  }
  if (offsets.length === 0) return null
  const parts = []
  for (let index = 0; index < offsets.length; index += 1) {
    const start = offsets[index]
    const end = index + 1 < offsets.length ? offsets[index + 1] : buffer.length
    try {
      parts.push(zstdDecompressSync(buffer.subarray(start, end)))
    } catch {
      // A frame still being appended, or a damaged tail: ignore it.
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** Collect every `session.v4.jsonl.zstd` below the sessions root. */
async function findSessionLogs(directory, found) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) await findSessionLogs(full, found)
    else if (entry.isFile() && entry.name === 'session.v4.jsonl.zstd') found.push(full)
  }
}

/**
 * Aggregate per-model token usage from the session logs.
 *
 * Each `assistant/message` event carries `data.message.source.{provider,model}`
 * and `data.usage.{inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}`,
 * where `inputTokens` already excludes cache reads.
 * @returns usage rows keyed by `provider|model` plus scan counters.
 */
async function collectModelUsage(periodStart) {
  const root = join(dshHome(), 'sessions')
  const logs = []
  await findSessionLogs(root, logs)
  const byKey = new Map()
  let files = 0
  let events = 0
  let skipped = 0

  for (const file of logs) {
    let size
    try {
      size = (await stat(file)).size
    } catch {
      skipped += 1
      continue
    }
    if (size > MAX_SESSION_LOG_BYTES) {
      skipped += 1
      continue
    }
    let text
    try {
      text = decompressZstdFrames(await readFile(file))
    } catch {
      skipped += 1
      continue
    }
    if (text === null) continue
    files += 1
    for (const line of text.split('\n')) {
      if (line.length === 0) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (event?.type !== 'assistant/message') continue
      const usage = event.data?.usage
      if (usage === null || typeof usage !== 'object') continue
      const at = typeof event.time === 'number' ? event.time : null
      // Only count the current subscription period when its start is known.
      if (periodStart !== null && (at === null || at < periodStart)) continue
      const source = event.data?.message?.source
      const provider = typeof source?.provider === 'string' ? source.provider : 'unknown'
      const model = typeof source?.model === 'string' ? source.model : 'unknown'
      const key = `${provider}|${model}`
      let row = byKey.get(key)
      if (row === undefined) {
        row = {
          provider,
          model,
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          firstAt: null,
          lastAt: null,
        }
        byKey.set(key, row)
      }
      row.requests += 1
      row.inputTokens += tokenCount(usage, 'inputTokens')
      row.outputTokens += tokenCount(usage, 'outputTokens')
      row.cacheReadTokens += tokenCount(usage, 'cacheReadTokens')
      row.cacheWriteTokens += tokenCount(usage, 'cacheWriteTokens')
      if (at !== null) {
        row.firstAt = row.firstAt === null || at < row.firstAt ? at : row.firstAt
        row.lastAt = row.lastAt === null || at > row.lastAt ? at : row.lastAt
      }
      events += 1
    }
  }

  return { rows: [...byKey.values()], files, events, skipped }
}

/** One cached model catalog: fetch time plus a map by model id. */
let catalogCache = null

/**
 * Fetch the official Go model catalog (id, display name, limits, token prices).
 * Cached for an hour; an unavailable catalog yields only the raw usage rows.
 * @param key - the bearer token, or null.
 * @returns the catalog block of the payload.
 */
async function fetchCatalog(key) {
  if (key === null) return { ok: false, error: 'key-missing', byId: new Map(), at: Date.now() }
  const now = Date.now()
  if (catalogCache !== null && now - catalogCache.at < CATALOG_TTL_MS) {
    return { ok: true, error: null, byId: catalogCache.byId, at: catalogCache.at }
  }
  try {
    const response = await fetch(CATALOG_URL, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${key}`,
        accept: '*/*',
        'user-agent': 'opencode/1.19.0 ai-sdk/provider-utils/4.0.23 runtime/bun/1.3.14',
        'x-opencode-session': `dsh-go-quota-${now.toString(16)}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, byId: new Map(), at: now }
    const body = await response.json()
    const byId = new Map()
    for (const model of body?.data ?? []) {
      if (typeof model?.id !== 'string') continue
      byId.set(model.id, {
        id: model.id,
        name: typeof model.name === 'string' ? model.name : model.id,
        type: typeof model.type === 'string' ? model.type : null,
        context: model.limit?.context ?? null,
        maxTokens: model.limit?.output ?? null,
        inputPrice: model.cost?.text?.input?.price ?? null,
        outputPrice: model.cost?.text?.output?.price ?? null,
        cacheReadPrice: model.cost?.text?.input?.cache?.read ?? null,
        monthlyLimit: model.go?.monthly_usage?.go ?? null,
      })
    }
    catalogCache = { at: now, byId }
    return { ok: true, error: null, byId, at: now }
  } catch (error) {
    return { ok: false, error: 'request-failed', message: messageOf(error), byId: new Map(), at: now }
  }
}

/**
 * Turn one usage row into a display row with an estimated dollar cost.
 * `inputTokens` is uncached input, so each bucket is priced directly.
 * @param row - aggregated usage.
 * @param price - catalog price entry, when the model is a Go model.
 * @returns the display row.
 */
function pricedRow(row, price) {
  let cost = null
  if (price !== undefined) {
    const input = price.inputPrice === null ? 0 : (row.inputTokens / 1_000_000) * price.inputPrice
    const output = price.outputPrice === null ? 0 : (row.outputTokens / 1_000_000) * price.outputPrice
    const cache = price.cacheReadPrice === null ? 0 : (row.cacheReadTokens / 1_000_000) * price.cacheReadPrice
    cost = input + output + cache
  }
  return {
    provider: row.provider,
    model: row.model,
    name: price?.name ?? row.model,
    requests: row.requests,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    cost,
    firstAt: row.firstAt,
    lastAt: row.lastAt,
  }
}

/** One cached model-usage snapshot. */
let modelUsageCache = null

/**
 * The first instant of the current Go billing period, derived from the
 * official monthly reset time by stepping back one calendar month.
 * @param quota - the quota block, when available.
 * @returns epoch milliseconds, or null when unknown.
 */
function subscriptionPeriodStart(quota) {
  const resetsAt = quota?.monthly?.resetsAt
  if (typeof resetsAt !== 'string') return null
  const end = Date.parse(resetsAt)
  if (!Number.isFinite(end)) return null
  const d = new Date(end)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth()
  const day = d.getUTCDate()
  const start = new Date(Date.UTC(year, month - 1, day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()))
  // A day that does not exist in the previous month (e.g. Mar 31) overflows
  // forward; clamp such a start to the last day of the previous month.
  if (start.getUTCMonth() !== (month + 11) % 12) start.setUTCDate(0)
  return start.getTime()
}

/**
 * Fallback period start when the official quota endpoint is unavailable: the
 * first instant of the current local month. Retired models must still age out
 * at a period boundary, otherwise a quota outage would resurrect all history.
 * @returns epoch milliseconds of the local month start.
 */
function localMonthStart(nowMs = Date.now()) {
  const d = new Date(nowMs)
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
}

/**
 * Build the per-model usage block: scan logs, price rows, sort by cost, and
 * list every catalog model with its monthly allowance and consumed share.
 * @param key - bearer token, or null.
 * @param periodStart - first instant of the billing period, or null.
 * @returns the models block of the payload.
 */

/**
 * Price and classify one set of usage rows into the block the panel renders.
 * @param rows - raw rows from the session-log scan.
 * @param catalog - the priced model catalog.
 * @param periodStart - billing period start, echoed in the block.
 * @returns one account's (or the whole machine's) model block.
 */
function summarizeModelRows(rows, catalog, periodStart) {
  const priced = rows
    .map((row) => pricedRow(row, catalog.byId.get(row.model)))
    .sort((left, right) => {
      const leftCost = left.cost === null ? -1 : left.cost
      const rightCost = right.cost === null ? -1 : right.cost
      return rightCost - leftCost || (right.inputTokens + right.outputTokens) - (left.inputTokens + left.outputTokens)
    })
  const goRows = priced.filter((row) => row.cost !== null)
  const otherRows = priced.filter((row) => row.cost === null)
  // A model can appear on several routes of one account (e.g. opencode-go-2 and
  // opencode-go-3). `new Map(rows.map(...))` kept only the last route's cost and
  // silently lost the earlier ones; sum them so the per-model bill adds up.
  const usedCostByModel = new Map()
  for (const row of goRows) {
    usedCostByModel.set(row.model, (usedCostByModel.get(row.model) ?? 0) + row.cost)
  }
  const catalogRows = [...catalog.byId.values()]
    // The allowance card mirrors the chat picker: decision/embedding routes are
    // never selectable for a conversation, so they would only add noise.
    .filter((price) => price.type === null || price.type === 'chat')
    .map((price) => {
      const usedCost = usedCostByModel.get(price.id) ?? 0
      const limit = price.monthlyLimit
      return {
        id: price.id,
        name: price.name,
        monthlyLimit: limit,
        usedCost,
        usedPercent: typeof limit === 'number' && limit > 0 ? (usedCost / limit) * 100 : null,
        free: limit === null,
        retired: false,
      }
    })
  // Models used in this period that the upstream catalog no longer lists must
  // stay in the breakdown. Dropping them made the per-model bill disagree with
  // the period total, so they are appended with no monthly limit and no price.
  const listed = new Set(catalogRows.map((row) => row.id))
  const retiredRows = rows
    .filter((row) => !listed.has(row.model))
    .map((row) => ({
      id: `${row.provider}|${row.model}`,
      name: `${row.model} (${row.provider})`,
      monthlyLimit: null,
      usedCost: null,
      usedPercent: null,
      free: false,
      retired: true,
      requests: row.requests,
      usedTokens: row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens,
    }))
  const allModels = [...catalogRows, ...retiredRows].sort((left, right) => {
    if (left.retired !== right.retired) return left.retired ? 1 : -1
    if (left.free !== right.free) return left.free ? 1 : -1
    return (right.usedPercent ?? -1) - (left.usedPercent ?? -1)
  })
  return {
    ok: true,
    error: null,
    rows: goRows,
    otherRows,
    allModels,
    totalCost: goRows.reduce((sum, row) => sum + row.cost, 0),
    totalRequests: rows.reduce((sum, row) => sum + row.requests, 0),
    period: { start: periodStart },
  }
}

/**
 * Build the per-model usage block, sliced per account route.
 *
 * Each `assistant/message` event records the provider that served it, so the
 * local figures split exactly along `opencode-go` / `opencode-go-N`. The top
 * level keeps the all-route totals for older callers; `byProvider` carries one
 * block per account route the payload's account list names.
 * @param key - a bearer token for the priced catalog, or null.
 * @param periodStart - billing period start.
 * @param providers - account provider ids to slice out.
 * @returns the model-usage block.
 */

/**
 * Build the per-model usage block, sliced per provider and per account.
 *
 * Each `assistant/message` event records the provider that served it, so the
 * local figures split exactly along the configured routes. The top level keeps
 * the all-route totals for older callers; `byProvider` carries one block per
 * route and `byAccount` one merged block per account (a plan covering several
 * routes must not lose the requests served by its siblings).
 * @param key - a bearer token for the priced catalog, or null.
 * @param periodStart - billing period start.
 * @param providers - provider ids to slice out.
 * @param accounts - the accounts, each naming the providers it spends through.
 * @returns the model-usage block.
 */
async function buildModelUsage(key, periodStart, providers, accounts) {
  const now = Date.now()
  const wanted = Array.isArray(providers) ? providers : []
  const accountList = Array.isArray(accounts) ? accounts : []
  const signature = wanted.join(',')
    + '|'
    + accountList.map((account) => `${account.id}:${account.providers.join('+')}`).join(',')
  if (
    modelUsageCache !== null
    && now - modelUsageCache.at < MODEL_CACHE_TTL_MS
    && modelUsageCache.periodStart === periodStart
    && modelUsageCache.signature === signature
  ) {
    return modelUsageCache.value
  }
  let usage
  try {
    usage = await collectModelUsage(periodStart)
  } catch (error) {
    return {
      ok: false,
      error: 'scan-failed',
      message: messageOf(error),
      rows: [],
      otherRows: [],
      allModels: [],
      totalCost: 0,
      totalRequests: 0,
      period: { start: periodStart },
      byProvider: {},
      byAccount: {},
    }
  }
  const catalog = await fetchCatalog(key)
  const whole = summarizeModelRows(usage.rows, catalog, periodStart)
  const byProvider = {}
  for (const provider of wanted) {
    byProvider[provider] = summarizeModelRows(
      usage.rows.filter((row) => row.provider === provider),
      catalog,
      periodStart,
    )
  }
  const byAccount = {}
  for (const account of accountList) {
    byAccount[account.id] = summarizeModelRows(
      usage.rows.filter((row) => account.providers.includes(row.provider)),
      catalog,
      periodStart,
    )
  }
  const value = {
    ...whole,
    scanned: { files: usage.files, events: usage.events, skipped: usage.skipped },
    catalogAt: catalog.ok ? catalog.at : null,
    catalogError: catalog.ok ? null : catalog.error,
    at: now,
    byProvider,
    byAccount,
  }
  modelUsageCache = { at: now, periodStart, signature, value }
  return value
}

// ---------------------------------------------------------------------------
// Official Console usage export (the model-allowance card's data source)
// ---------------------------------------------------------------------------

/** Latest successful official Console usage per account (ref + key fingerprint + period day). */
const consoleUsageCache = new Map()

/**
 * Parse an RFC-4180-style CSV document (quoted fields, escaped quotes, CRLF,
 * optional BOM) into raw string rows.
 * @param text - the CSV body.
 * @returns rows of raw string cells; the first row is the header.
 */
function parseUsageCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  const source = typeof text === 'string' ? text : ''
  const start = source.charCodeAt(0) === 0xfeff ? 1 : 0
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      field = ''
      if (row.length > 1 || row[0].length > 0) rows.push(row)
      row = []
    } else if (char !== '\r') {
      field += char
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/**
 * Derive each account's own billing period (from its official monthly reset
 * time) and the export window that is guaranteed to cover it.
 *
 * The export only accepts 7d/30d/90d and buckets by whole UTC days. A monthly
 * period can touch 31 UTC dates, so on its last day a 30d window would miss
 * day one; 90d is always used when the period is known. The first UTC day is
 * approximated from 00:00, so usage before the exact reset moment (in the
 * previous period) is included in that first day.
 * @param quota - the account's official quota block.
 * @returns the period metadata used for fetching and filtering.
 */
function consolePeriodMeta(quota) {
  const periodStart = subscriptionPeriodStart(quota)
  const resetsAt = typeof quota?.monthly?.resetsAt === 'string' ? quota.monthly.resetsAt : null
  if (periodStart === null) {
    return { mode: 'recent30d', range: '30d', periodStart: null, periodStartDay: null, resetsAt }
  }
  return {
    mode: 'period',
    range: '90d',
    periodStart,
    periodStartDay: new Date(periodStart).toISOString().slice(0, 10),
    resetsAt,
  }
}

/** Empty official-usage aggregate with the stable shape. */
function emptyConsoleTotals() {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroCents: 0,
    costUsd: 0,
    normalizedPercent: null,
    pricedModels: 0,
    unpricedModels: 0,
  }
}

/**
 * An unavailable Console usage block. The payload shape is identical to a
 * successful one so the panel never has to guess.
 * @param error - stable error code.
 * @param message - human-readable detail.
 * @param meta - consolePeriodMeta() output, when available.
 * @returns the failed block.
 */
function emptyConsoleUsage(error, message, meta) {
  return {
    ok: false,
    error,
    message: message ?? null,
    stale: false,
    mode: meta?.mode ?? 'recent30d',
    range: meta?.range ?? '30d',
    periodStart: meta?.periodStart ?? null,
    periodStartDay: meta?.periodStartDay ?? null,
    resetsAt: meta?.resetsAt ?? null,
    fetchedAt: null,
    catalogOk: null,
    models: [],
    totals: emptyConsoleTotals(),
  }
}

/**
 * Fetch one account's official Console usage CSV for its current period.
 *
 * The API key stays in this function (bearer header only). Results are cached
 * per account + period for five minutes; a forced refresh ignores that cache.
 * On failure the last successful block for the same period is served with
 * `stale: true` and the error attached, otherwise an unavailable block with a
 * stable error code is returned.
 * @param account - discovered account, including key and fingerprint.
 * @param quota - that account's official quota block.
 * @param force - bypass the five-minute cache (manual refresh).
 * @returns the account's Console usage block.
 */
async function fetchConsoleUsage(account, quota, force = false) {
  const meta = consolePeriodMeta(quota)
  const cacheKey = `${account.ref}|${account.fingerprint}|${meta.periodStartDay ?? 'recent30d'}`
  const cached = consoleUsageCache.get(cacheKey)
  const now = Date.now()
  if (force !== true && cached !== undefined && now - cached.at < CONSOLE_USAGE_TTL_MS) return cached.value

  const fail = (error, message) => {
    if (cached !== undefined) {
      return { ...cached.value, ok: true, stale: true, error, message }
    }
    return emptyConsoleUsage(error, message, meta)
  }

  let response
  try {
    response = await fetch(`${CONSOLE_USAGE_URL}?range=${meta.range}`, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        authorization: `Bearer ${account.key}`,
        accept: 'text/csv',
        'user-agent': 'dsh-go-quota/1.2.2',
      },
      signal: AbortSignal.timeout(CONSOLE_USAGE_TIMEOUT_MS),
    })
  } catch (error) {
    return fail('request-failed', messageOf(error))
  }

  if (!response.ok) {
    let raw = ''
    try {
      raw = await response.text()
    } catch {
      // The status code alone is enough to report the failure.
    }
    let upstream = null
    try {
      upstream = JSON.parse(raw)?.error ?? null
    } catch {
      upstream = null
    }
    if (response.status === 401) return fail('unauthorized', 'HTTP 401: the API key is invalid or expired')
    if (response.status === 403) {
      const reason = typeof upstream?.message === 'string'
        ? upstream.message
        : (typeof upstream?.code === 'string' ? upstream.code : 'missing usage:read permission for this API key')
      return fail('forbidden', `HTTP 403: ${reason}`)
    }
    if (response.status === 429) return fail('rate-limited', 'HTTP 429: too many requests')
    const detail = typeof upstream?.message === 'string' ? `: ${upstream.message}` : ''
    return fail('request-failed', `HTTP ${response.status}${detail}`)
  }

  let text
  try {
    text = await response.text()
  } catch (error) {
    return fail('request-failed', messageOf(error))
  }
  const catalog = await fetchCatalog(account.key)
  const fetchedAt = Date.now()
  const value = summarizeConsoleUsage(text, catalog, meta, fetchedAt)
  if (value.ok !== true) return fail(value.error, value.message)
  consoleUsageCache.set(cacheKey, { at: fetchedAt, value })
  return value
}

/**
 * Turn one official Console usage CSV into the per-model allowance block.
 *
 * Only `provider === "opencode-go"` rows count towards the Go allowance;
 * rows are aggregated by model across user types/users and filtered to the
 * account's period (by UTC day). Costs are accumulated in integer
 * micro-cents (`cost_micro_cents`, 1 USD = 100000000) and converted to USD for
 * display. Models absent from the current catalog stay listed (retired), with
 * their official cost but no allowance share.
 * @param text - raw CSV text from the export endpoint.
 * @param catalog - fetchCatalog() result for model names and monthly limits.
 * @param meta - consolePeriodMeta() output.
 * @param fetchedAt - payload build timestamp.
 * @returns the per-model Console block (ok or bad-payload).
 */
function summarizeConsoleUsage(text, catalog, meta, fetchedAt) {
  const table = parseUsageCsv(text)
  if (table.length < 2) {
    return { ok: false, error: 'bad-payload', message: 'the official usage export returned no rows' }
  }
  const header = table[0].map((cell) => cell.trim().toLowerCase())
  const column = (name) => header.indexOf(name)
  const index = {
    day: column('day'),
    provider: column('provider'),
    model: column('model'),
    requests: column('requests'),
    costMicroCents: column('cost_micro_cents'),
    costUsd: column('cost_usd'),
    inputTokens: column('input_tokens'),
    outputTokens: column('output_tokens'),
    cacheReadTokens: column('cache_read_tokens'),
    cacheWrite5m: column('cache_write_5m_tokens'),
    cacheWrite1h: column('cache_write_1h_tokens'),
  }
  const missing = ['day', 'provider', 'model', 'requests'].filter((name) => index[name] === -1)
  if (index.costMicroCents === -1 && index.costUsd === -1) missing.push('cost_micro_cents')
  if (missing.length > 0) {
    return { ok: false, error: 'bad-payload', message: `usage export is missing columns: ${missing.join(', ')}` }
  }
  const cell = (row, position) => (position >= 0 && position < row.length ? row[position] : '')
  const number = (raw) => {
    if (typeof raw !== 'string' || raw.length === 0) return 0
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  }

  const byModel = new Map()
  for (let rowIndex = 1; rowIndex < table.length; rowIndex += 1) {
    const row = table[rowIndex]
    if (String(cell(row, index.provider)).trim() !== 'opencode-go') continue
    const day = String(cell(row, index.day)).trim()
    if (meta.periodStartDay !== null && day < meta.periodStartDay) continue
    const model = String(cell(row, index.model)).trim()
    if (model.length === 0) continue
    const rawMicro = cell(row, index.costMicroCents)
    const costMicroCents = index.costMicroCents === -1 || rawMicro === ''
      ? Math.round(number(cell(row, index.costUsd)) * 100_000_000)
      : number(rawMicro)
    const requests = number(cell(row, index.requests))
    const inputTokens = number(cell(row, index.inputTokens))
    const outputTokens = number(cell(row, index.outputTokens))
    const cacheReadTokens = number(cell(row, index.cacheReadTokens))
    const cacheWriteTokens = number(cell(row, index.cacheWrite5m)) + number(cell(row, index.cacheWrite1h))
    if (requests === 0 && costMicroCents === 0 && inputTokens === 0
      && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) continue
    let entry = byModel.get(model)
    if (entry === undefined) {
      entry = {
        id: model,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicroCents: 0,
      }
      byModel.set(model, entry)
    }
    entry.requests += requests
    entry.inputTokens += inputTokens
    entry.outputTokens += outputTokens
    entry.cacheReadTokens += cacheReadTokens
    entry.cacheWriteTokens += cacheWriteTokens
    entry.costMicroCents += costMicroCents
  }

  const catalogOk = catalog?.ok === true && catalog.byId instanceof Map
  const lookup = catalogOk ? catalog.byId : null
  const models = [...byModel.values()].map((entry) => {
    const info = lookup === null ? undefined : lookup.get(entry.id)
    const limit = typeof info?.monthlyLimit === 'number' && Number.isFinite(info.monthlyLimit) && info.monthlyLimit > 0
      ? info.monthlyLimit
      : null
    const retired = lookup !== null && info === undefined
    const free = lookup !== null && info !== undefined && limit === null
    const costUsd = entry.costMicroCents / 100_000_000
    return {
      id: entry.id,
      provider: 'opencode-go',
      name: info?.name ?? entry.id,
      monthlyLimit: limit,
      free,
      retired,
      requests: entry.requests,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      cacheReadTokens: entry.cacheReadTokens,
      cacheWriteTokens: entry.cacheWriteTokens,
      costMicroCents: entry.costMicroCents,
      costUsd,
      usedPercent: limit === null ? null : (costUsd / limit) * 100,
    }
  })
  models.sort((left, right) => (
    right.costMicroCents - left.costMicroCents
    || right.requests - left.requests
    || left.id.localeCompare(right.id)
  ))

  const totals = emptyConsoleTotals()
  let normalized = 0
  for (const model of models) {
    totals.requests += model.requests
    totals.inputTokens += model.inputTokens
    totals.outputTokens += model.outputTokens
    totals.cacheReadTokens += model.cacheReadTokens
    totals.cacheWriteTokens += model.cacheWriteTokens
    totals.costMicroCents += model.costMicroCents
    if (model.monthlyLimit !== null) {
      normalized += model.usedPercent
      totals.pricedModels += 1
    } else {
      totals.unpricedModels += 1
    }
  }
  totals.costUsd = totals.costMicroCents / 100_000_000
  totals.normalizedPercent = totals.pricedModels > 0 ? normalized : null

  return {
    ok: true,
    error: null,
    message: null,
    stale: false,
    mode: meta.mode,
    range: meta.range,
    periodStart: meta.periodStart ?? null,
    periodStartDay: meta.periodStartDay ?? null,
    resetsAt: meta.resetsAt ?? null,
    fetchedAt,
    catalogOk,
    models,
    totals,
  }
}

/** One cached snapshot: when it was built, which account set it belongs to, and its value. */
let cache = null

/** A refresh currently in flight, shared by concurrent requests. */
let inFlight = null

/**
 * Build one complete payload from all sources.
 * @param key - the current API key, or null.
 * @param keyReason - why no key is present, when key is null.
 * @param fingerprint - display-safe fingerprint of `key`, or null.
 * @returns the JSON payload.
 */

/**
 * Build one complete payload from all sources.
 * @param accounts - the discovered accounts, primary first.
 * @param accountsReason - why the account list is empty, when it is.
 * @param accountsMessage - detail for `accountsReason`.
 * @returns the JSON payload.
 */

/**
 * Build one complete payload from all sources.
 * @param accounts - the discovered accounts, primary first.
 * @param accountsReason - why the account list is empty, when it is.
 * @param accountsMessage - detail for `accountsReason`.
 * @param options - `{ force: true }` bypasses the Console usage cache (manual refresh).
 * @returns the JSON payload.
 */
async function buildState(accounts, accountsReason, accountsMessage, options = {}) {
  const quotaPromises = accounts.map((account) =>
    account.key === null || account.key === undefined
      ? Promise.resolve(unavailableQuota('key-missing', null))
      : fetchQuota(account.key))
  const tokensPromise = summarizeTokens().catch((error) => ({
    ok: false,
    error: 'sessions-failed',
    message: messageOf(error),
    sessions: 0,
    skipped: 0,
    totals: zeroTotals(),
    cacheHitRate: null,
    byDay: [],
  }))

  const [quotas, tokens] = await Promise.all([Promise.all(quotaPromises), tokensPromise])
  const accountViews = accounts.map((account, index) => ({
    id: account.id,
    ref: account.ref,
    providers: [...account.providers],
    provider: account.providers[0] ?? null,
    fingerprint: account.fingerprint,
    keyPresent: true,
    quota: quotas[index],
  }))
  const primary = accountViews.length > 0 ? accountViews[0] : null
  const primaryAccount = accounts.length > 0 ? accounts[0] : null
  // The top-level quota stays the primary account's, so a single-account
  // credentials file yields exactly the payload older clients expect.
  const quota = primary === null
    ? unavailableQuota(accountsReason ?? 'key-missing', accountsMessage)
    : primary.quota
  const officialPeriodStart = subscriptionPeriodStart(quota)
  const periodEstimated = officialPeriodStart === null
  // Never leave the period unbounded: with no official boundary the local
  // month is used so retired models still clear at the next period.
  const periodStart = periodEstimated ? localMonthStart() : officialPeriodStart
  const allProviders = [...new Set(accounts.flatMap((account) => account.providers))]
  // Official Console usage is fetched per account, in parallel with the local
  // model-log scan. Each account uses its own billing period (the plans can
  // reset on different days); failures never break the rest of the payload.
  const consolePromise = Promise.all(accounts.map((account, index) => {
    const meta = consolePeriodMeta(quotas[index])
    if (account.key === null || account.key === undefined) {
      return Promise.resolve(emptyConsoleUsage('key-missing', null, meta))
    }
    return fetchConsoleUsage(account, quotas[index], options?.force === true)
      .catch((error) => emptyConsoleUsage('request-failed', messageOf(error), meta))
  }))
  const models = await buildModelUsage(
    primaryAccount === null ? null : primaryAccount.key,
    periodStart,
    allProviders,
    accounts,
  ).catch((error) => ({
    ok: false,
    error: 'models-failed',
    message: messageOf(error),
    rows: [],
    otherRows: [],
    allModels: [],
    totalCost: 0,
    totalRequests: 0,
    period: { start: periodStart },
    scanned: { files: 0, events: 0, skipped: 0 },
    catalogAt: null,
    catalogError: null,
    at: Date.now(),
    byProvider: {},
    byAccount: {},
  }))
  const consoleBlocks = await consolePromise
  const consoleByAccount = {}
  accounts.forEach((account, index) => {
    consoleByAccount[account.id] = consoleBlocks[index]
  })
  // Reconcile the two independent sources: `tokens` is the all-history sum of
  // per-session counters, while `models` covers only requests inside the billing
  // period that resolve to a known model. Expose the split so the panel can show
  // why the figures differ instead of making them look like a bug.
  const detail = zeroTotals()
  if (models?.ok === true) {
    for (const row of [...(models.rows ?? []), ...(models.otherRows ?? [])]) {
      detail.uncachedInputTokens += row.inputTokens ?? 0
      detail.outputTokens += row.outputTokens ?? 0
      detail.cacheReadTokens += row.cacheReadTokens ?? 0
      detail.cacheWriteTokens += row.cacheWriteTokens ?? 0
    }
  }
  const beyondPeriod = zeroTotals()
  for (const tokenKey of TOKEN_KEYS) {
    beyondPeriod[tokenKey] = Math.max(0, (tokens.totals?.[tokenKey] ?? 0) - detail[tokenKey])
  }
  tokens.detail = detail
  tokens.beyondPeriod = beyondPeriod
  // The session-projection counters behind `tokens` are stored per session, not
  // per provider, so they cannot be split between accounts; they stay the
  // machine-wide figure and the panel labels them as such.
  tokens.scope = 'all-accounts'

  const value = {
    quota,
    tokens,
    models,
    consoleUsage: {
      ok: accounts.length > 0 && consoleBlocks.every((block) => block.ok === true && block.stale !== true),
      byAccount: consoleByAccount,
    },
    period: { start: periodStart, resetsAt: quota?.monthly?.resetsAt ?? null, estimated: periodEstimated },
    account: { fingerprint: primary === null ? null : primary.fingerprint, keyPresent: primary !== null },
    accounts: accountViews,
    generatedAt: Date.now(),
  }
  cache = { at: Date.now(), signature: accounts.map((account) => account.fingerprint).join(','), value }
  return value
}

/**
 * Serve the cached snapshot, rebuilding it when it is older than the TTL or the
 * credentials now name a different key (multi-account following).
 * @returns the JSON payload.
 */

/**
 * Serve the cached snapshot, rebuilding it when it is older than the TTL or the
 * credentials now name a different account set (multi-account following).
 * @returns the JSON payload.
 */

/**
 * Serve the cached snapshot, rebuilding it when it is older than the TTL or the
 * credentials now name a different account set (multi-account following).
 * @param providerMap - credential reference -> provider ids, when known.
 * @param options - `{ force: true }` bypasses the state and Console usage caches (manual refresh).
 * @returns the JSON payload.
 */
async function getState(providerMap, options = {}) {
  const { accounts, reason, message } = await readAccounts(providerMap)
  const signature = accounts.map((account) => account.fingerprint).join(',')
  const now = Date.now()
  if (options?.force !== true && cache !== null && now - cache.at < CACHE_TTL_MS && cache.signature === signature) {
    return cache.value
  }
  if (inFlight !== null) return inFlight
  inFlight = buildState(accounts, reason, message, options).finally(() => {
    inFlight = null
  })
  return inFlight
}

/** A plain error carrying an HTTP status for the JSON error response. */
class HttpError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** The Harness protocol and endpoint the official Go catalog declares for one model. */
function goModelProtocol(model) {
  const declared = model?.api
  if (declared === null || typeof declared !== 'object') return null
  const keys = Object.keys(declared)
  const preferred = typeof model.recommended_api === 'string' && keys.includes(model.recommended_api)
    ? model.recommended_api
    : keys[0]
  if (typeof preferred !== 'string') return null
  const api = GO_API_FOR_PROTOCOL[preferred]
  const baseURL = declared[preferred]?.base_url
  if (api === undefined || typeof baseURL !== 'string' || baseURL.length === 0) return null
  return { api, baseURL }
}

/** Input modalities the official Go catalog declares, limited to Harness' model fields. */
function goModelInput(model) {
  const modalities = Array.isArray(model?.modalities?.input) ? model.modalities.input : []
  const input = []
  if (modalities.includes('text')) input.push('text')
  if (modalities.some((modality) => typeof modality === 'string' && modality.startsWith('image/'))) input.push('image')
  return input.length > 0 ? input : undefined
}

/**
 * Selectable reasoning levels derived from the official Go catalog capabilities.
 * DSH rejects a `reasoningEfforts` map that declares no level beyond `off`;
 * such a model is treated as non-reasoning and the field is omitted instead.
 */
function goModelReasoningEfforts(model) {
  const reasoning = model?.capabilities?.reasoning
  if (reasoning?.supported !== true) return undefined
  const efforts = {}
  if (reasoning.toggle === true) efforts.off = null
  for (const level of Array.isArray(reasoning.effort) ? reasoning.effort : []) {
    if (GO_REASONING_LEVELS.has(level)) efforts[level] = level
  }
  return Object.keys(efforts).some((level) => level !== 'off') ? efforts : undefined
}

/** Fetch and shape the official Go catalog for config writing. */
async function fetchGoModels(key) {
  const response = await fetch(CATALOG_URL, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${key}`,
      accept: '*/*',
      'user-agent': 'opencode/1.19.0 ai-sdk/provider-utils/4.0.23 runtime/bun/1.3.14',
      'x-opencode-session': `dsh-go-quota-${Date.now().toString(16)}`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) throw new HttpError(502, 'catalog-failed', `Go catalog returned HTTP ${response.status}`)
  const body = await response.json()
  const models = []
  for (const model of body?.data ?? []) {
    if (typeof model?.id !== 'string') continue
    // The Go catalog also lists decision/embedding models. They are not
    // chat-completions routes, so a picker entry would only fail at runtime;
    // their `limit.output` is 0 or absent, which the config schema rejects.
    if (typeof model.type === 'string' && model.type !== 'chat') continue
    const contextWindow = typeof model.limit?.context === 'number' && model.limit.context > 0 ? model.limit.context : null
    const maxTokens = typeof model.limit?.output === 'number' && model.limit.output > 0 ? model.limit.output : null
    if (contextWindow === null) continue
    const entry = { id: model.id, name: typeof model.name === 'string' ? model.name : model.id, contextWindow }
    if (maxTokens !== null) entry.maxTokens = maxTokens
    const protocol = goModelProtocol(model)
    if (protocol !== null) {
      entry.api = protocol.api
      entry.baseURL = protocol.baseURL
    }
    const input = goModelInput(model)
    if (input !== undefined) entry.input = input
    const reasoningEfforts = goModelReasoningEfforts(model)
    if (reasoningEfforts !== undefined) entry.reasoningEfforts = reasoningEfforts
    models.push(entry)
  }
  if (models.length === 0) throw new HttpError(502, 'catalog-empty', 'the Go catalog returned no models')
  return models
}

/** Fetch the Zen catalog's free models for the shim-backed provider. */
async function fetchZenFreeModels() {
  try {
    const response = await fetch(ZEN_CATALOG_URL, {
      method: 'GET',
      headers: { accept: 'application/json', 'user-agent': 'dsh-go-quota/1.0' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) return []
    const body = await response.json()
    const models = []
    for (const model of body?.data ?? []) {
      if (typeof model?.id !== 'string') continue
      if (!/-free$/.test(model.id) && model.id !== 'big-pickle') continue
      models.push({ id: model.id, name: typeof model.name === 'string' ? model.name : model.id })
    }
    return models
  } catch {
    return []
  }
}

/**
 * Installed-catalog model ids for the catalog route. A newer official catalog
 * can list models this DSH build does not know; those cannot be written under
 * the installed route (its models span several protocols), so they move to an
 * extra route the plugin owns. Returns null when this runtime cannot answer
 * (older DSH, where every catalog entry was accepted).
 * @param ctx - plugin context.
 * @returns the installed model ids, or null when unavailable.
 */
async function readInstalledGoModelIds(ctx) {
  let llm
  try {
    llm = ctx.get('llm')
  } catch {
    return null
  }
  if (llm === undefined || llm === null || typeof llm.discoverModels !== 'function') return null
  try {
    const models = await llm.discoverModels(
      PI_AI_SETTINGS_NAMESPACE,
      { provider: GO_PROVIDER_ID },
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    )
    if (!Array.isArray(models) || models.length === 0) return null
    const ids = models.map((model) => model?.id).filter((id) => typeof id === 'string')
    return ids.length > 0 ? new Set(ids) : null
  } catch {
    return null
  }
}

/** Fields written under the catalog route; capabilities stay inherited from the installed catalog. */
function catalogModelEntry(model) {
  const entry = { id: model.id, name: model.name, contextWindow: model.contextWindow }
  if (model.maxTokens !== undefined) entry.maxTokens = model.maxTokens
  return entry
}

/** Fields written under an extra route, which has no installed catalog entry to inherit from. */
function fullModelEntry(model) {
  const entry = catalogModelEntry(model)
  // Fresh objects per entry: routes share the one catalog, not object
  // references, so the profile YAML does not fill up with anchors/aliases.
  if (model.input !== undefined) entry.input = [...model.input]
  if (model.reasoningEfforts !== undefined) entry.reasoningEfforts = { ...model.reasoningEfforts }
  return entry
}

/** Fields written under an extra route, which has no installed catalog entry to inherit from. */
function extraModelEntry(model) {
  return fullModelEntry(model)
}

/** Provider id of the extra route for one wire protocol. */
function extraRouteId(api) {
  return EXTRA_ROUTE_PREFIX + api
}

/** Whether a provider profile is an extra route this plugin owns. */
function isManagedExtraRoute(profile, api) {
  return profile !== null && typeof profile === 'object'
    && profile.apiKeyEnv === CREDENTIAL_REF
    && profile.api === api
    && typeof profile.displayName === 'string'
    && profile.displayName.startsWith(EXTRA_DISPLAY_PREFIX)
}

/** Short protocol label for an extra route's display name. */
function extraRouteLabel(api) {
  if (api === 'openai-completions') return 'Chat Completions'
  if (api === 'openai-responses') return 'Responses'
  if (api === 'anthropic-messages') return 'Anthropic'
  if (api === 'google-generative-ai') return 'Gemini'
  return api
}

/** The complete provider profile for one extra route. */
function buildExtraRouteProfile(api, baseURL, models) {
  return {
    displayName: `${EXTRA_DISPLAY_PREFIX} (${extraRouteLabel(api)})`,
    apiKeyEnv: CREDENTIAL_REF,
    api,
    baseURL,
    models: models.map(extraModelEntry),
  }
}

/**
 * Split the one official catalog into per-protocol groups for numbered plans.
 * Models whose wire protocol cannot be determined cannot be placed on a plan
 * route and are returned as skipped entries instead of being dropped silently.
 * @param goModels - shaped official catalog entries (with `api`/`baseURL`).
 * @returns protocol api -> models, plus the unroutable models.
 */
function planProtocolGroups(goModels) {
  const groups = new Map()
  const unreachable = []
  for (const model of goModels) {
    const protocol = typeof model?.api === 'string' ? PLAN_PROTOCOL_BY_API.get(model.api) : undefined
    if (protocol === undefined || typeof model.baseURL !== 'string' || model.baseURL.length === 0) {
      unreachable.push({ id: model.id, reason: 'protocol-unknown' })
      continue
    }
    const list = groups.get(model.api)
    if (list === undefined) groups.set(model.api, [model])
    else list.push(model)
  }
  return { groups, unreachable }
}

/**
 * Copy the one protocol-grouped catalog onto every numbered plan's routes.
 *
 * Existing routes keep their display name, protocol, endpoint, headers and any
 * other fields; only `models` is replaced. A plan that appears in credentials
 * without any route, or a missing protocol route when that protocol has
 * models, gets its route created from the shared template. Conflicts are never
 * overwritten: they surface as warnings and skipped models for the panel.
 * @param providers - provider map (mutated in place; caller owns this copy).
 * @param groups - protocol api -> shaped official models.
 * @param unreachable - models without a usable wire protocol.
 * @param accounts - credentials accounts from `readAccounts()`.
 * @returns per-plan summaries, created route ids, warnings and skipped models.
 */
function applyPlanModelLists(providers, groups, unreachable, accounts) {
  const plans = []
  const created = []
  const warnings = []
  const skipped = []
  for (const account of accounts) {
    const match = typeof account?.ref === 'string' ? PLAN_REF_PATTERN.exec(account.ref) : null
    if (match === null) continue
    const ordinal = match[1]
    const planId = account.id

    // What this plan serves before the edit, so added/removed are plan-wide.
    const beforeRoutes = new Map()
    const before = new Set()
    for (const [id, profile] of Object.entries(providers)) {
      if (profile === null || typeof profile !== 'object' || profile.apiKeyEnv !== account.ref) continue
      const ids = Array.isArray(profile.models)
        ? profile.models.map((model) => model?.id).filter((modelId) => typeof modelId === 'string')
        : []
      beforeRoutes.set(id, ids)
      for (const modelId of ids) before.add(modelId)
    }

    const routes = []
    const planCreated = []
    const planWarnings = []
    const planSkipped = []
    const served = new Set()
    for (const model of unreachable) planSkipped.push({ id: model.id, reason: model.reason })

    for (const protocol of PLAN_PROTOCOLS) {
      const models = groups.get(protocol.api) ?? []
      const ownedIds = Object.keys(providers).filter((id) => {
        const profile = providers[id]
        return profile !== null && typeof profile === 'object'
          && profile.apiKeyEnv === account.ref
          && profile.api === protocol.api
      })
      if (ownedIds.length === 0) {
        if (models.length === 0) continue
        const routeId = `opencode-go-${ordinal}${protocol.suffix}`
        if (Object.prototype.hasOwnProperty.call(providers, routeId)) {
          // The conventional id belongs to a different route; never overwrite it.
          planWarnings.push({ plan: planId, route: routeId, api: protocol.api, reason: 'route-id-in-use' })
          for (const model of models) planSkipped.push({ id: model.id, reason: 'route-missing' })
          continue
        }
        const profile = {
          displayName: `OpenCode Go ${ordinal} · ${protocol.label}`,
          apiKeyEnv: account.ref,
          api: protocol.api,
          baseURL: protocol.baseURL,
          headers: { 'x-opencode-session': `dsh-opencode-go-${ordinal}${protocol.suffix}` },
          models: models.map(fullModelEntry),
        }
        providers[routeId] = profile
        planCreated.push(routeId)
        created.push(routeId)
        routes.push({ id: routeId, api: protocol.api, models: models.map((model) => model.id) })
        for (const model of models) served.add(model.id)
        continue
      }
      if (models.length === 0) {
        // DSH rejects a declared route whose `models` list is empty. With the
        // whole protocol gone, the only valid configuration is removing it.
        for (const id of ownedIds) {
          delete providers[id]
          planWarnings.push({ plan: planId, route: id, api: protocol.api, reason: 'protocol-empty' })
        }
        continue
      }
      for (const id of ownedIds) {
        providers[id] = { ...providers[id], models: models.map(fullModelEntry) }
        routes.push({ id, api: protocol.api, models: models.map((model) => model.id) })
      }
      for (const model of models) served.add(model.id)
    }

    // Routes of an unsupported protocol are left untouched and reported.
    const after = new Set(served)
    for (const [id, ids] of beforeRoutes) {
      const profile = providers[id]
      if (profile === null || typeof profile !== 'object') continue
      if (typeof profile.api === 'string' && PLAN_PROTOCOL_BY_API.has(profile.api)) continue
      for (const modelId of ids) after.add(modelId)
      planWarnings.push({
        plan: planId,
        route: id,
        api: typeof profile.api === 'string' ? profile.api : null,
        reason: 'protocol-unsupported',
      })
    }

    for (const warning of planWarnings) warnings.push(warning)
    const taggedSkips = planSkipped.map((item) => ({ ...item, plan: planId }))
    for (const item of taggedSkips) skipped.push(item)
    plans.push({
      id: planId,
      ref: account.ref,
      label: `OpenCode Go ${ordinal}`,
      total: after.size,
      added: [...after].filter((id) => !before.has(id)),
      removed: [...before].filter((id) => !after.has(id)),
      routes,
      created: planCreated,
      warnings: planWarnings,
      skipped: planSkipped,
    })
  }
  return { plans, created, warnings, skipped }
}

/**
 * Refresh the Go (and optional Zen-free) model list inside the `llm-pi-ai`
 * profile config through the Config Editor, which validates the candidate,
 * writes the profile patch atomically, and reloads the plugin.
 *
 * DSH 0.3 refuses a model its installed pi-ai catalog does not list when the
 * provider's installed models span more than one API protocol (opencode-go
 * has four). Such models are put on plugin-managed extra routes that declare
 * the protocol and endpoint the official catalog reports instead; when DSH
 * later learns them, a refresh moves them back and drops the extra route.
 *
 * The catalog is fetched once. Every numbered plan present in the credentials
 * file receives the same protocol-grouped list on its own routes by copying
 * it — no per-plan requests, probes or trial calls.
 * @param ctx - plugin context.
 * @returns the refresh summary.
 */
async function refreshModels(ctx) {
  // Any account's key can read the shared Go catalog; the primary one is used
  // so a single-key installation behaves exactly as before.
  const { accounts } = await readAccounts()
  const primary = accounts.length > 0 ? accounts[0] : null
  if (primary === null) throw new HttpError(503, 'key-missing', 'no OPENCODE_GO_API_KEY in .credentials.yaml')
  const key = primary.key
  const editor = ctx.get('configEditor')
  if (editor === undefined) {
    throw new HttpError(503, 'editor-unavailable', 'the config editor service is not available in this profile')
  }
  const findTarget = () => editor.entries().find((entry) => {
    const id = entry?.options?.id
    return typeof id === 'string' && (id === LLM_ENTRY_ID || id === `include:${LLM_ENTRY_ID}` || id.endsWith(`:${LLM_ENTRY_ID}`))
  })
  const target = findTarget()
  if (target === undefined) throw new HttpError(503, 'entry-missing', `profile has no "${LLM_ENTRY_ID}" loader entry`)

  const [goModels, zenFree] = await Promise.all([fetchGoModels(key), fetchZenFreeModels()])
  const installed = await readInstalledGoModelIds(ctx)
  const supportedProtocols = new Set(Object.values(GO_API_FOR_PROTOCOL))
  const planCatalog = planProtocolGroups(goModels)
  const forcedExtra = new Set()
  const preSkipped = new Map()

  let result = null
  // The first pass is usually enough; each retry moves one model the runtime
  // still rejected off the catalog route (the validation error names it).
  for (let attempt = 0; attempt <= goModels.length; attempt++) {
    const onCatalogRoute = []
    const extraGroups = new Map()
    const skipped = []
    for (const model of goModels) {
      if (preSkipped.has(model.id)) {
        skipped.push({ id: model.id, reason: preSkipped.get(model.id) })
        continue
      }
      const servedByCatalog = !forcedExtra.has(model.id) && (installed === null || installed.has(model.id))
      if (servedByCatalog) {
        onCatalogRoute.push(model)
        continue
      }
      if (typeof model.api !== 'string' || !supportedProtocols.has(model.api)
        || typeof model.baseURL !== 'string' || model.baseURL.length === 0) {
        preSkipped.set(model.id, 'protocol-unknown')
        skipped.push({ id: model.id, reason: 'protocol-unknown' })
        continue
      }
      const group = extraGroups.get(model.api)
      if (group === undefined) {
        extraGroups.set(model.api, { api: model.api, baseURL: model.baseURL, models: [model] })
      } else if (group.baseURL === model.baseURL) {
        group.models.push(model)
      } else {
        preSkipped.set(model.id, 'endpoint-conflict')
        skipped.push({ id: model.id, reason: 'endpoint-conflict' })
      }
    }

    let outcome = null
    try {
      await editor.edit(target, (current) => {
        const providers = { ...(current?.providers ?? {}) }
        const extras = []
        const extraModels = new Set()
        const desired = new Set()
        for (const group of extraGroups.values()) {
          const id = extraRouteId(group.api)
          const existing = providers[id]
          if (existing !== undefined && !isManagedExtraRoute(existing, group.api)) {
            for (const model of group.models) skipped.push({ id: model.id, reason: 'route-id-in-use' })
            continue
          }
          const profile = buildExtraRouteProfile(group.api, group.baseURL, group.models)
          providers[id] = profile
          desired.add(id)
          for (const model of group.models) extraModels.add(model.id)
          extras.push({
            id,
            displayName: profile.displayName,
            api: group.api,
            models: group.models.map((model) => model.id),
          })
        }
        // Drop plugin-owned extra routes whose models no longer need them.
        for (const [id, profile] of Object.entries(providers)) {
          if (!desired.has(id) && id.startsWith(EXTRA_ROUTE_PREFIX) && isManagedExtraRoute(profile, profile?.api)) {
            delete providers[id]
          }
        }
        const goProfile = providers[GO_PROVIDER_ID]
        if (goProfile !== undefined) {
          providers[GO_PROVIDER_ID] = { ...goProfile, models: onCatalogRoute.map(catalogModelEntry) }
        }
        const served = new Set(onCatalogRoute.map((model) => model.id))
        for (const id of extraModels) served.add(id)
        const before = new Set()
        if (goProfile !== undefined) {
          for (const model of goProfile.models ?? []) if (typeof model?.id === 'string') before.add(model.id)
        }
        for (const [id, profile] of Object.entries(current?.providers ?? {})) {
          if (!id.startsWith(EXTRA_ROUTE_PREFIX) || !isManagedExtraRoute(profile, profile?.api)) continue
          for (const model of profile.models ?? []) if (typeof model?.id === 'string') before.add(model.id)
        }
        const zenProfile = providers[ZEN_PROVIDER_ID]
        if (zenProfile !== undefined && zenFree.length > 0) {
          providers[ZEN_PROVIDER_ID] = { ...zenProfile, models: zenFree }
        }
        const planOutcome = applyPlanModelLists(providers, planCatalog.groups, planCatalog.unreachable, accounts)
        outcome = {
          added: [...served].filter((id) => !before.has(id)),
          removed: [...before].filter((id) => !served.has(id)),
          total: served.size,
          extras,
          skipped: [...skipped, ...planOutcome.skipped],
          plans: planOutcome.plans,
          created: planOutcome.created,
          warnings: planOutcome.warnings,
        }
        return { ...(current ?? {}), providers }
      })
      result = outcome
      break
    } catch (error) {
      const message = messageOf(error)
      const match = /provider "opencode-go" cannot serve model "([^"]+)"/.exec(message)
      if (match === null || attempt >= goModels.length) throw error
      const rejected = goModels.find((model) => model.id === match[1])
      if (rejected === undefined) throw error
      if (typeof rejected.api === 'string' && supportedProtocols.has(rejected.api)
        && typeof rejected.baseURL === 'string' && rejected.baseURL.length > 0) {
        forcedExtra.add(rejected.id)
      } else {
        preSkipped.set(rejected.id, 'protocol-unknown')
      }
    }
  }
  if (result === null) throw new Error('model list refresh did not settle')
  modelUsageCache = null
  catalogCache = null
  consoleUsageCache.clear()
  return {
    ok: true,
    added: result.added,
    removed: result.removed,
    total: result.total,
    zenFree: zenFree.length,
    extras: result.extras,
    skipped: result.skipped,
    plans: result.plans,
    created: result.created,
    warnings: result.warnings,
    at: Date.now(),
  }
}

/**
 * Host plugin entry: register the read-only state route and the model-refresh
 * action on DSH's authenticated Connection Fetch channel.
 * @param ctx - plugin context (requires `connection`).
 */
export function apply(ctx) {
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: '/api/dsh-usage/state',
        methods: ['GET', 'HEAD'],
        requestBody: 'buffered',
        async fetch(request) {
          try {
            let force = false
            try {
              force = new URL(request.url, 'http://localhost').searchParams.get('refresh') === '1'
            } catch {
              force = false
            }
            const state = await getState(resolveAccountProviders(ctx), { force })
            return Response.json(state, { headers: { 'cache-control': 'no-store' } })
          } catch (error) {
            const message = messageOf(error)
            try {
              ctx.logger.warn(new Error(`dsh-go-quota: state refresh failed: ${message}`))
            } catch {
              // logging must never break the response
            }
            return Response.json(
              { error: 'state-unavailable', message },
              { status: 503, headers: { 'cache-control': 'no-store' } },
            )
          }
        },
      }),
    'dsh-go-quota: GET /api/dsh-usage/state',
  )

  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: '/api/dsh-usage/refresh-models',
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch() {
          try {
            const result = await refreshModels(ctx)
            return Response.json(result, { headers: { 'cache-control': 'no-store' } })
          } catch (error) {
            const status = error instanceof HttpError ? error.status : 500
            const code = error instanceof HttpError ? error.code : 'refresh-failed'
            const message = messageOf(error)
            try {
              ctx.logger.warn(new Error(`dsh-go-quota: model refresh failed: ${message}`))
            } catch {
              // logging must never break the response
            }
            return Response.json(
              { ok: false, error: code, message },
              { status, headers: { 'cache-control': 'no-store' } },
            )
          }
        },
      }),
    'dsh-go-quota: POST /api/dsh-usage/refresh-models',
  )
}

/**
 * Internal helpers exposed for the zero-dependency test suite. Not part of the
 * plugin's public API and never registered on the Host.
 */
export const __testing = {
  refreshModels,
  fetchGoModels,
  goModelProtocol,
  goModelReasoningEfforts,
  fullModelEntry,
  planProtocolGroups,
  applyPlanModelLists,
  readAccounts,
  resolveAccountProviders,
  collectProviderProfiles,
  PLAN_PROTOCOLS,
}
