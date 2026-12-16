/**
 * dsh-go-quota — Host half.
 *
 * Serves two JSON endpoints consumed by the Client half's Settings → Usage panel:
 *
 *  - `GET /dsh-usage/state` — read-only snapshot:
 *      1. OpenCode Go plan quota from `https://opencode.ai/zen/go/v1/usage`
 *         (official rolling/weekly/monthly percentages, key bearer token).
 *      2. Local token totals from the session projection cache under
 *         `$DSH_HOME/storages/session_projcache/sessions/*.json`.
 *      3. Per-model usage and estimated cost, aggregated from the session logs
 *         (`$DSH_HOME/sessions/**\/session.v4.jsonl.zstd`, concatenated zstd
 *         frames) and priced with the official Go model catalog.
 *
 *  - `POST /dsh-usage/refresh-models` — pull the current official Go model
 *    catalog and rewrite the `llm-pi-ai` profile config through the Config
 *    Editor, so newly listed models appear and removed ones disappear without
 *    hand-editing `cordis.patch.yml`.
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

/** The endpoint needs the browser HTTP carrier. */
export const inject = ['webServer']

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

/** Thinking levels accepted by the pi-ai `reasoningEfforts` model field. */
const GO_REASONING_LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** Serve a cached quota/token snapshot for this long. */
const CACHE_TTL_MS = 30_000

/** The model usage scan is heavier; keep its own snapshot a bit longer. */
const MODEL_CACHE_TTL_MS = 60_000

/** The model catalog changes rarely; one hour is plenty. */
const CATALOG_TTL_MS = 60 * 60 * 1000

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
  const usedCostByModel = new Map(goRows.map((row) => [row.model, row.cost]))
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
 * @returns the JSON payload.
 */
async function buildState(accounts, accountsReason, accountsMessage) {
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
 * @returns the JSON payload.
 */
async function getState(providerMap) {
  const { accounts, reason, message } = await readAccounts(providerMap)
  const signature = accounts.map((account) => account.fingerprint).join(',')
  const now = Date.now()
  if (cache !== null && now - cache.at < CACHE_TTL_MS && cache.signature === signature) {
    return cache.value
  }
  if (inFlight !== null) return inFlight
  inFlight = buildState(accounts, reason, message).finally(() => {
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

/** Selectable reasoning levels derived from the official Go catalog capabilities. */
function goModelReasoningEfforts(model) {
  const reasoning = model?.capabilities?.reasoning
  if (reasoning?.supported !== true) return undefined
  const efforts = {}
  if (reasoning.toggle === true) efforts.off = null
  for (const level of Array.isArray(reasoning.effort) ? reasoning.effort : []) {
    if (GO_REASONING_LEVELS.has(level)) efforts[level] = level
  }
  return Object.keys(efforts).length > 0 ? efforts : undefined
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
function extraModelEntry(model) {
  const entry = catalogModelEntry(model)
  if (model.input !== undefined) entry.input = model.input
  if (model.reasoningEfforts !== undefined) entry.reasoningEfforts = model.reasoningEfforts
  return entry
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
 * Refresh the Go (and optional Zen-free) model list inside the `llm-pi-ai`
 * profile config through the Config Editor, which validates the candidate,
 * writes the profile patch atomically, and reloads the plugin.
 *
 * DSH 0.3 refuses a model its installed pi-ai catalog does not list when the
 * provider's installed models span more than one API protocol (opencode-go
 * has four). Such models are put on plugin-managed extra routes that declare
 * the protocol and endpoint the official catalog reports instead; when DSH
 * later learns them, a refresh moves them back and drops the extra route.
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
        outcome = {
          added: [...served].filter((id) => !before.has(id)),
          removed: [...before].filter((id) => !served.has(id)),
          total: served.size,
          extras,
          skipped: [...skipped],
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
  return {
    ok: true,
    added: result.added,
    removed: result.removed,
    total: result.total,
    zenFree: zenFree.length,
    extras: result.extras,
    skipped: result.skipped,
    at: Date.now(),
  }
}

/** Write one JSON response. */
function sendJson(res, status, value, method) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(method === 'HEAD' ? undefined : body)
}

/**
 * Host plugin entry: register the read-only state route and the model-refresh
 * action on the browser carrier.
 * @param ctx - plugin context (requires `webServer`).
 */
export function apply(ctx) {
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-usage/state',
        async handler(req, res) {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow: 'GET, HEAD' })
            res.end()
            return
          }
          try {
            const state = await getState(resolveAccountProviders(ctx))
            sendJson(res, 200, state, req.method)
          } catch (error) {
            const message = messageOf(error)
            try {
              ctx.logger.warn(new Error(`dsh-go-quota: state refresh failed: ${message}`))
            } catch {
              // logging must never break the response
            }
            sendJson(res, 503, { error: 'state-unavailable', message }, req.method)
          }
        },
      }),
    'dsh-go-quota: GET /dsh-usage/state',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-usage/refresh-models',
        async handler(req, res) {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          try {
            const result = await refreshModels(ctx)
            sendJson(res, 200, result, req.method)
          } catch (error) {
            const status = error instanceof HttpError ? error.status : 500
            const code = error instanceof HttpError ? error.code : 'refresh-failed'
            const message = messageOf(error)
            try {
              ctx.logger.warn(new Error(`dsh-go-quota: model refresh failed: ${message}`))
            } catch {
              // logging must never break the response
            }
            sendJson(res, status, { ok: false, error: code, message }, req.method)
          }
        },
      }),
    'dsh-go-quota: POST /dsh-usage/refresh-models',
  )
}
