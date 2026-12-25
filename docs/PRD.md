# dsh-go-quota 1.2.2 需求确认单与设计

- 版本：1.2.2（目标版本）
- 日期：2026-12-26（Asia/Shanghai）
- 状态：**已确认，可开工**（老板 2026-12-26 原话「ok开工」，按上一轮推荐方案执行）
- 仓库：`D:\dsh-plugins\dsh-go-quota`（main）

## 1. 背景与目标

「全部模型额度消耗」和「模型用量与费用」原先从本机 DSH 会话日志估算。实测同一 key / 账号还被其它 agent 使用，且官方按各模型月额度折算的权重与本地估算不一致，所以本机估算既漏账又对不上官方月度额度。

目标：**模型维度的用量、费用与额度占比全部改看 OpenCode Console 官方数据，不再用本地日志估算**；额度总览仍看官方 Go 套餐接口。

### 实测依据（2026-12-26 03:30 左右）

- 两把 key 调 `GET https://opencode.ai/console/api/v2/me`：`scopes` 已含 `usage:read`；`GET https://opencode.ai/console/api/v2/usage/export?range=30d|90d` 均返回 200、`text/csv`。
- `OPENCODE_GO_API_KEY`（服务账号 D70）：月额度 82.46%（官方内部 meter 4947749169 / 6000000000；`/inference/go/v1/usage` 显示 82%），周期 `2026-12-19T04:47:05Z` 起；按 UTC 日近似折算 84.27%，差约 1.8pp（首日 04:47Z 前的上一周期用量混在 12-19）。
- `OPENCODE_GO_API_KEY_2`（服务账号 d70）：月额度 36.78%（meter 2206616535 / 6000000000；`/usage` 显示 36%），周期 `2026-12-24T05:14:56Z` 起；按 UTC 日近似折算 36.75%，差约 0.02pp。
- 官方 CSV 覆盖整个 workspace 的所有成员与服务账号：go 账号 30 天除 deepseek-v4.1-flash（$129.21 / 28,371 请求）外，还有 minimax-m4（$3.49 / 68 请求）和已下架仍计费的 `muse-spark-1.3-contributor` 等；go-2 账号有 deepseek-v4.1-flash（$94.53 / 26,018 请求）、minimax-m4（$3.29）、glm-5.4（$0.03）等。
- 2 个账号计费周期不同（go 每月 19 日 04:47Z，go-2 每月 24 日 05:14Z）；旧实现用主账号周期过滤所有账号的本地模型用量，多账号时口径有误。
- 官方 CSV 只支持 `range=7d|30d|90d`，按 UTC 日聚合（文件头：`day,user_type,user_id,user_name,provider,model,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_5m_tokens,cache_write_1h_tokens,cost_micro_cents,cost_usd`），不提供精确到计费周期起止时刻的模型明细。
- `/console/api/go/status` 用 API key 可读（非公开 index 接口），`/console/api/activity/go` 用 API key 返回 403（只服务网页 cookie）。本期不依赖这两个内部接口。

## 2. 已确认的范围（与老板确认后）

1. **「全部模型额度消耗」改为「官方 Console 模型用量」**
   - 每账号用现有 `OPENCODE_GO_API_KEY` / `OPENCODE_GO_API_KEY_2` 调 `GET https://opencode.ai/console/api/v2/usage/export?range=90d`（无需新凭据；`usage:read` 必须已开）。
   - 只统计 `provider === "opencode-go"` 的行；按 `model` 聚合（跨 `user_type` / `user_id` 合并，即 workspace 全部成员/服务账号）；按该账号自己的 `quota.monthly.resetsAt` 倒推一个月的 **UTC 日期** 过滤 `day >= periodStartDay`（周期首日 00:00–重置时刻的上一周期用量会混入，按日近似）。
   - 表格列：模型 / 月额度 / **官方费用** / **折算占比**（官方费用 ÷ 该模型月额度）/ 请求数 / 进度条；按官方费用降序；只列本周期有请求的 Go 模型；底部合计行（官方费用合计 + 折算占比合计）。
   - 折算占比合计与顶部官方 monthly% 并列参考，但必须脚注说明按 UTC 日近似（实测误差 0–2pp）；官方额度百分比本身仍以 `/inference/go/v1/usage` 为准。
   - 已下架/无当前月额度的模型保留在表中：显示官方费用与「已下架」，不参与折算合计；免费模型显示「免费」、$0 费用与 0% 折算。
   - 非 Go provider（如 `opencode` 的免费模型）不进额度表。
   - 官方 Console 数据按账号单独缓存 5 分钟；失败时若同周期有上次成功数据则保留并显示「stale 警告」，否则显示可读错误；403/缺 scope 时提示去 Console 开「用量：只读」。
   - 手动点「刷新」带 `?refresh=1` 强制重拉 Console 用量（绕过 5 分钟缓存）。
2. **移除本地日志估算展示**
   - 删除旧的「模型用量与费用」本地估算卡与旧「全部模型额度消耗」卡。
   - 本地 token 卡保留（本机 DSH 会话的未命中输入/输出/缓存读/缓存写/命中率/按日/会话数），并明确标注「仅本机 DSH，不含其他 agent」。
   - 旧 payload 的 `models` 字段保留以兼容 API/旧调用方，但 UI 不再展示；修掉 `usedCostByModel = new Map(map)` 同模型多路由后写覆盖前写的汇总 bug（改累加）。
3. **不动**
   - 顶部「OpenCode Go 套餐额度」三窗口仍来自官方 `/inference/go/v1/usage`，缓存 30 秒不变。
   - 「刷新模型清单」与 `refresh-models` 接口不变。
   - 不改凭据结构、不读写浏览器 cookie、不上传任何本机数据。
4. **文档与发布**
   - 更新 README、CHANGELOG（改动总账 + 1.2.2 条目，写清根因/口径/验证数据）、`locale/*.json` 与 `package.json`（version 1.2.2、description）。
   - 发布 `dsh-go-quota@1.2.2` 到 npm（老板按老流程完成 2FA），本机再用 `plugin_manager` 升级；需要重启时先请示老板。

## 3. 接口与数据结构（实现约定）

- 新 payload 字段 `consoleUsage.byAccount[accountId]`：
  ```
  {
    ok, error, message, stale,
    mode: 'period' | 'recent30d',
    range: '90d' | '30d',
    periodStartDay: 'YYYY-MM-DD' | null,
    periodStart: epochMs | null,
    resetsAt: string | null,
    fetchedAt: epochMs | null,
    catalogOk: boolean,
    models: [{ id, provider, name, monthlyLimit, free, retired,
               requests, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
               costMicroCents, costUsd, usedPercent }],
    totals: { requests, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
              costMicroCents, costUsd, normalizedPercent, pricedModels, unpricedModels }
  }
  ```
- 错误码：`key-missing` / `credentials-unreadable` / `unauthorized`(401) / `forbidden`(403) / `rate-limited`(429) / `bad-payload` / `request-failed`。
- 周期未知（官方额度接口不可用）：使用 `range=30d` 展示近 30 天（`mode:'recent30d'`），并在界面标注；不假装是本周期。
- 金额累加以官方 `cost_micro_cents`（整数）为准，仅显示时转 USD（÷1e8）。

## 4. 不做什么

- 不把官方 CSV 写入磁盘、不缓存原始 user_name/user_id 到 payload（只传模型级聚合）。
- 不抓取或复用浏览器登录态 / Chrome cookie；不依赖 `/console/api/activity/go`。
- 不实现历史区间选择器（UI 仍按各账号当前周期展示；导出接口本身有 7d/30d/90d 能力，留待以后）。
- 不改标题区套餐配额、模型清单刷新、sponsor/account 指纹范围。

## 5. 验收标准

1. 真调用两把 key：`consoleUsage.byAccount.go` 与 `go-2` 的 `ok=true`、models 与官方 CSV 按日/模型汇总一致（可复算），`go-2` 折算合计≈36.75%、`go`≈84.27%（并与官方 meter 82.46% / 36.78% 对比，界面有脚注）。
2. `go-2` 本周期模型覆盖 deepseek-v4.1-flash / glm-5.4 / minimax-m4 / subq-savant-1.4 / grok-4.7 / gemini-4-argon 等；无「同一模型被覆盖」问题。
3. 旧 `summarizeModelRows` 对同模型多条路由的 usedCost 等于成本之和（单元/脚本验证）；`NS.TotalCost == sum(byModel)`。
4. UI：官方 Console 卡按账号切换；有 total 行；已下架行保留且不参与折算；错误/stale/未知周期状态可读；旧本地模型估算卡不再出现。
5. `node --check index.js` / `node --check client.js` 通过；插件在本机 profile 安装为 1.2.2 后真实面板可见并显示官方数据（发布/升级后做）。
6. CHANGELOG 改动总账有记录，README 与 locale 描述的“官方 Console 用量”与新行为一致。

## 6. 确认记录

| 日期 | 确认内容 | 依据 |
|---|---|---|
| 2026-12-26 | 老板确认现有两把 key「都改好了」，实测 scopes 含 `usage:read`，`usage/export` 返回 200（30d/90d） | 工具实测输出 |
| 2026-12-26 | 老板确认按上一轮推荐方案开工：本计费周期 UTC 日近似 + 只列有消耗的 Go 模型 + 删本地估算费用卡 + 升 1.2.2、CHANGELOG/README 留痕、npm 发布后本机升级 | 老板原话「ok开工」 |

## 7. 已知限制

- 官方导出按 UTC 日，周期首日 00:00–重置时刻之间会混入上一周期数据；重置时刻不在 00:00 的账号偏差更明显（go 约 +1.8pp），不声称与官方 monthly 完全相等；官方总进度仍以顶部额度卡为准。
- 官方 export 的「今天」数据可能稍有滞后；缓存 5 分钟、手动刷新可强拉。
- 上游可能改动未文档化字段/接口；解析按表头名称映射，缺列或异常时返回 `bad-payload` 而不崩。
- key 的 `usage:read` 是前提：新用户/新 key 需在 Console 服务账号的 key 操作菜单 `编辑… → 自定义` 勾选「用量：只读」（保留「模型：可调用」）。403 时面板给出该指引。

## 8. 实施与验证结果（2026-12-26）

- 已实现：`index.js` 新增 `parseUsageCsv` / `consolePeriodMeta` / `fetchConsoleUsage` / `summarizeConsoleUsage`，`buildState` 并行拉取两账号官方用量并写入 `consoleUsage.byAccount`；`GET /api/dsh-usage/state?refresh=1` 强制刷新；`usedCostByModel` 改累加。
- 已实现 UI：`client.js` 删除两张本地估算卡，新增「官方 Console 模型用量」卡（模型 / 月额度 / 官方费用 / 折算占比 / 请求数 / 进度条，合计行、期间/来源/口径脚注、stale 提示、403 指引）；本地 token 卡加「仅本机 DSH」说明；`tokensLocalNote` 等 zh/en 文案补齐。
- 真实调用验证（03:45 左右）：`getState(null,{force:true})` 返回 `consoleUsage.ok=true`；go 账号 33 个 Go 模型，$64.4622，折算合计 84.273%（官方 meter 82.46%）；go-2 8 个 Go 模型，$36.6948，折算合计 36.985%（官方 meter 36.78%）；模型 id 唯一、金额/折算合计逐项复算相等。
- 边界验证：403/401、缓存命中、强制刷新失败 stale 回退、无 quota 退近 30 天、CSV 引号字段/跨 user 合并/只取 opencode-go/周期日过滤/retired/free 不计入折算、旧多路由汇总 bug（$10+$10=$20）全部通过。
- 语法与一致性：`node --check index.js`、`node --check client.js` 通过；zh/en 各 83 键、无缺失；`package.json`/`locale/*.json` JSON 有效；`git diff --check` 通过。
