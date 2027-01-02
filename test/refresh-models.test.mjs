import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { __testing } from '../index.js'

const { refreshModels, goModelReasoningEfforts } = __testing

const CATALOG_URL = 'https://opencode.ai/inference/go/v1/models'
const ZEN_URL = 'https://opencode.ai/zen/v1/models'
const GO_BASES = {
  'chat-completions': 'https://opencode.ai/inference/go/openai/v1',
  responses: 'https://opencode.ai/inference/go/openai/v1',
  messages: 'https://opencode.ai/inference/go/anthropic/v1',
  interactions: 'https://opencode.ai/inference/go/google/v1beta',
  'weird-proto': 'https://opencode.ai/inference/go/weird',
}
const HARNESS_BASE = {
  'openai-completions': 'https://opencode.ai/inference/go/openai/v1',
  'openai-responses': 'https://opencode.ai/inference/go/openai/v1',
  'anthropic-messages': 'https://opencode.ai/inference/go/anthropic',
  'google-generative-ai': 'https://opencode.ai/inference/go/google/v1beta',
}

function goModel(id, options = {}) {
  const api = options.api ?? 'chat-completions'
  const model = {
    id,
    object: 'model',
    name: options.name ?? id,
    type: options.type ?? 'chat',
    modalities: { input: options.input ?? ['text'] },
    limit: { context: options.context ?? 100000, output: options.maxTokens ?? 10000 },
  }
  if (options.reasoning !== undefined) model.capabilities = { reasoning: options.reasoning }
  if (api !== null) {
    model.api = { [api]: { base_url: GO_BASES[api] ?? 'https://opencode.ai/inference/go/other' } }
    model.recommended_api = api
  }
  return model
}

function defaultCatalog() {
  return [
    goModel('chat-known', { name: 'Chat Known', context: 128000, maxTokens: 16000, input: ['text', 'image/png'], reasoning: { supported: true, toggle: true, effort: ['low', 'high', 'max'] } }),
    goModel('chat-new', { name: 'Chat New', context: 200000, maxTokens: 32768, input: ['text', 'image/jpeg'], reasoning: { supported: true, toggle: true, effort: ['low', 'medium'] } }),
    goModel('chat-known-2', { name: 'Chat Known 2', context: 64000, maxTokens: 8000, input: ['text'] }),
    goModel('toggle-only', { name: 'Toggle Only', context: 32000, maxTokens: 4000, input: ['text'], reasoning: { supported: true, toggle: true, effort: [] } }),
    goModel('resp-known', { api: 'responses', name: 'Resp Known', context: 300000, maxTokens: 24000, input: ['text', 'image/webp'], reasoning: { supported: true, effort: ['high', 'max'] } }),
    goModel('resp-new', { api: 'responses', name: 'Resp New', context: 400000, maxTokens: 32000, reasoning: { supported: true, toggle: true, effort: ['max'] } }),
    goModel('anth-known', { api: 'messages', name: 'Anth Known', context: 500000, maxTokens: 64000, input: ['text', 'image/png'], reasoning: { supported: true, effort: ['xhigh', 'max'] } }),
    goModel('anth-known-2', { api: 'messages', name: 'Anth Known 2', context: 256000, maxTokens: 16000 }),
    goModel('gem-known', { api: 'interactions', name: 'Gem Known', context: 1048576, maxTokens: 65536, input: ['text', 'image/png'], reasoning: { supported: true, toggle: true, effort: ['low', 'medium', 'high'] } }),
    goModel('weird-model', { api: 'weird-proto', name: 'Weird', context: 8000, maxTokens: 1000 }),
    goModel('embed-1', { type: 'embedding', context: 0, maxTokens: 0 }),
  ]
}

const DEFAULT_INSTALLED = ['chat-known', 'chat-known-2', 'toggle-only', 'resp-known', 'anth-known', 'anth-known-2', 'gem-known']

const EXPECTED = {
  'chat-known': { id: 'chat-known', name: 'Chat Known', contextWindow: 128000, maxTokens: 16000, input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' } },
  'chat-new': { id: 'chat-new', name: 'Chat New', contextWindow: 200000, maxTokens: 32768, input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', medium: 'medium' } },
  'chat-known-2': { id: 'chat-known-2', name: 'Chat Known 2', contextWindow: 64000, maxTokens: 8000, input: ['text'] },
  'toggle-only': { id: 'toggle-only', name: 'Toggle Only', contextWindow: 32000, maxTokens: 4000, input: ['text'] },
  'resp-known': { id: 'resp-known', name: 'Resp Known', contextWindow: 300000, maxTokens: 24000, input: ['text', 'image'], reasoningEfforts: { high: 'high', max: 'max' } },
  'resp-new': { id: 'resp-new', name: 'Resp New', contextWindow: 400000, maxTokens: 32000, input: ['text'], reasoningEfforts: { off: null, max: 'max' } },
  'anth-known': { id: 'anth-known', name: 'Anth Known', contextWindow: 500000, maxTokens: 64000, input: ['text', 'image'], reasoningEfforts: { xhigh: 'xhigh', max: 'max' } },
  'anth-known-2': { id: 'anth-known-2', name: 'Anth Known 2', contextWindow: 256000, maxTokens: 16000, input: ['text'] },
  'gem-known': { id: 'gem-known', name: 'Gem Known', contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'], reasoningEfforts: { off: null, low: 'low', medium: 'medium', high: 'high' } },
}

const PROTOCOLS = [
  { api: 'openai-completions', suffix: '', label: 'Chat', ids: ['chat-known', 'chat-new', 'chat-known-2', 'toggle-only'] },
  { api: 'openai-responses', suffix: '-responses', label: 'Responses', ids: ['resp-known', 'resp-new'] },
  { api: 'anthropic-messages', suffix: '-anthropic', label: 'Qwen', ids: ['anth-known', 'anth-known-2'] },
  { api: 'google-generative-ai', suffix: '-gemini', label: 'Gemini', ids: ['gem-known'] },
]

function oldModel(id = 'retired-model') {
  return { id, name: 'Retired Model', contextWindow: 4096, maxTokens: 1024 }
}

/** A realistic profile with the primary route and four routes per numbered plan. */
function baseProviders(ordinals = [2, 3]) {
  const providers = {
    'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [oldModel('legacy-main')] },
  }
  for (const ordinal of ordinals) {
    for (const protocol of PROTOCOLS) {
      const id = `opencode-go-${ordinal}${protocol.suffix}`
      providers[id] = {
        displayName: `OpenCode Go ${ordinal} · ${protocol.label}`,
        apiKeyEnv: `OPENCODE_GO_API_KEY_${ordinal}`,
        api: protocol.api,
        baseURL: HARNESS_BASE[protocol.api],
        headers: { 'x-opencode-session': `dsh-opencode-go-${ordinal}${protocol.suffix}` },
        models: [oldModel(`legacy-${ordinal}-${protocol.api}`)],
      }
    }
  }
  return providers
}

function validateProviders(providers, installedIds, rejectMainModels, options = {}) {
  if (typeof options.failOn === 'function') options.failOn({ providers, attempt: options.attempt })
  const installed = new Set(installedIds)
  for (const [id, profile] of Object.entries(providers)) {
    if (profile === null || typeof profile !== 'object') throw new Error(`provider "${id}" must be an object`)
    const models = profile.models
    if (!Array.isArray(models)) throw new Error(`provider "${id}" models must be a list`)
    if (id === 'opencode-zen-free') {
      if (models.length === 0) throw new Error('provider "opencode-zen-free" resolves no models')
      continue
    }
    if (id === 'opencode-go') {
      for (const entry of models) {
        if (rejectMainModels.includes(entry.id) || !installed.has(entry.id)) {
          throw new Error(`provider "opencode-go" cannot serve model "${entry.id}"`)
        }
        const extraFields = Object.keys(entry).filter((key) => !['id', 'name', 'contextWindow', 'maxTokens'].includes(key))
        if (extraFields.length > 0) throw new Error(`provider "opencode-go" model "${entry.id}" has unexpected fields: ${extraFields}`)
      }
      continue
    }
    if (models.length === 0) {
      throw new Error(`provider "${id}" resolves no models; the installed catalog does not describe this route, so its models must be listed in configuration`)
    }
    for (const entry of models) {
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string') throw new Error(`provider "${id}" has a malformed model entry`)
      if (!Number.isInteger(entry.contextWindow) || entry.contextWindow <= 0) throw new Error(`provider "${id}" model "${entry.id}" contextWindow must be a positive integer`)
      if (entry.maxTokens !== undefined && (!Number.isInteger(entry.maxTokens) || entry.maxTokens <= 0)) throw new Error(`provider "${id}" model "${entry.id}" maxTokens must be a positive integer`)
      if (entry.reasoningEfforts !== undefined) {
        const efforts = entry.reasoningEfforts
        if (efforts !== false) {
          if (efforts === null || typeof efforts !== 'object' || Object.keys(efforts).length === 0) {
            throw new Error(`model "${entry.id}" has an empty reasoningEfforts`)
          }
          const levels = Object.keys(efforts)
          for (const level of levels) {
            if (!['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level)) throw new Error(`model "${entry.id}" reasoningEfforts.${level} is not a thinking level`)
            const wire = efforts[level]
            if (wire === null) {
              if (level !== 'off') throw new Error(`model "${entry.id}" reasoningEfforts.${level} needs the wire value dispatch should send; only "off" may leave it empty`)
            } else if (typeof wire !== 'string' || wire.length === 0) {
              throw new Error(`model "${entry.id}" reasoningEfforts.${level} must not be an empty string`)
            }
          }
          if (!levels.some((level) => level !== 'off')) {
            throw new Error(`model "${entry.id}" reasoningEfforts offers no level beyond "off"; declare a thinking level, or set reasoningEfforts to false for a non-reasoning model`)
          }
        }
      }
    }
    if (/^opencode-go-\d+(-|$)/.test(id)) {
      if (!['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'].includes(profile.api)) {
        throw new Error(`provider "${id}" declares unsupported api "${profile.api}"`)
      }
      if (!Object.values(HARNESS_BASE).includes(profile.baseURL)) {
        // custom bases are allowed; the anthropic /v1 mistake is not
        if (profile.api === 'anthropic-messages' && String(profile.baseURL).endsWith('/v1')) {
          throw new Error(`provider "${id}" anthropic baseURL must not end with /v1`)
        }
      }
    }
  }
}

function makeEditor(initialProviders, options = {}) {
  const editor = {
    state: {
      providers: structuredClone(initialProviders),
      others: structuredClone(options.others ?? []),
    },
    attempts: 0,
    entries() {
      return [
        { options: { id: 'llm-pi-ai', config: { providers: structuredClone(editor.state.providers) } } },
        ...structuredClone(editor.state.others),
      ]
    },
    edit(target, fn) {
      editor.attempts += 1
      const current = { providers: structuredClone(editor.state.providers) }
      const next = fn(current)
      validateProviders(
        next.providers,
        typeof options.installed === 'function' ? options.installed() : (options.installed ?? DEFAULT_INSTALLED),
        options.rejectMainModels ?? [],
        { failOn: options.failOn, attempt: editor.attempts },
      )
      editor.state.providers = structuredClone(next.providers)
      return next
    },
  }
  return editor
}

async function makeEnv(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-go-quota-test-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const originalFetch = globalThis.fetch
  t.after(async () => {
    globalThis.fetch = originalFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(dir, { recursive: true, force: true })
  })
  const env = {
    dir,
    catalog: options.catalog ?? defaultCatalog(),
    zen: options.zen ?? [{ id: 'free-1-free', name: 'Free 1' }, { id: 'paid-model', name: 'Paid' }, { id: 'big-pickle', name: 'Big Pickle' }],
    installed: (options.installed ?? DEFAULT_INSTALLED).slice(),
    calls: [],
    editorUnavailable: false,
  }
  env.writeCredentials = async (refs = [['OPENCODE_GO_API_KEY', 'sk-primary-secret']]) => {
    const lines = ['version: 1', 'refs:', ...refs.map(([name, value]) => `  ${name}: ${value}`), '']
    await writeFile(join(dir, '.credentials.yaml'), lines.join('\n'), 'utf8')
  }
  await env.writeCredentials(options.refs)
  const others = options.others ?? [
    { options: { id: 'agent-default-model', config: { provider: 'opencode-go-3', model: 'chat-known', reasoningEffort: 'max' } } },
    { options: { id: 'auxiliary-model', config: { model: { provider: 'opencode-go-2', model: 'chat-known' }, reasoningEffort: 'high' } } },
  ]
  const editor = makeEditor(options.providers ?? {}, {
    installed: () => env.installed,
    rejectMainModels: options.rejectMainModels,
    failOn: options.failOn,
    others,
  })
  env.editor = editor
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? input)
    const headers = init.headers ?? {}
    env.calls.push({
      url,
      method: init.method ?? 'GET',
      auth: headers.authorization ?? headers.Authorization ?? null,
      body: init.body ?? null,
    })
    if (url === CATALOG_URL) {
      const data = typeof env.catalog === 'function' ? env.catalog() : env.catalog
      return { ok: true, status: 200, json: async () => ({ object: 'list', data }) }
    }
    if (url === ZEN_URL) {
      return { ok: true, status: 200, json: async () => ({ object: 'list', data: env.zen }) }
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  env.ctx = {
    get(name) {
      if (name === 'configEditor') return env.editorUnavailable ? undefined : editor
      if (name === 'llm') return { discoverModels: async () => env.installed.map((id) => ({ id })) }
      return undefined
    },
    logger: { warn() {} },
  }
  env.catalogCalls = () => env.calls.filter((call) => call.url === CATALOG_URL)
  env.zenCalls = () => env.calls.filter((call) => call.url === ZEN_URL)
  return env
}

const refsOf = (ordinals) => [['OPENCODE_GO_API_KEY', 'sk-primary-secret'], ...ordinals.map((n) => [`OPENCODE_GO_API_KEY_${n}`, `sk-plan-${n}`])]

function idsOf(models) {
  return models.map((model) => model.id)
}

function expectedFullFor(ids) {
  return ids.map((id) => structuredClone(EXPECTED[id]))
}

test('goModelReasoningEfforts: a map with only off is dropped; empty capabilities are dropped', () => {
  assert.equal(goModelReasoningEfforts({ capabilities: { reasoning: { supported: true, toggle: true, effort: [] } } }), undefined)
  assert.equal(goModelReasoningEfforts({ capabilities: { reasoning: { supported: true } } }), undefined)
  assert.deepEqual(
    goModelReasoningEfforts({ capabilities: { reasoning: { supported: true, toggle: true, effort: ['minimal', 'high', 'none'] } } }),
    { off: null, minimal: 'minimal', high: 'high' },
  )
})

test('single plan: old main + extra + zen behaviour is preserved and the catalog is requested once', async (t) => {
  const env = await makeEnv(t, {
    providers: {
      'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [oldModel('legacy-main')] },
      'opencode-zen-free': {
        displayName: 'OpenCode Zen · Free',
        apiKeyEnv: 'OPENCODE_GO_API_KEY',
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:8791/v1',
        headers: { 'x-opencode-session': 'zen-free' },
        models: [{ id: 'old-free', name: 'Old Free' }],
      },
    },
  })
  const result = await refreshModels(env.ctx)
  const providers = env.editor.state.providers

  assert.equal(env.catalogCalls().length, 1)
  assert.equal(env.zenCalls().length, 1)
  assert.equal(env.catalogCalls()[0].auth, 'Bearer sk-primary-secret')
  assert.equal(env.calls.length, 2)
  assert.equal(result.ok, true)
  assert.deepEqual(result.plans, [])
  assert.deepEqual(result.created, [])
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(result.skipped, [{ id: 'weird-model', reason: 'protocol-unknown' }])
  assert.deepEqual(idsOf(providers['opencode-go'].models), ['chat-known', 'chat-known-2', 'toggle-only', 'resp-known', 'anth-known', 'anth-known-2', 'gem-known'])
  for (const entry of providers['opencode-go'].models) {
    assert.deepEqual(Object.keys(entry), ['id', 'name', 'contextWindow', 'maxTokens'])
  }
  assert.deepEqual(result.added, ['chat-known', 'chat-known-2', 'toggle-only', 'resp-known', 'anth-known', 'anth-known-2', 'gem-known', 'chat-new', 'resp-new'])
  assert.deepEqual(result.removed, ['legacy-main'])
  assert.equal(result.total, 9)
  assert.equal(result.zenFree, 2)
  assert.equal(result.extras.length, 2)

  assert.deepEqual(result.extras.map((extra) => ({ id: extra.id, api: extra.api, models: extra.models })), [
    { id: 'opencode-go-extra-openai-completions', api: 'openai-completions', models: ['chat-new'] },
    { id: 'opencode-go-extra-openai-responses', api: 'openai-responses', models: ['resp-new'] },
  ])
  assert.deepEqual(providers['opencode-go-extra-openai-completions'].models, [EXPECTED['chat-new']])
  assert.deepEqual(providers['opencode-go-extra-openai-responses'].models, [EXPECTED['resp-new']])
  assert.equal(providers['opencode-go-extra-openai-responses'].displayName, 'OpenCode Go · extra (Responses)')
  assert.equal(providers['opencode-go-extra-openai-responses'].baseURL, GO_BASES.responses)

  // Zen-free models are still refreshed and its other fields survive.
  assert.deepEqual(idsOf(providers['opencode-zen-free'].models), ['free-1-free', 'big-pickle'])
  assert.equal(providers['opencode-zen-free'].displayName, 'OpenCode Zen · Free')
  assert.equal(providers['opencode-zen-free'].baseURL, 'http://127.0.0.1:8791/v1')

  // Default / auxiliary model entries live outside the providers map and are untouched.
  assert.deepEqual(env.editor.state.others.map((entry) => entry.options.id), ['agent-default-model', 'auxiliary-model'])
  assert.equal(env.editor.state.others[0].options.config.provider, 'opencode-go-3')
  assert.equal(env.editor.state.others[0].options.config.reasoningEffort, 'max')

  // Account provider merge works for the primary plan.
  const merged = __testing.resolveAccountProviders(env.ctx)
  assert.deepEqual(merged.get('OPENCODE_GO_API_KEY').sort(), [
    'opencode-go', 'opencode-go-extra-openai-completions', 'opencode-go-extra-openai-responses', 'opencode-zen-free',
  ])
})

test('three plans: the same protocol-grouped list is copied onto every plan route; route heads are preserved', async (t) => {
  const providers = baseProviders([2, 3])
  providers['opencode-go-2'].displayName = 'My Go 2 Chat'
  providers['opencode-go-2'].baseURL = 'https://gateway.example/v1'
  providers['opencode-go-2'].headers['x-custom'] = 'keep-me'
  providers['opencode-go-2'].note = 'preserve this'
  providers['opencode-go-3-anthropic'].displayName = 'My Go 3 Anthropic'
  providers['opencode-go-3-anthropic'].baseURL = 'https://gateway.example/anthropic'
  providers['opencode-go-3-anthropic'].headers['x-custom'] = 'also-keep'
  const env = await makeEnv(t, { providers, refs: refsOf([2, 3]) })
  const result = await refreshModels(env.ctx)
  const next = env.editor.state.providers

  // One official catalog request, with the primary key only; nothing per plan.
  assert.equal(env.catalogCalls().length, 1)
  assert.equal(env.zenCalls().length, 1)
  assert.deepEqual(env.calls.map((call) => call.url).sort(), [CATALOG_URL, ZEN_URL].sort())
  assert.equal(env.catalogCalls()[0].auth, 'Bearer sk-primary-secret')
  assert.equal(env.calls.some((call) => call.url.includes('sk-plan-') || call.method !== 'GET'), false)

  assert.equal(result.plans.length, 2)
  assert.deepEqual(result.plans.map((plan) => plan.id), ['go-2', 'go-3'])
  for (const ordinal of [2, 3]) {
    const plan = result.plans.find((item) => item.id === `go-${ordinal}`)
    assert.equal(plan.ref, `OPENCODE_GO_API_KEY_${ordinal}`)
    assert.equal(plan.label, `OpenCode Go ${ordinal}`)
    assert.equal(plan.total, 9)
    assert.deepEqual(plan.created, [])
    assert.deepEqual(plan.warnings, [])
    assert.deepEqual(plan.skipped, [{ id: 'weird-model', reason: 'protocol-unknown' }])
    assert.deepEqual(plan.routes.map((route) => route.id), PROTOCOLS.map((protocol) => `opencode-go-${ordinal}${protocol.suffix}`))
    assert.equal(plan.added.length, 9)
    assert.equal(plan.removed.length, 4)
    for (const protocol of PROTOCOLS) {
      const routeId = `opencode-go-${ordinal}${protocol.suffix}`
      assert.deepEqual(idsOf(next[routeId].models), protocol.ids)
      assert.deepEqual(next[routeId].models, expectedFullFor(protocol.ids))
      const route = plan.routes.find((item) => item.id === routeId)
      assert.equal(route.api, protocol.api)
      assert.deepEqual(route.models, protocol.ids)
    }
  }
  // Every plan gets identical entries per protocol: it is a copy, not a re-derivation.
  for (const protocol of PROTOCOLS) {
    assert.deepEqual(
      next[`opencode-go-2${protocol.suffix}`].models,
      next[`opencode-go-3${protocol.suffix}`].models,
    )
  }
  // Routes get equal copies without sharing object references (no YAML anchors).
  const chatA = next['opencode-go-2'].models.find((model) => model.id === 'chat-known')
  const chatB = next['opencode-go-3'].models.find((model) => model.id === 'chat-known')
  assert.notEqual(chatA.reasoningEfforts, chatB.reasoningEfforts)
  assert.notEqual(chatA.input, chatB.input)

  // Existing route fields are preserved; only models changed.
  assert.equal(next['opencode-go-2'].displayName, 'My Go 2 Chat')
  assert.equal(next['opencode-go-2'].apiKeyEnv, 'OPENCODE_GO_API_KEY_2')
  assert.equal(next['opencode-go-2'].api, 'openai-completions')
  assert.equal(next['opencode-go-2'].baseURL, 'https://gateway.example/v1')
  assert.deepEqual(next['opencode-go-2'].headers, { 'x-opencode-session': 'dsh-opencode-go-2', 'x-custom': 'keep-me' })
  assert.equal(next['opencode-go-2'].note, 'preserve this')
  assert.equal(next['opencode-go-3-anthropic'].displayName, 'My Go 3 Anthropic')
  assert.equal(next['opencode-go-3-anthropic'].baseURL, 'https://gateway.example/anthropic')
  assert.deepEqual(next['opencode-go-3-anthropic'].headers, { 'x-opencode-session': 'dsh-opencode-go-3-anthropic', 'x-custom': 'also-keep' })

  // Entries carry full capability fields, never transport metadata.
  for (const model of next['opencode-go-2'].models) {
    assert.equal('api' in model, false)
    assert.equal('baseURL' in model, false)
    assert.ok('input' in model)
  }
  assert.equal('reasoningEfforts' in next['opencode-go-2'].models.find((model) => model.id === 'toggle-only'), false)

  // Main summary keeps its old primary-only meaning.
  assert.equal(result.total, 9)
  assert.deepEqual(result.created, [])
  assert.deepEqual(result.warnings, [])
  assert.equal(result.zenFree, 2)

  // Every plan's four routes merge into its own account.
  const merged = __testing.resolveAccountProviders(env.ctx)
  assert.deepEqual(merged.get('OPENCODE_GO_API_KEY_2').sort(), ['opencode-go-2', 'opencode-go-2-anthropic', 'opencode-go-2-gemini', 'opencode-go-2-responses'])
  assert.deepEqual(merged.get('OPENCODE_GO_API_KEY_3').sort(), ['opencode-go-3', 'opencode-go-3-anthropic', 'opencode-go-3-gemini', 'opencode-go-3-responses'])
})

test('a fourth plan with credentials but no routes gets its four routes created and merged', async (t) => {
  const env = await makeEnv(t, { providers: baseProviders([2, 3]), refs: refsOf([2, 3, 4]) })
  const result = await refreshModels(env.ctx)
  const next = env.editor.state.providers

  const plan = result.plans.find((item) => item.id === 'go-4')
  assert.ok(plan)
  assert.equal(plan.ref, 'OPENCODE_GO_API_KEY_4')
  assert.equal(plan.total, 9)
  assert.deepEqual([...plan.added].sort(), PROTOCOLS.flatMap((protocol) => protocol.ids).sort())
  assert.deepEqual(plan.removed, [])
  assert.deepEqual(plan.warnings, [])
  assert.deepEqual(plan.created, PROTOCOLS.map((protocol) => `opencode-go-4${protocol.suffix}`))
  assert.deepEqual([...result.created].sort(), [...plan.created].sort())
  for (const protocol of PROTOCOLS) {
    const id = `opencode-go-4${protocol.suffix}`
    assert.deepEqual(next[id], {
      displayName: `OpenCode Go 4 · ${protocol.label}`,
      apiKeyEnv: 'OPENCODE_GO_API_KEY_4',
      api: protocol.api,
      baseURL: HARNESS_BASE[protocol.api],
      headers: { 'x-opencode-session': `dsh-opencode-go-4${protocol.suffix}` },
      models: expectedFullFor(protocol.ids),
    })
  }
  assert.equal(next['opencode-go-4-anthropic'].baseURL, 'https://opencode.ai/inference/go/anthropic')
  // Existing plans are updated at the same time.
  assert.deepEqual(idsOf(next['opencode-go-2'].models), PROTOCOLS[0].ids)
  assert.deepEqual(idsOf(next['opencode-go-3-gemini'].models), ['gem-known'])

  const merged = __testing.resolveAccountProviders(env.ctx)
  assert.deepEqual(merged.get('OPENCODE_GO_API_KEY_4').sort(), [
    'opencode-go-4', 'opencode-go-4-anthropic', 'opencode-go-4-gemini', 'opencode-go-4-responses',
  ])
  // readAccounts(providerMap) exposes the new account with all its routes.
  const accounts = await __testing.readAccounts(merged)
  assert.equal(accounts.accounts.find((account) => account.id === 'go-4').providers.length, 4)
  assert.equal(env.catalogCalls().length, 1)
})

test('a plan missing one protocol route gets it created without touching the other routes', async (t) => {
  const providers = baseProviders([2, 3])
  delete providers['opencode-go-2-anthropic']
  const env = await makeEnv(t, { providers, refs: refsOf([2, 3]) })
  const result = await refreshModels(env.ctx)
  const next = env.editor.state.providers

  const plan = result.plans.find((item) => item.id === 'go-2')
  assert.deepEqual(plan.created, ['opencode-go-2-anthropic'])
  assert.deepEqual(next['opencode-go-2-anthropic'], {
    displayName: 'OpenCode Go 2 · Qwen',
    apiKeyEnv: 'OPENCODE_GO_API_KEY_2',
    api: 'anthropic-messages',
    baseURL: 'https://opencode.ai/inference/go/anthropic',
    headers: { 'x-opencode-session': 'dsh-opencode-go-2-anthropic' },
    models: expectedFullFor(PROTOCOLS[2].ids),
  })
  assert.deepEqual(idsOf(next['opencode-go-2'].models), PROTOCOLS[0].ids)
  assert.deepEqual(plan.routes.map((route) => route.id).sort(), ['opencode-go-2', 'opencode-go-2-anthropic', 'opencode-go-2-gemini', 'opencode-go-2-responses'])
  // The other plan is fully updated and created nothing.
  assert.deepEqual(result.plans.find((item) => item.id === 'go-3').created, [])
  assert.deepEqual(idsOf(next['opencode-go-3-anthropic'].models), PROTOCOLS[2].ids)
})

test('a route-id conflict is never overwritten and is reported with skipped models', async (t) => {
  const providers = baseProviders([2])
  delete providers['opencode-go-2-anthropic']
  const foreign = {
    displayName: 'Someone Else Anthropic',
    apiKeyEnv: 'SOME_OTHER_CREDENTIAL',
    api: 'anthropic-messages',
    baseURL: 'https://elsewhere.example/anthropic',
    headers: { 'x-opencode-session': 'foreign' },
    models: [{ id: 'foreign-model', name: 'Foreign', contextWindow: 1000, maxTokens: 100 }],
  }
  providers['opencode-go-2-anthropic'] = structuredClone(foreign)
  const env = await makeEnv(t, { providers, refs: refsOf([2]) })
  const result = await refreshModels(env.ctx)
  const next = env.editor.state.providers

  assert.deepEqual(next['opencode-go-2-anthropic'], foreign)
  const plan = result.plans.find((item) => item.id === 'go-2')
  assert.deepEqual(plan.created, [])
  assert.deepEqual(plan.warnings, [{ plan: 'go-2', route: 'opencode-go-2-anthropic', api: 'anthropic-messages', reason: 'route-id-in-use' }])
  assert.deepEqual(result.warnings, plan.warnings)
  for (const id of PROTOCOLS[2].ids) {
    assert.ok(plan.skipped.some((item) => item.id === id && item.reason === 'route-missing'))
    assert.ok(result.skipped.some((item) => item.id === id && item.reason === 'route-missing' && item.plan === 'go-2'))
  }
  assert.equal(plan.total, 7)
  // The remaining three protocols were still updated.
  assert.deepEqual(idsOf(next['opencode-go-2'].models), PROTOCOLS[0].ids)
  assert.deepEqual(idsOf(next['opencode-go-2-responses'].models), PROTOCOLS[1].ids)
  assert.deepEqual(idsOf(next['opencode-go-2-gemini'].models), PROTOCOLS[3].ids)
})

test('a model disappearing from the catalog is removed; a whole empty protocol route is removed with a warning', async (t) => {
  // First refresh with the full catalog, then drop the only Gemini model.
  const env = await makeEnv(t, { providers: baseProviders([2]), refs: refsOf([2]) })
  await refreshModels(env.ctx)
  assert.ok(env.editor.state.providers['opencode-go-2-gemini'])
  env.catalog = defaultCatalog().filter((model) => model.id !== 'gem-known')
  const result = await refreshModels(env.ctx)
  const next = env.editor.state.providers
  const plan = result.plans.find((item) => item.id === 'go-2')

  assert.equal('opencode-go-2-gemini' in next, false)
  assert.deepEqual(plan.warnings, [{ plan: 'go-2', route: 'opencode-go-2-gemini', api: 'google-generative-ai', reason: 'protocol-empty' }])
  assert.deepEqual(result.warnings, plan.warnings)
  assert.deepEqual(plan.removed, ['gem-known'])
  assert.deepEqual(plan.added, [])
  assert.equal(plan.total, 8)
  assert.deepEqual(plan.routes.map((route) => route.id), ['opencode-go-2', 'opencode-go-2-responses', 'opencode-go-2-anthropic'])
  assert.ok(result.removed.includes('gem-known'))
  // Other protocols still carry their models; no route has an empty models list.
  for (const profile of Object.values(next)) {
    assert.ok(profile.models.length > 0, `provider should not have empty models`)
  }
})

test('refresh is idempotent and a retired model is reported per plan', async (t) => {
  const env = await makeEnv(t, { providers: baseProviders([2, 3]), refs: refsOf([2, 3]) })
  const first = await refreshModels(env.ctx)
  assert.equal(first.plans.length, 2)
  const before = structuredClone(env.editor.state.providers)

  // Without resp-known the Responses group still has resp-new; the model is retired.
  env.catalog = defaultCatalog().filter((model) => model.id !== 'resp-known')
  const second = await refreshModels(env.ctx)
  const after = env.editor.state.providers
  for (const plan of second.plans) {
    assert.deepEqual(plan.added, [])
    assert.deepEqual(plan.removed, ['resp-known'])
    assert.equal(plan.total, 8)
    assert.deepEqual(plan.created, [])
  }
  assert.deepEqual(idsOf(after['opencode-go-2-responses'].models), ['resp-new'])
  assert.deepEqual(idsOf(after['opencode-go-3-responses'].models), ['resp-new'])
  assert.deepEqual(second.added, [])
  assert.deepEqual(second.removed, ['resp-known'])
  assert.equal(second.total, 8)
  assert.equal(before['opencode-go-2-responses'].models.length + before['opencode-go-3-responses'].models.length, 4)

  // Third refresh with the same catalog changes nothing at all.
  const snapshot = structuredClone(env.editor.state.providers)
  const third = await refreshModels(env.ctx)
  assert.deepEqual(third.added, [])
  assert.deepEqual(third.removed, [])
  assert.deepEqual(third.created, [])
  for (const plan of third.plans) {
    assert.deepEqual(plan.added, [])
    assert.deepEqual(plan.removed, [])
  }
  assert.deepEqual(env.editor.state.providers, snapshot)
  assert.equal(env.catalogCalls().length, 3)
})

test('when the installed catalog catches up, extras move back to the main route and the extra routes disappear', async (t) => {
  const env = await makeEnv(t, {
    providers: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [oldModel()] } },
    installed: DEFAULT_INSTALLED.slice(),
  })
  const first = await refreshModels(env.ctx)
  assert.equal(first.extras.length, 2)
  assert.ok(env.editor.state.providers['opencode-go-extra-openai-completions'])
  assert.ok(env.editor.state.providers['opencode-go-extra-openai-responses'])

  env.installed = [...DEFAULT_INSTALLED, 'chat-new', 'resp-new']
  const second = await refreshModels(env.ctx)
  const next = env.editor.state.providers
  assert.deepEqual(second.extras, [])
  assert.equal('opencode-go-extra-openai-completions' in next, false)
  assert.equal('opencode-go-extra-openai-responses' in next, false)
  assert.ok(idsOf(next['opencode-go'].models).includes('chat-new'))
  assert.ok(idsOf(next['opencode-go'].models).includes('resp-new'))
  assert.deepEqual(idsOf(next['opencode-go'].models), ['chat-known', 'chat-new', 'chat-known-2', 'toggle-only', 'resp-known', 'resp-new', 'anth-known', 'anth-known-2', 'gem-known'])
  assert.equal(second.total, 9)
  assert.deepEqual(second.added, [])
  assert.deepEqual(second.removed, [])
})

test('the main-route validation retry still moves a rejected model to an extra route', async (t) => {
  const env = await makeEnv(t, {
    providers: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY', models: [oldModel()] } },
    rejectMainModels: ['chat-known-2'],
  })
  const result = await refreshModels(env.ctx)
  const next = env.editor.state.providers
  assert.equal(env.editor.attempts, 2)
  assert.deepEqual(idsOf(next['opencode-go'].models), ['chat-known', 'toggle-only', 'resp-known', 'anth-known', 'anth-known-2', 'gem-known'])
  assert.deepEqual(idsOf(next['opencode-go-extra-openai-completions'].models), ['chat-new', 'chat-known-2'])
  assert.equal(result.total, 9)
  assert.deepEqual(result.extras.map((extra) => extra.id).sort(), ['opencode-go-extra-openai-completions', 'opencode-go-extra-openai-responses'])
  assert.equal(env.catalogCalls().length, 1)
})

test('missing credentials or an unavailable editor fails fast without calling the network', async (t) => {
  const env = await makeEnv(t)
  await env.writeCredentials([['SOME_OTHER_KEY', 'sk-other']])
  await assert.rejects(() => refreshModels(env.ctx), (error) => error.status === 503 && error.code === 'key-missing')
  assert.equal(env.calls.length, 0)

  await env.writeCredentials()
  env.editorUnavailable = true
  await assert.rejects(() => refreshModels(env.ctx), (error) => error.status === 503 && error.code === 'editor-unavailable')
  assert.equal(env.calls.length, 0)
})

test('a failed Config Editor validation is atomic and leaves every provider unchanged', async (t) => {
  const env = await makeEnv(t, {
    providers: baseProviders([2]),
    refs: refsOf([2]),
    failOn: () => { throw new Error('schema validation failed: simulated') },
  })
  const snapshot = structuredClone(env.editor.state.providers)
  await assert.rejects(() => refreshModels(env.ctx), /schema validation failed: simulated/)
  assert.deepEqual(env.editor.state.providers, snapshot)
  assert.equal(env.editor.attempts, 1)
})

test('client zh/en dictionaries have identical keys, every t() reference exists, and both files parse', async () => {
  const client = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  const zhBlock = /const zh = \{([\s\S]*?)\n    \}\n\n    const en = \{/.exec(client)?.[1]
  const enBlock = /const en = \{([\s\S]*?)\n    \}\n\n    const compactNumber/.exec(client)?.[1]
  assert.ok(zhBlock && enBlock)
  const keysOf = (block) => [...block.matchAll(/^      ([A-Za-z0-9_]+):/gm)].map((match) => match[1])
  const zhKeys = keysOf(zhBlock)
  const enKeys = keysOf(enBlock)
  assert.deepEqual([...zhKeys].sort(), [...enKeys].sort())
  assert.equal(new Set(zhKeys).size, zhKeys.length)
  const referenced = [...client.matchAll(/\bt\('([A-Za-z0-9_]+)'\)/g)].map((match) => match[1])
  for (const key of referenced) {
    assert.ok(zhKeys.includes(key), `missing zh key ${key}`)
    assert.ok(enKeys.includes(key), `missing en key ${key}`)
  }
  for (const key of ['modelsPlansNote', 'modelsPlanModels', 'modelsPlanCreated', 'modelsWarnings']) {
    assert.ok(referenced.includes(key), `new key ${key} is not used`)
  }
  const repo = fileURLToPath(new URL('..', import.meta.url))
  for (const file of ['index.js', 'client.js']) {
    execFileSync(process.execPath, ['--check', join(repo, file)], { stdio: 'pipe' })
  }
})
