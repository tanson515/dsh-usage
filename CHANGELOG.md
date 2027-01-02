# dsh-go-quota 变更记录

日期为 Asia/Shanghai（UTC+8）。安装命令见 [README.md](README.md)。

## 改动总账

| 日期 | 版本 | 改动 | 原因 | 依据 |
|---|---|---|---|---|
| 2027-01-02 | 1.3.0 | 「刷新模型清单」改为一次取官方 Go 目录、复制到全部套餐：主账号保持 `opencode-go` 主路由 + `opencode-go-extra-*`；编号套餐（go-2/go-3…）4 条协议路由写入同一份完整条目；新增套餐/缺失协议路由自动补齐；冲突、未知协议、空协议组记入 `warnings`/`skipped` 不静默；响应新增 `plans/created/warnings` 并保留旧字段语义；UI 逐套餐展示；新增 13 项自动化测试与 `docs/PRD-1.3.0.md`，版本升 1.3.0 | 旧版刷新只改主账号与 zen-free，编号套餐要手工同步；老板要求用户有几个套餐就更新几个套餐的模型，并且用复制方式，不要逐套餐试探 | 老板 2027-01-02 原话「让它把这个支持进去，就是用户有几个套餐就更新几个套餐的模型，并且用复制的方式，不要每个都去试一下」及同日派活；见下方 1.3.0 条目与 [docs/PRD-1.3.0.md](docs/PRD-1.3.0.md) |
| 2026-12-26 | docs | 新增 `README.en.md` 完整英文说明，`README.md` 顶部加双语切换并加文档变更记录；GitHub Release v1.2.2 说明、仓库简介同步中英双语（不涉及 npm 发布物） | 老板要求 GitHub 上写中英文双版说明 | 老板 2026-12-26「github上需要写中英文双版面的说明」 |
| 2026-12-26 | 1.2.2 | 模型额度卡改用 OpenCode Console 官方用量导出（workspace 级，覆盖所有成员/agent），按账号各自计费周期（UTC 日近似）聚合；移除本地估算费用展示；修 `summarizeModelRows` 同一模型多路由的 `usedCostByModel` 覆盖 bug；新增 `consoleUsage` payload、5 分钟缓存、强制刷新与失败回退 | 本地日志只覆盖本机 DSH，漏掉同一 key 下其他 agent 的消耗，估算对不上官方额度；两账号计费周期不同（go 19 日、go-2 24 日）；旧实现用主账号周期过滤所有账号 | 老板 2026-12-26 确认「ok开工」，按推荐方案执行；实测数据见下方 1.2.2 条目与 [docs/PRD.md](docs/PRD.md) |
| 2026-12-22 | 1.2.1 | 设置 → 用量 的后端路由迁到 DSH 宿主认证的 Connection Fetch 通道（`/api/dsh-usage/*`）；`engines.dsh >=0.2.3` | 原 `webServer.register('/dsh-usage/*')` 在旧宿主上无访问校验，市场条目需保留 HTTP 路由披露；接入宿主准入后移除披露 | 见下方 1.2.1 条目 |
| 2026-12-17 | 1.2.0 | 新增多账号切换；刷新模型清单时把 DSH 内置目录不认识的官方模型放到独立路由，兼容 DSH 0.3 | 旧逻辑在 DSH 0.3 上被整批校验拒绝导致刷新失败；多账号能力补齐文档与发布 | 见下方 1.2.0 条目 |

## 1.3.0 — 2027-01-02

### 改动

- **刷新模型清单支持多套餐复制**（老板 2027-01-02 需求）：
  - 一次刷新仍只 GET 一次官方 Go 目录（`https://opencode.ai/inference/go/v1/models`，主 key 优先；无主 key 时用排序第一的编号 key），生成一份模型清单；**不逐套餐请求、不逐模型试探或调用模型**。
  - 主账号保持原有 `opencode-go` 主路由 + `opencode-go-extra-*` 机制：内置 pi-ai 目录认识的模型写入主路由（仅 `id/name/contextWindow/maxTokens`，能力继承内置目录）；不认识的按协议分组写入插件管理的 extra 路由（完整字段）；内置目录收录后再次刷新自动迁回主路由并删除多余 extra。
  - 编号套餐（`.credentials.yaml` 中的 `OPENCODE_GO_API_KEY_N`；按 `apiKeyEnv` 找出 profile 内该套餐的路由，不依赖路由 id 命名）按官方 `recommended_api` 分组，将同一份完整条目（`id/name/contextWindow/maxTokens/input/reasoningEfforts`）写入套餐对应的 4 条协议路由：`opencode-go-N`（Chat / `openai-completions`）、`opencode-go-N-responses`（`openai-responses`）、`opencode-go-N-anthropic`（Qwen / `anthropic-messages`）、`opencode-go-N-gemini`（`google-generative-ai`）。只替换 `models`，保留每条已有路由的 `displayName/apiKeyEnv/api/baseURL/headers` 及其它字段。
  - 自动补齐：凭据里新增 `OPENCODE_GO_API_KEY_4` 等却没有任何对应路由时自动创建 4 条协议路由；某编号套餐缺某条协议路由且官方目录该协议有模型时自动补齐。新路由模板：`displayName = OpenCode Go N · Chat/Responses/Qwen/Gemini`、`x-opencode-session = dsh-opencode-go-N<suffix>`、`apiKeyEnv = 该套餐 ref`；`baseURL` 按 pi-ai 内置 opencode-go 约定：`openai-completions`/`openai-responses` 为 `https://opencode.ai/inference/go/openai/v1`，`anthropic-messages` 为 `https://opencode.ai/inference/go/anthropic`（**不带 `/v1`**，官方目录的 `messages.base_url` 带 `/v1`，不可照抄），`google-generative-ai` 为 `https://opencode.ai/inference/go/google/v1beta`。
  - 不静默漏更新：需要补齐但目标路由 id 被其它路由占用时不覆盖，`warnings` 记 `route-id-in-use`、受影响模型逐个进 `skipped`（`reason: route-missing`）；协议未知的模型进 `skipped`（`protocol-unknown`）；已有路由使用不支持协议时保持不动并记 `protocol-unsupported`；整个协议分组为空时按 DSH 校验要求删除该空协议路由并记 `protocol-empty`（DSH 拒绝显式协议路由的 `models: []`）。
  - 编号套餐完整条目按官方目录 `capabilities` 推导；只有 `off` 一档或无档位时不写 `reasoningEfforts`（DSH 0.4 的 `dsh-llm-pi-ai` 校验拒绝仅声明 `off` 的字典；自定义协议路由省略即非推理模型）。`input`/`reasoningEfforts` 每次新建独立对象，避免 Config Editor 写 YAML 时因共享引用产生大量锚点/别名。
  - `opencode-zen-free` 逻辑（只替换 `models`）、`agent-default-model`、`auxiliary-model` 等其它配置保持不变。
- **响应与 UI**：旧字段 `ok/added/removed/total/zenFree/extras/skipped/at` 及语义保持不变（`added/removed/total` 仍为主账号口径）；新增 `plans[]`（`id/ref/label/total/added/removed/routes/created/warnings/skipped`）、`created[]`、`warnings[]`；`skipped` 中编号套餐项带 `plan`。面板在旧摘要下追加逐套餐结果（模型数/新增/移除/补齐路由）、提示与带套餐前缀的跳过项；中英文新增 `modelsPlansNote/modelsPlanModels/modelsPlanCreated/modelsWarnings`。
- **测试与文档**：新增 `test/refresh-models.test.mjs`（13 项，`npm test`）；`package.json` 升 `1.3.0`、加 `scripts.test` 并更新 description；新增 [docs/PRD-1.3.0.md](docs/PRD-1.3.0.md)；`README.md` / `README.en.md` / `locale/*.json` 同步更新；`engines.dsh` 仍为 `>=0.2.3`。

### 为什么改

- 旧版 `refreshModels` 只重写 `opencode-go`、`opencode-go-extra-*`、`opencode-zen-free`，编号套餐（go-2/go-3…）的 `models` 需要手工同步（本机 2027-01-02 21:57 曾用手工脚本同步）。老板原话：「让它把这个支持进去，就是用户有几个套餐就更新几个套餐的模型，并且用复制的方式，不要每个都去试一下」。
- 复核 DSH 0.4.0-rc.2 的 `dsh-llm-pi-ai`（`lib/provider-row.js` 等）：`resolveRouteModels` 拒绝显式协议路由的空 `models`；`resolveModelReasoning` 拒绝仅声明 `off` 的 `reasoningEfforts`，自定义协议路由省略该字段按非推理处理。这是“条目写全字段”需规范化、以及空协议组需删除路由的依据。
- 官方目录 `messages` 的 `base_url` 带 `/v1` 而 DSH profile 现状与内置 pi-ai 约定不带 `/v1`；自动补齐新路由时按内置约定生成，已有路由 baseURL 原样保留。

### 验证

- 单测：`npm test` 13/13 通过；`node --check index.js`、`node --check client.js` 通过。覆盖单套餐（旧行为）、2/3 套餐复制（同协议条目深相等且路由头保留）、新增第 4 套餐自动补齐、缺一条协议路由、id 冲突不覆盖、下架模型与空协议组、内置目录收录后 extra 迁回、主路由校验重试、无凭据/无编辑器快速失败、原子失败、幂等、**官方目录请求计数恒为 1（不随套餐数变化）且只带主 key**、账号归并（4 条路由归同一账号）、中英文文案键同步。
- 隔离真实环境验证（临时 DSH_HOME；不动真实 profile 与本机已装插件；临时 DSH 0.4.0-rc.2，pi-ai 固定为与桌面内置一致的 1.11.0；临时凭据只追加 refs 行，随临时目录清理）：注入真实 profile 的 `llm-pi-ai` providers、`agent-default-model`、`auxiliary-model` 后启动临时实例，POST `/api/dsh-usage/refresh-models` → **HTTP 200**（约 1.6 s），`ok:true`、`total: 32`、`added: []`、`removed: []`（本机三套餐已于 21:57 手工同步到同一目录，故幂等零变更）、`zenFree: 11`；`extras` 两路：`opencode-go-extra-openai-completions → [kimi-k3.2-flash]`、`opencode-go-extra-openai-responses → [subq-savant-1.4, subq-savant-1.5]`；`plans` 含 `go-2`、`go-3` 各 `total: 32`、路由 `19/6/6/1`（Chat 19 / Responses 6 / Qwen 6 / Gemini 1）；`warnings/created/skipped` 为空。
- 25/25 项检查通过：主路由恰好 29 个内置目录认识的官方模型（4 字段）且 extra 3 个，合计官方 chat 32；go-2/go-3 四协议条目与官方目录 `recommended_api` 推导的完整条目逐项一致、两套餐同协议 `models` 深相等；所有既有路由的非 models 字段保留；`agent-default-model`（opencode-go-3 / deepseek-v4.1-flash / reasoningEffort max）与 `auxiliary-model`（opencode-go-2 / deepseek-v4.1-flash / high）条目与刷新前完全一致，且刷新后的模型条目仍支持 max/high；`opencode-zen-free` 非 models 字段保留；刷新后 profile 无 YAML 锚点/别名；刷新后 `/api/dsh-usage/state` 仍返回 go/go-2/go-3 三账号且路由归并正常；刷新后 `--dump-config` 正常组合。
- 说明 1：另一个首次试跑使用 npx 当日解析到的 pi-ai 1.12.0（比桌面内置 1.11.0 新，已认识全部 32 个官方模型），刷新按既有规则把 3 个 extra 模型迁回主路由并清理 extra（`total: 32, extras: []`）——这是“内置目录收录后自动迁回”的既有设计，不是故障；桌面 DSH 0.4.0-rc.2 内置 pi-ai 1.11.0（app.asar 实测认识 29/32）下保持主路由 29 + extra 3。
- 说明 2：首次对编号套餐刷新会按官方 `capabilities` 规范化已有模型的 `reasoningEfforts`（例如 deepseek-v4.1-flash 去掉 `off`、claude-haiku-5-5 补齐档位、qwen3.8-max 新增档位）；默认/辅助模型档位验证仍有效。
- 真实 profile 与 `D:\DSH Workspace\.tmp\go3-setup` 全程未修改；临时测试目录、临时凭据副本、临时 tarball 与临时包检查目录均已清理；未重启正在运行的 DSH。

### 发布与真实 profile 验收（2027-01-02 23:20）

- **npm 已发布**：老板回复「过了」批准 staged 后，`npm view dsh-go-quota dist-tags` → `{ latest: '1.3.0' }`（发布时刻 2027-01-02T15:11:59.480Z / 23:11:59 +08），shasum `bbebdaf1c374909bf3ffee8ccc2d7f2c50c9a144`、gitHead `f1f4f0c1786b04f3e4620d7166ae28d06b38bd64`；registry 下载的 tarball（55291 bytes）sha1 一致，解包 11 个条目，`index.js`/`client.js`/`README.md`/`README.en.md`/`CHANGELOG.md`/`locale/*.json`/`package.json`/`cordis.patch.yml`/`icon.svg`/`LICENSE` 的 SHA-256 逐个与仓库一致；`npm stage list` 已无 staged 项。
- **GitHub**：main `f1f4f0c` + docs `87c4828`；tag `v1.3.0` → `f1f4f0c`；Release id `507741466` 双语。
- **插件商城**：PR `#29154`（fork 分支 `tanson515:update-dsh-usage-1.3.0`，commit `a16e113`，基于 upstream main `0584553`）只改 `data/plugins/tanson515__dsh-usage.yml` 的 en/zh 描述；`Submission gate` 与 `check` 均 success、`mergeable=true/clean`；记录时 open 等维护者合并。
- **本机升级**：备份到 `D:\DSH Workspace\backup-dsh-go-quota-1.3.0-20270102`；`plugin_manager remove_bundle dsh-go-quota`（applied）→ `install_bundle dsh-go-quota@1.3.0`（applied，热加载，**未重启 DSH**）；profile 与安装目录 1.3.0，`index.js`/`client.js`/`README.md`/`CHANGELOG.md` 与仓库 SHA-256 一致；Client Slots `settings.section` 中 `dsh-usage`（order 90）active。
- **真实桌面 profile 验收（23:20）**：在真实 DSH 窗口 设置 → 用量 → 点击「刷新模型清单」；面板显示「模型清单已更新: 新增 +0, 移除 -0, 32」「已按同一份官方目录同步各套餐: OpenCode Go 2 (模型 32, 新增 +0, 移除 -0); OpenCode Go 3 (模型 32, 新增 +0, 移除 -0)」以及 extras 两路提示；已关闭设置恢复窗口。截图存于备份目录 `usage-refresh-result.png`。
- 刷新后真实 `cordis.patch.yml` 复核：主路由 29 条（仅 4 字段）+ extras 3 条（`kimi-k3.2-flash`、`subq-savant-1.4`、`subq-savant-1.5`）= 32；go-2 / go-3 各 19/6/6/1、同协议深相等且逐项等于官方目录推导条目；go-2/go-3 的 `displayName/apiKeyEnv/api/baseURL/headers` 等非 models 字段全部保留；已有编号套餐模型的唯一变化字段是 `reasoningEfforts`（官方规范化，17 个模型，两套餐一致）；`opencode-zen-free` models 8→11（既有逻辑），非 models 字段保留；`agent-default-model`（opencode-go-3 / deepseek-v4.1-flash，快照时 `reasoningEffort: high`，当日早些时候曾读到 max，该调整不是本次刷新造成）与 `auxiliary-model`（opencode-go-2 / deepseek-v4.1-flash / high）刷新前后完全一致且档位仍受支持；全部 19 个非 `llm-pi-ai` 顶层条目不变；profile 头部注释与 dsh-ops 注释块保留、无 YAML 锚点。

### 兼容性

- 单套餐行为与旧版一致；旧响应字段全部保留，新增字段为增量；旧 UI 不读新字段也能工作（本版已更新 UI）。
- 仍只用 Node 内置能力、无新增依赖；不改变凭据结构、不在日志/payload 输出 key、不增加官方请求次数。
- 本机已升级为 1.3.0 并完成真实 profile 刷新验收（见上）。

## 1.2.2 — 2026-12-26

### 改动

- **模型额度卡改看官方 Console 用量**（「官方 Console 模型用量」）：
  - 每账号用现有 `OPENCODE_GO_API_KEY` / `OPENCODE_GO_API_KEY_2`… 调 `GET https://opencode.ai/console/api/v2/usage/export?range=90d`（Bearer key，需要 `usage:read`）；官方 CSV 按 UTC 日聚合整个 workspace 的成员/服务账号请求（含其他 agent）。
  - 只统计 `provider === "opencode-go"` 的行，按 `model` 跨用户合并；按该账号自己的 `monthly.resetsAt` 倒推一个月的 **UTC 起始日** 过滤 `day >= periodStartDay`（90d 窗口保证 31 个日期的周期在最后一天也不丢首日）。
  - 表格列：模型 / 月额度 / 官方费用 / 折算占比（官方费用 ÷ 该模型月额度）/ 请求数 / 进度条，按官方费用降序，底部合计行（官方费用合计 + 折算占比合计）。金额以 `cost_micro_cents` 整数累加再转 USD。
  - 只列本周期有请求的 Go 模型；已下架或无当前月额度的模型保留官方费用并标「已下架/—」，不参与折算合计；免费模型标「免费」。
  - 官方额度接口不可用时，Console 卡退回展示官方 `range=30d`（UTC 日）并在界面标注；返回值 `mode:'recent30d'`。
- **移除本地估算费用 UI**：删除旧的「模型用量与费用」和旧「全部模型额度消耗」卡；本地 token 卡保留，并明确加注「本地统计只来自本机 DSH 会话（全部账号合计），不含其他 agent」。旧 payload 的 `models` 字段保留以兼容 API 调用方与本地 token 口径对账。
- **修复旧汇总 bug**：`summarizeModelRows` 的 `usedCostByModel = new Map(goRows.map(...))` 在同一模型出现多条路由（如 opencode-go-2/-3）时后写覆盖前写，导致 allModels 的 usedCost 少于 totalCost。改为按模型累加。
- **新增 `consoleUsage`**：`{ ok, byAccount: { [accountId]: { ok, error, message, stale, mode, range, periodStart, periodStartDay, resetsAt, fetchedAt, catalogOk, models[], totals{} } } }`；错误码 `unauthorized` / `forbidden` / `rate-limited` / `bad-payload` / `request-failed` / `key-missing`。
- **缓存与刷新**：官方 Console 用量每账号缓存 5 分钟；`GET /api/dsh-usage/state?refresh=1`（面板「刷新」按钮）跳过 state 缓存并强制重拉 Console 用量；失败时同周期有上次成功数据则返回 `stale:true` + 错误信息，否则返回失败 block；403 时前端显示到 Console 服务账号 key `编辑… → 自定义 → 用量：只读` 的指引。
- **模型目录刷新**成功后清空 `consoleUsageCache`，避免继续用旧月额度映射。
- 文档：新增 `docs/PRD.md`（需求确认与口径/验收）；README、`locale/*.json` 描述更新；版本 `1.2.2`。

### 为什么改（实测根因）

- 同一 key / 账号还被其他 agent 使用（官方 workspace 用量里有本地 DSH 没跑过的模型）；本地日志只统计 DSH 会话，既漏账又无法代表官方额度口径。
- 实测（2026-12-26，Asia/Shanghai 03:30 左右）：
  - `OPENCODE_GO_API_KEY`（服务账号 D70，workspace 1）：官方月度 meter 4947749169 / 6000000000 = **82.46%**（`/usage` 显示 82%），周期 `2026-12-19T04:47:05Z` 起；官方 CSV 按 UTC 日起点过滤并除以各模型月额度后合计 **84.27%**（差约 1.8pp，来自首日 04:47Z 前上一周期用量混入 12-19）。30 天官方费用：deepseek-v4.1-flash $129.21 / 28,371 请求，minimax-m4 $3.49 / 68 请求，`muse-spark-1.3-contributor`（当前目录已无此模型）$0.026 / 40 请求等。
  - `OPENCODE_GO_API_KEY_2`（服务账号 d70，workspace 2）：meter 2206616535 / 6000000000 = **36.78%**（`/usage` 显示 36%），周期 `2026-12-24T05:14:56Z` 起；官方 CSV 折算 **36.75%**（差约 0.02pp）。30 天官方费用：deepseek-v4.1-flash $94.53 / 26,018 请求，minimax-m4 $3.29，glm-5.4 $0.03，subq-savant-1.4 等。
  - 两账号周期不同；旧实现用主账号周期过滤所有账号模型用量，go-2 会把 12-19–12-24 的上一周期用量算进来。
  - 旧 bug 示例（2026-12-26 02:26 数据）：go 路由的 deepseek-v4.1-flash 估费 $23.01、go-2 路由 $17.36，`models.totalCost`=$40.37，但 `models.allModels` 该模型 usedCost 只剩 $17.36（Map 后写覆盖）。
- 权限依据：`/api/v2/me` 显示 `permissions:"restricted"` 时 `scopes` 仅 `models:read`,`models:request`（仅模型），`usage/export` 返回 `403 missing_scope: usage:read`。老板 2026-12-26 修改两把 key 后实测 `scopes` 已含 `usage:read`，`range=30d` 和 `90d` 的 `usage/export` 均 200。README 已写明重新开启的 UI 路径（服务账号详情 → 登录方式 → key 的 `…` → 编辑… → 自定义，保留「模型：可调用」+「用量：只读」；不要选预设「只读」，它不能调用模型）。

### 验证（真实调用）

- 两把 key：`GET https://opencode.ai/console/api/v2/me` → 200，`scopes` 含 `usage:read`，`credential.kind=service_key`（服务账号 D70 / d70）。
- `usage/export?range=30d|90d` → 200 `text/csv`；表头 `day,user_type,user_id,user_name,provider,model,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_5m_tokens,cache_write_1h_tokens,cost_micro_cents,cost_usd`；workspace 1（30d）153 行、workspace 2（30d）34 行；90d 分别约 53.7KB / 27.2KB。
- 两账号 `consoleUsage.byAccount` 真实 payload 验证（见 PRD 验收）：go-2 8 个 Go 模型覆盖 deepseek/minimax-m4/glm-5.4/subq/grok/gemini 等；go 本周期（按日近似）含 deepseek、minimax-m4、grok 等；两账号均无同模型覆盖问题。
- 真实 payload（构建时 `getState(null, { force: true })`）：
  - `go`：33 个本周期有请求的 Go 模型，官方费用合计 **$64.4622**，折算合计 **84.273%**（官方 `/usage` 当时显示 82%、meter 82.46%；差约 1.8pp 来自首日 UTC 日近似，面板脚注已说明）。
  - `go-2`：8 个 Go 模型，官方费用合计 **$36.6948**，折算合计 **36.985%**（官方 `/usage` 36%、meter 36.78%；随实时用量增长，之前 03:30 实测 36.75%）。覆盖 `deepseek-v4.1-flash`、`glm-5.4`、`minimax-m4`、`subq-savant-1.4`、`grok-4.7`、`gemini-4-argon`、`subq-savant-1.5`、`qwen3.8-flash`。
  - 每个账号的 `models` id 唯一、`sum(model.costMicroCents) === totals.costMicroCents`、`totals.costUsd = micro/1e8`、`totals.normalizedPercent` 等于各定价模型 `usedPercent` 之和（断言通过）。
- 边界用例（stub fetch）：403 JSON `missing_scope` → `forbidden` + 可读消息；401 → `unauthorized`；成功结果在缓存期内不再请求；强制刷新遇网络错误返回 `stale:true` + 旧数据；无 quota 时退回 `range=30d`、`mode:'recent30d'`；合成 CSV 验证引号字段、跨 user 合并、只算 `opencode-go`、按 `periodStartDay` 过滤、 retired/free 无月额度不计入折算；旧 `summarizeModelRows` 同模型两条路由各 $10 → `allModels.usedCost` 现为 $20（旧 bug 为 $10）。
- 语法检查：`node --check index.js`、`node --check client.js` 通过；文案键 zh/en 各 83 个，无缺失。

### 兼容性

- 旧字段 `quota`、`tokens`、`models`、`period`、`accounts`、`account`、`generatedAt` 保留；`models` 仍是本地日志估算（用于旧调用方与 token 明细对账），但面板不再展示。新字段 `consoleUsage` 为增量。
- 旧 key / 未开 `usage:read`：额度卡与本地 token 卡照常工作，官方 Console 卡显示 403 指引；不会影响其余面板。
- 仅 Node 内置能力，无新增依赖；调用 `console/api/v2/usage/export` 仅只读 GET，key 只在 Host 的 Bearer header 中使用，不进 payload/日志。

## 1.2.1 — 2026-12-22

- 设置 → 用量 的两个后端接口从 `ctx.webServer.register('/dsh-usage/*')` 改到 `ctx.connection.fetch.register`，路径改为 `/api/dsh-usage/state` 与 `/api/dsh-usage/refresh-models`，只接受经过 DSH 宿主准入的 owner 会话；`client.js` 调用路径同步更新。
- `package.json` 增加 `engines.dsh: ">=0.2.3"`。
- 功能与展示不变。

## 1.2.0 — 2026-12-17

### 新增

- **多账号切换**：自动发现 `.credentials.yaml` 中的 `OPENCODE_GO_API_KEY` / `OPENCODE_GO_API_KEY_2`…，面板顶部以标签切换账号，分别显示该账号的套餐额度与模型用量；按 provider 的 `apiKeyEnv` 归并同一账号的多条协议路由（`opencode-go-2/-3/-4`）。本地 token 卡保持全部账号合计并明确标注。
- **刷新模型清单兼容 DSH 0.3**：DSH 0.3 的 `dsh-llm-pi-ai` 校验会拒绝内置目录不认识、且 provider 的模型横跨多种 API 协议的模型（`opencode-go` 横跨 `openai-completions` / `openai-responses` / `anthropic-messages` / `google-generative-ai`）。现在刷新时：
  - 内置目录认识的模型仍写入 `opencode-go.models`；
  - 不认识的官方模型按官方目录的 `recommended_api` 与 `base_url` 归组，写入插件管理的独立路由 `opencode-go-extra-<protocol>`（`apiKeyEnv: OPENCODE_GO_API_KEY`，显示名 `OpenCode Go · extra (...)`）；
  - 官方目录将来被 DSH 内置目录收录后，再次刷新会自动迁回 `opencode-go` 并删除对应的独立路由；
  - 无法确定协议或路由 id 被占用等情况的模型记入 `skipped`，在面板提示；
  - 校验仍报 `cannot serve model "<id>"` 时按模型 id 逐个移入独立路由后重试。
- 刷新接口响应新增 `extras` 与 `skipped`，`added` / `removed` / `total` 按最终可用的模型（catalog route + 独立路由）计算。

### 为什么改

- DSH 0.3.0-rc.2 上点击「刷新模型清单」报错：
  `llm-pi-ai: provider "opencode-go" cannot serve model "muse-ember-1.1"; the installed catalog does not list it, and this provider's models use more than one API protocol, so its protocol cannot be inferred; add the model through a custom model API instead`
- 官方 Go 目录当时新增的 `muse-ember-1.1`（responses）与 `deepseek-v4.1-flash-fast`（chat-completions）都不在当前安装的 pi-ai 内置目录中，旧逻辑把整份模型清单写入 `opencode-go` 被校验整体拒绝。
- 验证记录（真实调用）：刷新接口返回 `200`，新增这两个模型并生成两条独立路由，`total: 30`；再次刷新幂等（`added: []`、`removed: []`、`total: 30`、`skipped: []`）；`llm.listProviders()` / `llm.listModels()` / `llm.resolveModelInfo()` 可看到并解析两条独立路由的模型。
- 旧版 DSH（0.2.x）没有 `llm.discoverModels` 时 `readInstalledGoModelIds()` 返回 `null`，保持旧行为（所有模型写入 `opencode-go`）。

## 1.1.0 — 2026-12-05

- 修复「刷新模型清单」报 `maxTokens expected number >= 1 but got 0`（上游目录混入 decision / embedding 模型，过滤非 chat 与非正 limit）；
- 额度卡保留本周期已下架模型并标记「已下架」，新周期自动清退；
- token 卡新增「本周期明细 / 周期外 / 全部历史」恒等对账；
- 官方额度接口不可用时按本地自然月兜底周期。

## 1.0.0 — 2026-11-26

- 首个版本：`设置 → 用量` 面板（OpenCode Go 官方套餐额度、本地 token 统计、模型用量与费用、额度消耗、一键刷新 Go 模型清单）。
