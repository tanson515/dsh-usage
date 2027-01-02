/**
 * dsh-go-quota — Client half.
 *
 * Renders the Settings → Usage section: OpenCode Go plan quota, official
 * Console usage by model for the active account, local token totals with
 * cache hit rate, day buckets, and the active account fingerprint. Data comes
 * from the Host half's `GET /api/dsh-usage/state`; this module owns no network
 * logic beyond that read, polls every 60 seconds while mounted, and offers a
 * manual refresh (which forces a fresh Console usage pull).
 *
 * React comes from the browser module table; no Harness client package is
 * required. Styling uses only `--dsw-alias-*` theme tokens.
 */

window.__ModuleLoader__.load({
  id: 'dsh-go-quota',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Dictionary namespace owned by this plugin. */
    const NS = 'dsh-usage'

    /** Polling period while the panel is mounted, in milliseconds. */
    const REFRESH_INTERVAL_MS = 60_000

    /** Copy for both shipped locales. */
    const zh = {
      nav: '用量',
      title: '用量',
      subtitle: 'OpenCode Go 套餐额度、官方 Console 模型用量与本地 token 统计',
      refresh: '刷新',
      refreshing: '刷新中…',
      loading: '正在读取用量…',
      retry: '重试',
      errorTitle: '无法读取用量数据',
      quotaTitle: 'OpenCode Go 套餐额度',
      rolling: '滚动 5 小时',
      weekly: '每周',
      monthly: '每月',
      resetsAt: '重置于',
      noResetTime: '重置时间未知',
      rateLimited: '已限流',
      quotaForbidden: '该 key 不可用：没有 OpenCode Go 订阅或权限（HTTP 403）',
      quotaNoKey: '未在 .credentials.yaml 中找到 OPENCODE_GO_API_KEY',
      quotaCredentials: '无法读取 .credentials.yaml',
      quotaBadPayload: '官方接口返回了无法识别的数据结构',
      quotaFailed: '官方额度接口请求失败',
      quotaCacheNote: '官方额度最多缓存 30 秒',
      tokensTitle: '本地 token 统计',
      tokenUncached: '未命中输入',
      tokenOutput: '输出',
      tokenCacheRead: '缓存读',
      tokenCacheWrite: '缓存写',
      cacheHitRate: '缓存命中率',
      sessions: '会话数',
      byDayTitle: '按日用量',
      date: '日期',
      inputCol: '未命中输入',
      outputCol: '输出',
      cacheReadCol: '缓存读',
      hitRateCol: '命中率',
      noDays: '还没有已落盘的会话记录',
      accountTitle: '账号',
      fingerprint: 'Key 指纹',
      accountAbsent: '无可用 key',
      accountPresent: 'key 已读取',
      updatedAt: '更新于',
      noteActiveSession: '当前活跃会话可能尚未落盘，统计会略滞后。',
      noteDayBucket: '按会话创建日归档（Asia/Shanghai）。',
      unavailable: '不可用',
      unknown: '—',
      modelCol: '模型',
      refreshModels: '刷新模型清单',
      refreshingModels: '刷新中…',
      modelsUpdated: '模型清单已更新',
      modelsAdded: '新增',
      modelsRemoved: '移除',
      modelsFailed: '刷新模型清单失败',
      modelsExtraNote: '不在当前 DSH 内置目录中的新模型已放入独立路由：',
      modelsSkipped: '已跳过',
      modelsPlansNote: '已按同一份官方目录同步各套餐：',
      modelsPlanModels: '模型',
      modelsPlanCreated: '补齐路由',
      modelsWarnings: '提示',
      consoleTitle: '官方 Console 模型用量',
      consoleCostCol: '官方费用',
      consoleRequestsCol: '请求数',
      limitCol: '月额度',
      shareCol: '折算占比',
      consoleTotalLabel: '合计',
      freeLabel: '免费',
      retiredLabel: '已下架',
      consoleEmpty: '本计费周期没有可计费的 Go 模型请求',
      consoleUnavailable: '暂无此账号的官方用量数据',
      consolePeriodNote: '本计费周期自',
      consoleFallbackPeriod: '官方额度接口不可用，暂显示官方近 30 天（UTC 日）',
      consoleSourceNote: '数据来自 OpenCode Console 官方用量导出（UTC 日粒度），覆盖该账号下所有成员与 agent；首日边界按 UTC 日近似，可能带来少量偏差。',
      consoleShareNote: '折算占比 = 官方费用 ÷ 该模型月额度；合计为各模型折算占比之和，与顶部官方月额度口径基本一致（按 UTC 日取整可能差 1–2pp，官方额度以顶部为准）。',
      consoleRetiredNote: '已下架或无当前月额度的模型照列官方费用，但不参与折算占比合计。',
      consoleCatalogUnavailable: '官方模型目录暂不可用，无法显示月额度与折算占比。',
      consoleStaleNote: '本次官方用量刷新失败，显示上一次成功的数据',
      consoleForbidden: '该 API key 缺少 usage:read 权限。请在 OpenCode Console → API → 服务账号 → 对应账号 → 登录方式 → key 的 … → 编辑… → 自定义 中启用「用量：只读」（保留「模型：可调用」）并保存。',
      consoleUnauthorized: 'API key 无效或已过期（HTTP 401）',
      consoleRateLimited: '官方用量接口限流（HTTP 429），请稍后刷新',
      consoleFailed: '官方 Console 用量读取失败',
      tokensLocalNote: '本地统计只来自本机 DSH 会话（全部账号合计），不含其他 agent。',
      inPeriodScope: '本周期明细',
      outPeriodScope: '周期外/未计入明细',
      allScope: '全部历史',
      scopeNote: '“全部历史”是本机所有会话的累计值；“本周期明细”按主账号计费周期从本机日志归属，所以两者本来就不相等，差额即周期外/未计入部分。',
      accountsTitle: '账号',
      accountSwitchHint: '切换账号可分别查看各套餐额度与官方 Console 模型用量；本地 token 统计为全部账号合计。',
      tokensAllAccounts: '全部账号合计',
      noAccounts: '没有在 .credentials.yaml 里找到 OpenCode Go 的 key',
    }

    const en = {
      nav: 'Usage',
      title: 'Usage',
      subtitle: 'OpenCode Go plan quota, official Console usage by model, and local token statistics',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loading: 'Reading usage…',
      retry: 'Retry',
      errorTitle: 'Could not read usage data',
      quotaTitle: 'OpenCode Go plan quota',
      rolling: 'Rolling 5 hours',
      weekly: 'Weekly',
      monthly: 'Monthly',
      resetsAt: 'Resets',
      noResetTime: 'Reset time unknown',
      rateLimited: 'Rate limited',
      quotaForbidden: 'This key is unavailable: no OpenCode Go subscription or permission (HTTP 403)',
      quotaNoKey: 'OPENCODE_GO_API_KEY not found in .credentials.yaml',
      quotaCredentials: 'Cannot read .credentials.yaml',
      quotaBadPayload: 'The official endpoint returned an unrecognized payload',
      quotaFailed: 'The official quota endpoint request failed',
      quotaCacheNote: 'Official quota is cached for up to 30 seconds',
      tokensTitle: 'Local token statistics',
      tokenUncached: 'Uncached input',
      tokenOutput: 'Output',
      tokenCacheRead: 'Cache read',
      tokenCacheWrite: 'Cache write',
      cacheHitRate: 'Cache hit rate',
      sessions: 'Sessions',
      byDayTitle: 'Usage by day',
      date: 'Date',
      inputCol: 'Uncached input',
      outputCol: 'Output',
      cacheReadCol: 'Cache read',
      hitRateCol: 'Hit rate',
      noDays: 'No session records on disk yet',
      accountTitle: 'Accounts',
      fingerprint: 'Key fingerprint',
      accountAbsent: 'No usable key',
      accountPresent: 'Key loaded',
      updatedAt: 'Updated',
      noteActiveSession: 'The active session may not be on disk yet, so totals can lag slightly.',
      noteDayBucket: 'Grouped by session creation day (Asia/Shanghai).',
      unavailable: 'Unavailable',
      unknown: '—',
      modelCol: 'Model',
      refreshModels: 'Refresh model list',
      refreshingModels: 'Refreshing…',
      modelsUpdated: 'Model list updated',
      modelsAdded: 'Added',
      modelsRemoved: 'Removed',
      modelsFailed: 'Model list refresh failed',
      modelsExtraNote: 'New models outside the installed DSH catalog were added on separate routes:',
      modelsSkipped: 'Skipped',
      modelsPlansNote: 'Synced every plan from the same official catalog:',
      modelsPlanModels: 'models',
      modelsPlanCreated: 'created routes',
      modelsWarnings: 'Warnings',
      consoleTitle: 'Official Console usage by model',
      consoleCostCol: 'Official cost',
      consoleRequestsCol: 'Requests',
      limitCol: 'Monthly limit',
      shareCol: 'Share of limit',
      consoleTotalLabel: 'Total',
      freeLabel: 'Free',
      retiredLabel: 'retired',
      consoleEmpty: 'No billable Go model usage in this billing period',
      consoleUnavailable: 'No official usage data for this account yet',
      consolePeriodNote: 'Billing period starts',
      consoleFallbackPeriod: 'Official quota endpoint unavailable; showing the official last 30 days (UTC days)',
      consoleSourceNote: 'Official OpenCode Console usage export (UTC-day granularity), covering every member and agent in this account. The first day is approximated by UTC day, so a small boundary difference is possible.',
      consoleShareNote: 'Share of limit = official cost ÷ that model\'s monthly limit; the total is the sum of model shares and tracks the official monthly quota at the top (whole-day boundary may differ by 1–2pp; the official quota stays authoritative).',
      consoleRetiredNote: 'Models retired or without a current monthly limit keep their official cost but are excluded from the share total.',
      consoleCatalogUnavailable: 'The official model catalog is unavailable; monthly limits and shares cannot be shown.',
      consoleStaleNote: 'Refreshing official usage failed; showing the last successful data',
      consoleForbidden: 'This API key lacks usage:read. In OpenCode Console → API → Service accounts → this account → Sign-in methods → the key\'s … → Edit… → Custom, enable Usage: Read only (keep Models: Callable) and save.',
      consoleUnauthorized: 'The API key is invalid or expired (HTTP 401)',
      consoleRateLimited: 'Official usage endpoint is rate limited (HTTP 429); try again later',
      consoleFailed: 'Could not read official Console usage',
      tokensLocalNote: 'Local statistics count this machine\'s DSH sessions only (all accounts combined); other agents are not included.',
      inPeriodScope: 'In this period',
      outPeriodScope: 'Outside period / not itemized',
      allScope: 'All history',
      scopeNote: '"All history" sums every session on this machine; "in this period" is attributed from local logs using the primary account\'s billing period, so the two totals differ by the out-of-period remainder.',
      accountsTitle: 'Accounts',
      accountSwitchHint: 'Switch accounts to see each plan\'s own quota and official Console model usage; local token totals cover every account.',
      tokensAllAccounts: 'all accounts',
      noAccounts: 'No OpenCode Go key found in .credentials.yaml',
    }

    const compactNumber = new Intl.NumberFormat(undefined, {
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    const exactNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })

    /** Compact token count for cards and rows. */
    function formatTokens(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return value >= 10_000 ? compactNumber.format(value) : exactNumber.format(value)
    }

    /** Sum the four token counters of one block into a single comparable figure. */
    function sumTokens(block) {
      if (block === null || typeof block !== 'object') return 0
      return (block.uncachedInputTokens ?? 0) + (block.outputTokens ?? 0)
        + (block.cacheReadTokens ?? 0) + (block.cacheWriteTokens ?? 0)
    }

    /** Exact count for tooltips and accessibility. */
    function exactTokens(value) {
      return typeof value === 'number' && Number.isFinite(value) ? exactNumber.format(value) : '—'
    }

    /** Percentage with one decimal, or a dash. */
    function formatPercent(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return `${value.toFixed(1)}%`
    }

    /** Dollar amount with enough precision for tiny model costs. */
    function formatCost(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (value > 0 && value < 0.0001) return value.toFixed(6)
      if (value > 0 && value < 0.01) return value.toFixed(4)
      return value.toFixed(2)
    }

    /** Allowance share with enough precision for very small model costs. */
    function formatShare(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (value === 0) return '0%'
      if (value < 0.01) return `${value.toFixed(4)}%`
      if (value < 1) return `${value.toFixed(3)}%`
      return `${value.toFixed(2)}%`
    }

    /** Localized reset time; the caller supplies the active language tag. */
    function formatReset(resetsAt, language) {
      if (typeof resetsAt !== 'string' || resetsAt.length === 0) return null
      const date = new Date(resetsAt)
      if (Number.isNaN(date.getTime())) return null
      try {
        return new Intl.DateTimeFormat(language, {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }).format(date)
      } catch {
        return date.toISOString()
      }
    }

    /** Local time of the payload build. */
    function formatTime(epochMs, language) {
      if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) return '—'
      try {
        return new Intl.DateTimeFormat(language, {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(new Date(epochMs))
      } catch {
        return new Date(epochMs).toISOString()
      }
    }

    /** Bar color by consumption, with rate limiting always red. */
    function barColor(percent, status) {
      if (status === 'rate-limited') return 'var(--dsw-alias-state-error-primary)'
      if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'var(--dsw-alias-border-l3)'
      if (percent >= 80) return 'var(--dsw-alias-state-error-primary)'
      if (percent >= 50) return 'var(--dsw-alias-state-warn-label)'
      return 'var(--dsw-alias-state-success-primary)'
    }

    /** Clamp a quota percent into [0, 100] for the bar width. */
    function barWidth(percent) {
      if (typeof percent !== 'number' || !Number.isFinite(percent)) return 0
      return Math.min(100, Math.max(0, percent))
    }

    /** Message for an unavailable quota block. */
    function quotaMessage(t, quota) {
      switch (quota?.error) {
        case 'forbidden':
          return t('quotaForbidden')
        case 'key-missing':
          return t('quotaNoKey')
        case 'credentials-unreadable':
          return t('quotaCredentials')
        case 'bad-payload':
          return t('quotaBadPayload')
        case 'request-failed':
          return quota.message === null || quota.message === undefined
            ? t('quotaFailed')
            : `${t('quotaFailed')}: ${quota.message}`
        default:
          return quota?.message ?? t('unavailable')
      }
    }

    /** Component-local styles; removed with the component. */
    function Styles() {
      return h('style', null, `
.dsh-usage-root { display: flex; flex-direction: column; gap: 14px; padding: 4px 0 12px; }
.dsh-usage-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dsh-usage-title { font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-usage-subtitle { margin-top: 3px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dsh-usage-btn { flex: none; cursor: pointer; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); font-size: 12px; padding: 6px 12px; }
.dsh-usage-btn:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dsh-usage-btn:disabled { cursor: default; opacity: 0.6; }
.dsh-usage-actions { display: flex; flex: none; gap: 8px; }
.dsh-usage-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.dsh-usage-tab { cursor: pointer; border-radius: 7px; border: 1px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 12px; padding: 5px 12px; font-family: inherit; }
.dsh-usage-tab:hover { color: var(--dsw-alias-label-primary); }
.dsh-usage-tab.dsh-usage-tabActive { border-color: var(--dsw-alias-button-primary-fill); background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.dsh-usage-tab.dsh-usage-tabActive:hover { color: var(--dsw-alias-label-primary-foreground); }
.dsh-usage-tab:disabled { cursor: default; opacity: 0.6; }
.dsh-usage-card { border: 1px solid var(--dsw-alias-settings-card-stroke); background: var(--dsw-alias-settings-card-fill); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.dsh-usage-cardTitle { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.dsh-usage-cardMeta { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); }
.dsh-usage-row { display: flex; flex-direction: column; gap: 6px; }
.dsh-usage-rowHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dsh-usage-rowLabel { font-size: 12.5px; color: var(--dsw-alias-label-primary); }
.dsh-usage-rowValue { font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.dsh-usage-rowFlag { margin-left: 6px; font-size: 11.5px; font-weight: 600; color: var(--dsw-alias-state-error-primary); }
.dsh-usage-reset { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); }
.dsh-usage-track { height: 6px; border-radius: 3px; background: var(--dsw-alias-bg-module-platform); overflow: hidden; }
.dsh-usage-fill { height: 100%; border-radius: 3px; }
.dsh-usage-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.dsh-usage-tile { display: flex; flex-direction: column; gap: 4px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 9px 10px; background: var(--dsw-alias-bg-layer-1); }
.dsh-usage-tileLabel { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); }
.dsh-usage-tileValue { font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.dsh-usage-rateHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dsh-usage-rateLabel { font-size: 12.5px; color: var(--dsw-alias-label-secondary); }
.dsh-usage-table { display: flex; flex-direction: column; font-size: 12px; }
.dsh-usage-tr { display: grid; grid-template-columns: 1.1fr 1fr 1fr 1fr 0.8fr; gap: 8px; padding: 6px 8px; border-radius: 6px; }
.dsh-usage-tr.dsh-usage-tr-console { grid-template-columns: 1.55fr 0.62fr 0.78fr 0.7fr 0.52fr 1fr; }
.dsh-usage-trackWrap { display: flex; align-items: center; }
.dsh-usage-tr.dsh-usage-th { color: var(--dsw-alias-label-tertiary); font-size: 11.5px; }
.dsh-usage-tr.dsh-usage-td { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; align-items: center; }
.dsh-usage-tr.dsh-usage-td:nth-child(odd) { background: var(--dsw-alias-bg-layer-1); }
.dsh-usage-tr.dsh-usage-td.dsh-usage-totalRow { background: transparent; color: var(--dsw-alias-label-primary); font-weight: 600; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: 0; }
.dsh-usage-error { border-radius: 8px; padding: 9px 12px; font-size: 12px; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-state-error-primary); color: var(--dsw-alias-label-primary); }
.dsh-usage-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--dsw-alias-label-primary); }
.dsh-usage-account { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.dsh-usage-badge { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); }
.dsh-usage-note { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.dsh-usage-loading { font-size: 12.5px; color: var(--dsw-alias-label-tertiary); padding: 12px 0; }
`)
    }

    /** One quota window row: label, percent, bar, localized reset time. */
    function QuotaRow(props) {
      const { t, label, window, language } = props
      const percent = typeof window?.percent === 'number' ? window.percent : null
      const status = window?.status ?? 'unknown'
      const limited = status === 'rate-limited'
      const resetAt = formatReset(window?.resetsAt, language)
      return h('div', { className: 'dsh-usage-row' },
        h('div', { className: 'dsh-usage-rowHead' },
          h('span', { className: 'dsh-usage-rowLabel' },
            label,
            limited ? h('span', { className: 'dsh-usage-rowFlag' }, t('rateLimited')) : null,
          ),
          h('span', { className: 'dsh-usage-rowValue' }, formatPercent(percent)),
        ),
        h('div', { className: 'dsh-usage-track' },
          h('div', { className: 'dsh-usage-fill', style: { width: `${barWidth(percent)}%`, background: barColor(percent, status) } }),
        ),
        h('div', { className: 'dsh-usage-reset' }, resetAt === null ? t('noResetTime') : `${t('resetsAt')}: ${resetAt}`),
      )
    }

    /** One token tile. */
    function TokenTile(props) {
      return h('div', { className: 'dsh-usage-tile' },
        h('span', { className: 'dsh-usage-tileLabel' }, props.label),
        h('span', { className: 'dsh-usage-tileValue', title: exactTokens(props.value) }, formatTokens(props.value)),
      )
    }

    /** One day row of the small table. */
    function DayRow(props) {
      const { row } = props
      const hitBase = row.cacheReadTokens + row.uncachedInputTokens
      const hitRate = hitBase === 0 ? null : (row.cacheReadTokens / hitBase) * 100
      return h('div', { className: 'dsh-usage-tr dsh-usage-td' },
        h('span', null, row.date),
        h('span', { title: exactTokens(row.uncachedInputTokens) }, formatTokens(row.uncachedInputTokens)),
        h('span', { title: exactTokens(row.outputTokens) }, formatTokens(row.outputTokens)),
        h('span', { title: exactTokens(row.cacheReadTokens) }, formatTokens(row.cacheReadTokens)),
        h('span', null, formatPercent(hitRate)),
      )
    }

    /** One Go model row backed by official Console usage data. */
    function ConsoleModelRow(props) {
      const { model, t } = props
      const percent = typeof model.usedPercent === 'number' ? model.usedPercent : null
      const retired = model.retired === true
      const free = model.free === true
      const limitLabel = retired || model.monthlyLimit === null
        ? '—'
        : (free ? t('freeLabel') : `$${formatCost(model.monthlyLimit)}`)
      return h('div', { className: 'dsh-usage-tr dsh-usage-tr-console dsh-usage-td' },
        h('span', {
          title: `${model.id} · ${exactNumber.format(typeof model.requests === 'number' ? model.requests : 0)} ${t('consoleRequestsCol')}`
            + ` · ${exactTokens(model.inputTokens)}/${exactTokens(model.outputTokens)}/${exactTokens(model.cacheReadTokens)}`,
        }, retired ? `${model.name ?? model.id} · ${t('retiredLabel')}` : (model.name ?? model.id)),
        h('span', null, limitLabel),
        h('span', null, `$${formatCost(model.costUsd)}`),
        h('span', null, percent === null ? '—' : formatShare(percent)),
        h('span', null, exactNumber.format(typeof model.requests === 'number' ? model.requests : 0)),
        h('span', { className: 'dsh-usage-trackWrap' },
          h('div', { className: 'dsh-usage-track', style: { flex: '1 1 auto' } },
            h('div', {
              className: 'dsh-usage-fill',
              style: {
                width: `${Math.min(100, Math.max(0, percent ?? 0))}%`,
                background: (percent ?? 0) >= 80
                  ? 'var(--dsw-alias-state-error-primary)'
                  : 'var(--dsw-alias-state-success-primary)',
              },
            }),
          ),
        ),
      )
    }

    /** The Settings → Usage panel. */
    /** Display name of one account: the primary plan, or its numbered sibling. */
    function accountLabel(account) {
      const numbered = /^go-(\d+)$/.exec(account?.id ?? '')
      return numbered === null ? 'OpenCode Go' : `OpenCode Go (${numbered[1]})`
    }

    function UsagePanel(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const language = typeof props.language === 'function' ? props.language() : undefined
      const [payload, setPayload] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [refreshing, setRefreshing] = React.useState(false)
      const [modelsRefreshing, setModelsRefreshing] = React.useState(false)
      const [modelsResult, setModelsResult] = React.useState(null)
      const [accountId, setAccountId] = React.useState(null)

      const load = React.useCallback(async (manual) => {
        if (manual) setRefreshing(true)
        try {
          const response = await fetch(manual ? '/api/dsh-usage/state?refresh=1' : '/api/dsh-usage/state', {
            headers: { accept: 'application/json' },
            cache: 'no-store',
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const next = await response.json()
          setPayload(next)
          setError(null)
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setLoading(false)
          setRefreshing(false)
        }
      }, [])

      React.useEffect(() => {
        let disposed = false
        void load(false)
        const timer = window.setInterval(() => {
          if (!disposed) void load(false)
        }, REFRESH_INTERVAL_MS)
        return () => {
          disposed = true
          window.clearInterval(timer)
        }
      }, [load])

      const refreshModelList = React.useCallback(async () => {
        setModelsRefreshing(true)
        setModelsResult(null)
        try {
          const response = await fetch('/api/dsh-usage/refresh-models', {
            method: 'POST',
            headers: { accept: 'application/json' },
            cache: 'no-store',
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok !== true) {
            setModelsResult({ ok: false, message: body.message ?? `HTTP ${response.status}` })
          } else {
            setModelsResult({
              ok: true,
              added: Array.isArray(body.added) ? body.added : [],
              removed: Array.isArray(body.removed) ? body.removed : [],
              total: typeof body.total === 'number' ? body.total : 0,
              extras: Array.isArray(body.extras) ? body.extras : [],
              skipped: Array.isArray(body.skipped) ? body.skipped : [],
              plans: Array.isArray(body.plans) ? body.plans : [],
              warnings: Array.isArray(body.warnings) ? body.warnings : [],
            })
            // Give the Config Editor's reload a moment, then re-read the state.
            window.setTimeout(() => void load(true), 1500)
          }
        } catch (cause) {
          setModelsResult({ ok: false, message: cause instanceof Error ? cause.message : String(cause) })
        } finally {
          setModelsRefreshing(false)
        }
      }, [load])

      const accounts = Array.isArray(payload?.accounts) ? payload.accounts : []
      const activeAccount = accounts.find((item) => item.id === accountId)
        ?? (accounts.length > 0 ? accounts[0] : null)
      // The top-level quota is the primary account's; selecting another account
      // swaps in that account's own window set.
      const quota = activeAccount === null ? (payload?.quota ?? null) : activeAccount.quota
      const tokens = payload?.tokens ?? null

      const children = [h(Styles, { key: 'styles' })]

      children.push(
        h('div', { className: 'dsh-usage-head', key: 'head' },
          h('div', null,
            h('div', { className: 'dsh-usage-title' }, t('title')),
            h('div', { className: 'dsh-usage-subtitle' }, t('subtitle')),
          ),
          h('div', { className: 'dsh-usage-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-usage-btn',
              onClick: () => void load(true),
              disabled: loading || refreshing,
            }, refreshing ? t('refreshing') : t('refresh')),
            h('button', {
              type: 'button',
              className: 'dsh-usage-btn',
              onClick: () => void refreshModelList(),
              disabled: modelsRefreshing,
              title: t('refreshModels'),
            }, modelsRefreshing ? t('refreshingModels') : t('refreshModels')),
          ),
        ),
      )

      if (accounts.length > 0) {
        children.push(
          h('div', { className: 'dsh-usage-tabs', key: 'accounts' },
            ...accounts.map((item) => h('button', {
              type: 'button',
              key: item.id,
              title: item.ref,
              className: `dsh-usage-tab${activeAccount !== null && activeAccount.id === item.id ? ' dsh-usage-tabActive' : ''}`,
              onClick: () => setAccountId(item.id),
            }, accountLabel(item))),
          ),
          h('div', { className: 'dsh-usage-cardMeta', key: 'accounts-hint' }, t('accountSwitchHint')),
        )
      }

      if (modelsResult !== null) {
        if (modelsResult.ok) {
          children.push(
            h('div', { className: 'dsh-usage-note', key: 'models-result' },
              `${t('modelsUpdated')}: ${t('modelsAdded')} +${modelsResult.added.length}, ${t('modelsRemoved')} -${modelsResult.removed.length}, ${modelsResult.total}`),
          )
          const plans = Array.isArray(modelsResult.plans) ? modelsResult.plans : []
          if (plans.length > 0) {
            const summary = plans.map((plan) => {
              const label = typeof plan.label === 'string' && plan.label.length > 0 ? plan.label : plan.id
              const added = Array.isArray(plan.added) ? plan.added.length : 0
              const removed = Array.isArray(plan.removed) ? plan.removed.length : 0
              const total = typeof plan.total === 'number' ? plan.total : 0
              const created = Array.isArray(plan.created) && plan.created.length > 0
                ? `, ${t('modelsPlanCreated')} ${plan.created.join(', ')}`
                : ''
              return `${label} (${t('modelsPlanModels')} ${total}, ${t('modelsAdded')} +${added}, ${t('modelsRemoved')} -${removed}${created})`
            }).join('; ')
            children.push(
              h('div', { className: 'dsh-usage-note', key: 'models-plans' },
                `${t('modelsPlansNote')} ${summary}`),
            )
          }
          const extras = Array.isArray(modelsResult.extras) ? modelsResult.extras : []
          if (extras.length > 0) {
            children.push(
              h('div', { className: 'dsh-usage-note', key: 'models-extra' },
                `${t('modelsExtraNote')} ${extras.map((route) => `${route.displayName ?? route.id} → ${route.models.join(', ')}`).join('; ')}`),
            )
          }
          const skipped = Array.isArray(modelsResult.skipped) ? modelsResult.skipped : []
          if (skipped.length > 0) {
            children.push(
              h('div', { className: 'dsh-usage-note', key: 'models-skipped' },
                `${t('modelsSkipped')}: ${skipped.map((item) => `${typeof item.plan === 'string' ? `${item.plan}: ` : ''}${item.id} (${item.reason})`).join(', ')}`),
            )
          }
          const warnings = Array.isArray(modelsResult.warnings) ? modelsResult.warnings : []
          if (warnings.length > 0) {
            children.push(
              h('div', { className: 'dsh-usage-note', key: 'models-warnings' },
                `${t('modelsWarnings')}: ${warnings.map((item) => `${typeof item.plan === 'string' ? `${item.plan}: ` : ''}${item.route ?? ''} (${item.reason})`).join(', ')}`),
            )
          }
        } else {
          children.push(
            h('div', { className: 'dsh-usage-error', key: 'models-result' },
              `${t('modelsFailed')}: ${modelsResult.message}`),
          )
        }
      }

      if (error !== null) {
        children.push(
          h('div', { className: 'dsh-usage-error', key: 'error' },
            `${t('errorTitle')}: ${error}`,
            ' ',
            h('button', { type: 'button', className: 'dsh-usage-btn', onClick: () => void load(true) }, t('retry')),
          ),
        )
      }

      if (payload === null) {
        children.push(h('div', { className: 'dsh-usage-loading', key: 'loading' }, loading ? t('loading') : t('unknown')))
        return h('div', { className: 'dsh-usage-root' }, children)
      }

      // Quota card.
      const quotaBody = []
      if (quota !== null && quota.ok === true) {
        quotaBody.push(h(QuotaRow, { key: 'rolling', t, language, label: t('rolling'), window: quota.rolling }))
        quotaBody.push(h(QuotaRow, { key: 'weekly', t, language, label: t('weekly'), window: quota.weekly }))
        quotaBody.push(h(QuotaRow, { key: 'monthly', t, language, label: t('monthly'), window: quota.monthly }))
        quotaBody.push(h('div', { className: 'dsh-usage-cardMeta', key: 'meta' }, t('quotaCacheNote')))
      } else {
        quotaBody.push(h('div', { className: 'dsh-usage-error', key: 'unavailable' }, quotaMessage(t, quota)))
      }
      children.push(
        h('section', { className: 'dsh-usage-card', key: 'quota' },
          h('div', { className: 'dsh-usage-cardTitle' }, t('quotaTitle')),
          ...quotaBody,
        ),
      )

      // Official Console usage by model for the active account. The export is
      // workspace-wide (every agent) and the Host filters it to this account's
      // own billing period by UTC day; local log estimates are not shown.
      const consoleRoot = payload?.consoleUsage ?? null
      const consoleBlock = activeAccount === null
        ? null
        : (consoleRoot?.byAccount?.[activeAccount.id] ?? null)
      const consoleBody = []
      const consoleErrorText = (block) => {
        if (block === null || typeof block !== 'object') return t('consoleUnavailable')
        if (block.error === 'forbidden') {
          return `${t('consoleForbidden')}${typeof block.message === 'string' ? ` (${block.message})` : ''}`
        }
        if (block.error === 'unauthorized') return t('consoleUnauthorized')
        if (block.error === 'rate-limited') return t('consoleRateLimited')
        if (typeof block.message === 'string' && block.message.length > 0) {
          return `${t('consoleFailed')}: ${block.message}`
        }
        return t('consoleFailed')
      }
      if (consoleBlock === null) {
        consoleBody.push(h('div', { className: 'dsh-usage-cardMeta', key: 'unavailable' }, t('consoleUnavailable')))
      } else if (consoleBlock.ok === true) {
        const consoleModels = Array.isArray(consoleBlock.models) ? consoleBlock.models : []
        const consoleTotals = consoleBlock.totals ?? {}
        if (consoleBlock.stale === true) {
          consoleBody.push(h('div', { className: 'dsh-usage-error', key: 'stale' },
            `${t('consoleStaleNote')}${typeof consoleBlock.message === 'string' ? ` (${consoleBlock.message})` : ''}`))
        }
        if (consoleModels.length === 0) {
          consoleBody.push(h('div', { className: 'dsh-usage-cardMeta', key: 'empty' }, t('consoleEmpty')))
        } else {
          consoleBody.push(
            h('div', { className: 'dsh-usage-table', key: 'table' },
              h('div', { className: 'dsh-usage-tr dsh-usage-tr-console dsh-usage-th' },
                h('span', null, t('modelCol')),
                h('span', null, t('limitCol')),
                h('span', null, t('consoleCostCol')),
                h('span', null, t('shareCol')),
                h('span', null, t('consoleRequestsCol')),
                h('span', null, ''),
              ),
              ...consoleModels.map((model) => h(ConsoleModelRow, { key: model.id, model, t })),
              h('div', { className: 'dsh-usage-tr dsh-usage-tr-console dsh-usage-td dsh-usage-totalRow' },
                h('span', null, t('consoleTotalLabel')),
                h('span', null, '—'),
                h('span', null, `$${formatCost(typeof consoleTotals.costUsd === 'number' ? consoleTotals.costUsd : 0)}`),
                h('span', null, formatShare(typeof consoleTotals.normalizedPercent === 'number' ? consoleTotals.normalizedPercent : null)),
                h('span', null, exactNumber.format(typeof consoleTotals.requests === 'number' ? consoleTotals.requests : 0)),
                h('span', null, ''),
              ),
            ),
          )
        }
        if (consoleModels.some((model) => model.retired === true)) {
          consoleBody.push(h('div', { className: 'dsh-usage-cardMeta', key: 'retiredNote' }, t('consoleRetiredNote')))
        }
        if (consoleBlock.catalogOk === false) {
          consoleBody.push(h('div', { className: 'dsh-usage-cardMeta', key: 'catalogNote' }, t('consoleCatalogUnavailable')))
        }
        consoleBody.push(
          h('div', { className: 'dsh-usage-cardMeta', key: 'period' },
            consoleBlock.mode === 'period' && typeof consoleBlock.periodStartDay === 'string'
              ? `${t('consolePeriodNote')} ${consoleBlock.periodStartDay} (UTC) · ${t('consoleSourceNote')}`
              : `${t('consoleFallbackPeriod')} · ${t('consoleSourceNote')}`),
          h('div', { className: 'dsh-usage-cardMeta', key: 'shareNote' }, t('consoleShareNote')),
        )
      } else {
        consoleBody.push(h('div', { className: 'dsh-usage-error', key: 'unavailable' }, consoleErrorText(consoleBlock)))
      }
      children.push(
        h('section', { className: 'dsh-usage-card', key: 'console' },
          h('div', { className: 'dsh-usage-cardTitle' }, t('consoleTitle')),
          ...consoleBody,
        ),
      )

      // Token card.
      const tokenBody = []
      if (tokens !== null && tokens.ok === true) {
        tokenBody.push(
          h('div', { className: 'dsh-usage-grid', key: 'grid' },
            h(TokenTile, { key: 'uncached', label: t('tokenUncached'), value: tokens.totals?.uncachedInputTokens }),
            h(TokenTile, { key: 'output', label: t('tokenOutput'), value: tokens.totals?.outputTokens }),
            h(TokenTile, { key: 'read', label: t('tokenCacheRead'), value: tokens.totals?.cacheReadTokens }),
            h(TokenTile, { key: 'write', label: t('tokenCacheWrite'), value: tokens.totals?.cacheWriteTokens }),
          ),
          h('div', { key: 'rate' },
            h('div', { className: 'dsh-usage-rateHead' },
              h('span', { className: 'dsh-usage-rateLabel' }, t('cacheHitRate')),
              h('span', { className: 'dsh-usage-rowValue' }, formatPercent(
                typeof tokens.cacheHitRate === 'number' ? tokens.cacheHitRate * 100 : null,
              )),
            ),
            h('div', { className: 'dsh-usage-track' },
              h('div', {
                className: 'dsh-usage-fill',
                style: {
                  width: `${barWidth(typeof tokens.cacheHitRate === 'number' ? tokens.cacheHitRate * 100 : 0)}%`,
                  background: 'var(--dsw-alias-state-success-primary)',
                },
              }),
            ),
          ),
          h('div', { className: 'dsh-usage-cardMeta', key: 'meta' },
            `${t('sessions')}: ${typeof tokens.sessions === 'number' ? tokens.sessions : 0}`),
          h('div', { className: 'dsh-usage-cardMeta', key: 'localNote' }, t('tokensLocalNote')),
          ...(tokens.detail !== undefined && tokens.beyondPeriod !== undefined
            ? [
                h('div', { className: 'dsh-usage-cardMeta', key: 'scope' },
                  `${t('inPeriodScope')}: ${formatTokens(sumTokens(tokens.detail))}`
                  + ` · ${t('outPeriodScope')}: ${formatTokens(sumTokens(tokens.beyondPeriod))}`
                  + ` · ${t('allScope')}: ${formatTokens(sumTokens(tokens.totals))}`),
                h('div', { className: 'dsh-usage-cardMeta', key: 'scopeNote' }, t('scopeNote')),
              ]
            : []),
        )
      } else {
        tokenBody.push(h('div', { className: 'dsh-usage-error', key: 'unavailable' }, tokens?.message ?? t('unavailable')))
      }
      children.push(
        h('section', { className: 'dsh-usage-card', key: 'tokens' },
          h('div', { className: 'dsh-usage-cardTitle' }, `${t('tokensTitle')} · ${t('tokensAllAccounts')}`),
          ...tokenBody,
        ),
      )

      // By-day table card.
      const days = Array.isArray(tokens?.byDay) ? tokens.byDay.slice(-10) : []
      const dayBody = days.length === 0
        ? [h('div', { className: 'dsh-usage-cardMeta', key: 'empty' }, t('noDays'))]
        : [
            h('div', { className: 'dsh-usage-table', key: 'table' },
              h('div', { className: 'dsh-usage-tr dsh-usage-th' },
                h('span', null, t('date')),
                h('span', null, t('inputCol')),
                h('span', null, t('outputCol')),
                h('span', null, t('cacheReadCol')),
                h('span', null, t('hitRateCol')),
              ),
              ...days.map((row) => h(DayRow, { key: row.date, row })),
            ),
            h('div', { className: 'dsh-usage-cardMeta', key: 'note' }, t('noteDayBucket')),
          ]
      children.push(
        h('section', { className: 'dsh-usage-card', key: 'days' },
          h('div', { className: 'dsh-usage-cardTitle' }, t('byDayTitle')),
          ...dayBody,
        ),
      )

      // Account card: every discovered key, with the selected one marked.
      const accountRows = accounts.length === 0
        ? [h('div', { className: 'dsh-usage-account', key: 'none' },
            h('span', { className: 'dsh-usage-mono' }, t('noAccounts')),
          )]
        : accounts.map((item) => h('div', { className: 'dsh-usage-account', key: item.id },
            h('span', { className: 'dsh-usage-mono' },
              `${accountLabel(item)} · ${typeof item.fingerprint === 'string' ? item.fingerprint : t('accountAbsent')}`),
            h('span', { className: 'dsh-usage-badge' },
              (Array.isArray(item.providers) ? item.providers.join(' / ') : String(item.provider ?? ''))
                + (activeAccount !== null && activeAccount.id === item.id ? ` · ${t('accountPresent')}` : '')),
          ))
      children.push(
        h('section', { className: 'dsh-usage-card', key: 'account' },
          h('div', { className: 'dsh-usage-cardTitle' }, t('accountTitle')),
          ...accountRows,
          h('div', { className: 'dsh-usage-badge' },
            `${t('updatedAt')}: ${formatTime(payload.generatedAt, language)}`),
        ),
      )

      children.push(
        h('div', { className: 'dsh-usage-note', key: 'note' }, t('noteActiveSession')),
      )

      return h('div', { className: 'dsh-usage-root' }, children)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'dsh-usage: copy dictionaries',
        )
        const t = ctx.locale.bind(NS)
        // The active locale id drives date/number formatting in the panel.
        const language = () => {
          try {
            const snapshot = ctx.locale.getSnapshot()
            if (snapshot !== null && typeof snapshot === 'object' && typeof snapshot.active === 'string') {
              return snapshot.active
            }
          } catch {
            // fall through to the navigator language
          }
          return typeof navigator === 'object' && typeof navigator.language === 'string' ? navigator.language : 'en'
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({
            name: 'settings.section',
            id: 'dsh-usage',
            order: 90,
            label: () => t('nav'),
            inject: () => ({ t, language }),
          }, UsagePanel),
        )
      },
    }
  },
})
