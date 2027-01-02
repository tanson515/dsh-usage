# dsh-go-quota 1.3.0 需求确认单与设计：刷新模型清单支持多套餐复制

- 日期：2027-01-02（Asia/Shanghai）
- 目标版本：1.3.0（新功能，按语义化版本升 minor）
- 状态：**老板已下达明确需求并给出边界，按令实施**
- 仓库：`D:\dsh-plugins\dsh-go-quota`（main）

## 1. 需求来源

老板 2027-01-02 原话：

> “让它把这个支持进去，就是用户有几个套餐就更新几个套餐的模型，并且用复制的方式，不要每个都去试一下”。

同日派活给出的背景与边界（原文要点）：

- 当前 `refreshModels` 只改 `opencode-go` 主路由、`opencode-go-extra-*` 与 `opencode-zen-free`，完全不改 `opencode-go-2*`、`opencode-go-3*` 等编号套餐的自定义路由。
- 一次刷新 = 只向官方目录取一次数据（`GET https://opencode.ai/inference/go/v1/models`，用任一可用套餐的 key，主 key 即可），生成一份模型清单，再按套餐复制到各自路由；**不逐套餐、不逐模型请求或试调用**。
- 主账号保持现有 `opencode-go` 主路由 + `opencode-go-extra-*` 机制（兼容 DSH 内置目录校验）；编号套餐更新各自 4 条协议路由的 `models`（按官方 `recommended_api` 分组映射到 4 种协议，条目写全 `id/name/contextWindow/maxTokens/input/reasoningEfforts`）。
- 保留各路由已有 `displayName/api/baseURL/headers`；保留 `opencode-zen-free` 现有逻辑；不得改 `agent-default-model` / `auxiliary-model` / 其它配置。
- 新增 `OPENCODE_GO_API_KEY_4` 或某套餐缺某条协议路由时，尽量自动补齐或给清晰提示，核心原则是**不要静默漏更新**。
- 响应字段保持向后兼容（`client.js` 依赖刷新结果）；面板账号归并（`resolveAccountProviders` 按 `apiKeyEnv` 归并）继续正常，每个套餐 4 条路由都归到同一账号页签。
- 流程：先写需求确认单/设计 → 实现 + 测试（mock 官方目录，覆盖 1/2/3 套餐、新增第 4 套餐、缺路由、下架模型、内置不认识的新模型、无凭据等边界；不真实逐套餐探测）→ 更新 CHANGELOG、README 中英文、版本号并留痕 → 真实验证 → 发版流程（npm/GitHub Release/插件商城 PR；npm stage publish 等需老板批准时停住回报）。

## 2. 现状（2027-01-02 核对）

- `dsh-go-quota@1.2.2` 的 `refreshModels()`（`index.js`）：
  - 用 `readAccounts()[0]`（主 key 优先）调一次官方 Go 目录与 Zen 免费目录；
  - 只重写 `providers['opencode-go'].models`、插件管理的 `opencode-go-extra-*` 与 `providers['opencode-zen-free'].models`；
  - 对编号套餐无任何处理。
- 本机真实 profile（`D:\DSH-Data\.dsh\profiles\desktop\cordis.patch.yml`）有 3 个套餐：`OPENCODE_GO_API_KEY`（go）、`_2`（go-2）、`_3`（go-3）；编号套餐各有 4 条协议路由（`opencode-go-N`、`-responses`、`-anthropic`、`-gemini`），带各自 `displayName/apiKeyEnv/api/baseURL/headers`；主账号另有 `opencode-go-extra-openai-responses`（`subq-savant-1.4/1.5`）与 `opencode-go-extra-openai-completions`（`kimi-k3.2-flash`）。
- 2027-01-02 21:57 已由老板侧手工把三套模型同步到官方最新（主路由 29 + extra 3；go-2/go-3 各 19/6/6/1，共 32 个 chat 模型）。该同步脚本与备份位于 `D:\DSH Workspace\.tmp\go3-setup\`，**本任务只读参考，不修改、不清理**。

## 3. 目标与范围

### 3.1 要做

1. 刷新时一次 GET 取官方 Go 目录，生成一份模型清单（四协议分组 + 完整条目），复制到所有套餐。
2. 主账号：保持 `opencode-go` 主路由（内置目录认识的模型，写 `id/name/contextWindow/maxTokens`，能力继承内置 pi-ai）+ `opencode-go-extra-*`（内置不认识的新模型，按协议分组，写完整条目）；内置目录以后收录后再次刷新自动迁回并清理 extra（原逻辑不变）。
3. 编号套餐（凭据里的 `OPENCODE_GO_API_KEY_N`，`N>=2`）：按 `apiKeyEnv` 找出该套餐在 profile 里的全部路由；按路由的 `api` 字段映射到官方协议分组，将同一份完整条目清单写入每条路由的 `models`。
4. 自动补齐：凭据里出现新套餐 `_N` 但 profile 没有其路由时，自动创建所需协议路由；某套餐缺少某条协议路由（该协议在官方目录有模型）时自动补齐。补齐所需 id/displayName/headers/baseURL 按第 4 节约定生成。
5. 不可补齐/协议未知/模型跳过等不能静默：写入 `warnings` / `skipped` 并在 UI 显示。
6. `opencode-zen-free` 现有逻辑、`agent-default-model`、`auxiliary-model` 等其它配置保持不变。
7. 刷新接口响应向后兼容；新增 `plans` 等字段供 UI 展示各套餐更新情况。UI 文案中英文同步。
8. 更新 `docs`、`CHANGELOG.md`、`README.md`、`README.en.md`、`locale/*.json`、`package.json` 版本为 `1.3.0`；补测试；真实验证；按既有发版流程跟进。

### 3.2 不做什么

- 不逐套餐、不逐模型请求官方目录、不调用模型 API 试探、不探测每个 key 是否可用；官方 Go 目录只请求一次，仍用主 key（无主 key 时用排序第一的编号 key）。
- 不改变 `opencode-go` 主路由的“内置目录决定走主路由还是 extra”的规则；不把编号套餐的模型拆成 extra。
- 不新增 npm 依赖；不读写浏览器 cookie；不改 `.credentials.yaml` 结构；不在日志/payload 输出 key。
- 不修改 `opencode-zen-free` 之外的其它 provider，不改 `agent-default-model` / `auxiliary-model` 等顶层配置。
- 不触碰老板的 `.tmp/go3-setup`、不清理任何用户数据目录。

## 4. 设计

### 4.1 一次目录请求，同一份清单

- `refreshModels()` 仍只调用一次 `fetchGoModels(primary.key)`（主 key 优先）；`fetchZenFreeModels()` 是原有的另一目录读取，不属于套餐探测。
- 用 `goModelProtocol(model)`（按官方 `recommended_api`，否则首个 api 键）得到 `api`/`baseURL`，把 chat 模型按协议分成 4 组。每条模型记录保留协议元数据用于分组，写进路由的条目由 `fullModelEntry()` 只挑选允许字段：`id/name/contextWindow/maxTokens/input/reasoningEfforts`。
- **不按套餐重新请求或重新推导**：所有编号套餐的同协议路由写入同一份条目数组（深比较相等），唯一不同的是路由自身的 `apiKeyEnv`/`baseURL`/`displayName`/`headers`（已有路由保留原值，见 4.3）。
- 降级：官方 `capabilities.reasoning` 推导出的 `reasoningEfforts` 若只有 `off`（如仅支持开关、无档位）则不写该字段。原因：DSH 0.4 的 `dsh-llm-pi-ai` 校验明确拒绝“没有 off 之外档位”的 `reasoningEfforts`；对自定义协议路由省略该字段即按非推理模型处理（与当前 profile 里这类模型的实际形态一致）。空对象同样不写。`input` 按官方 `modalities.input`（`text` / 任一 `image/*` → `image`）生成。

### 4.2 套餐识别与协议映射

- 主套餐：`OPENCODE_GO_API_KEY`；保持 1.2.2 原有主路由 + extra 逻辑。
- 编号套餐：凭据 refs 中 `^OPENCODE_GO_API_KEY_(\d+)$`（排序后账号 id 为 `go-N`）。对应 profile 路由组 = `providers` 中所有 `apiKeyEnv === ref` 且对象形态合法的路由（不依赖路由 id 命名；即使路由改名也能归并）。
- 协议映射（与 profile 现状、pi-ai 内置 opencode-go 1.11 一致）：

| 官方 recommended_api | Harness `api` | 路由 id 后缀 | 新路由 displayName | 新路由默认 baseURL |
|---|---|---|---|---|
| chat-completions | openai-completions | （无） | `OpenCode Go N · Chat` | `https://opencode.ai/inference/go/openai/v1` |
| responses | openai-responses | `-responses` | `OpenCode Go N · Responses` | `https://opencode.ai/inference/go/openai/v1` |
| messages | anthropic-messages | `-anthropic` | `OpenCode Go N · Qwen` | `https://opencode.ai/inference/go/anthropic` |
| generate-content / interactions | google-generative-ai | `-gemini` | `OpenCode Go N · Gemini` | `https://opencode.ai/inference/go/google/v1beta` |

> 注意：官方目录 `messages` 的 `base_url` 带 `/v1`（`https://opencode.ai/inference/go/anthropic/v1`），但 DSH 现有 `opencode-go-N-anthropic` 与内置 pi-ai 的 opencode-go 约定都不带 `/v1`（pi-ai 的 anthropic-messages provider 自行拼 `/v1/messages`）。因此**新建缺省路由不得直接照抄官方 base_url**，统一使用上表默认值（已对照 0.4.0-rc.2 内置 pi-ai opencode-go 数据核实）。已有路由则原样保留它自己的 `baseURL`。

### 4.3 已有路由、补齐与冲突

- 已有编号套餐路由：只替换 `models`；`displayName`、`apiKeyEnv`、`api`、`baseURL`、`headers` 及其它字段原样保留（`{ ...profile, models }`）。
- 新路由（新增套餐或缺失协议）：按下表生成完整 profile：
  - `displayName`: `OpenCode Go N · <label>`；
  - `apiKeyEnv`: 该套餐 ref（`OPENCODE_GO_API_KEY_N`）；
  - `api`: 映射后的 Harness 协议；
  - `baseURL`: 4.2 默认表（pi-ai 内置约定；不借用其它套餐可能被自定义过的 baseURL）；
  - `headers`: `{ 'x-opencode-session': 'dsh-opencode-go-N<suffix>' }`（与 go-2/go-3 现状一致）；
  - `models`: 该协议的完整条目数组。
- 同一套餐同一协议已有多条路由：全部写入同一份清单；不做去重合并或删除。
- 需要补齐但目标路由 id（如 `opencode-go-4-responses`）已被其它路由占用：**不覆盖**，记录 `warnings: { plan, route, api, reason: 'route-id-in-use' }`，该协议模型逐个计入 `skipped`（`reason: 'route-missing'`），其它协议继续正常更新。
- 官方目录中某协议分组为空：DSH 对显式声明协议的路由要求 `models` 非空（`resolveRouteModels` 拒绝空列表），所以若该套餐已有该协议路由，则删除这条空路由并在 `warnings` 记录 `{ plan, route, api, reason: 'protocol-empty' }`；该路由旧模型计入 `removed`。当前官方目录四协议都有模型，此分支仅防御未来变化/测试边界。没有模型且没有旧路由的协议不创建。
- 已有路由的 `api` 不在支持的 4 种协议内：保持不动，记 `warnings: { plan, route, api, reason: 'protocol-unsupported' }`，避免误删/改未知协议。
- 官方目录里某模型协议未知（`recommended_api`/`api` 缺失、非支持协议）：主账号沿用原规则（内置目录认识仍可进主路由，否则跳过）；编号套餐无法归组，记 `skipped: { id, plan, reason: 'protocol-unknown' }`。

### 4.4 结果字段（向后兼容）

保留原字段与语义：`ok`、`added`、`removed`、`total`、`zenFree`、`extras`、`skipped`、`at`（其中 `added/removed/total` 仍按主账号主路由 + extras 的口径，旧 UI 显示不变）。新增：

- `plans`: 数组，每个编号套餐一项：
  ```json
  {
    "id": "go-2", "ref": "OPENCODE_GO_API_KEY_2", "label": "OpenCode Go 2",
    "total": 32, "added": ["..."], "removed": ["..."],
    "routes": [{ "id": "opencode-go-2", "api": "openai-completions", "models": ["..."] }],
    "created": ["opencode-go-4-responses"],
    "warnings": [{ "plan": "go-2", "route": "opencode-go-2-anthropic", "api": "anthropic-messages", "reason": "route-id-in-use" }],
    "skipped": [{ "id": "...", "reason": "protocol-unknown" }]
  }
  ```
  `added/removed/total` 为套餐级（该套餐全部路由的模型 id 去重比较）；`routes` 列出被写入的路由；`created` 列本次新建的路由 id。
- `created`: 顶层汇总本次新建的路由 id；`warnings`: 顶层汇总 `plans[].warnings`。
- `skipped`: 保留 `{id, reason}`；编号套餐产生的跳过项额外带 `plan: 'go-N'`。
- `routes` 明细仅出现在新字段中，旧字段类型不变。

### 4.5 UI 展示

- `client.js`：保留旧摘要行；若响应含 `plans` 则追加“已按同一份官方目录同步各套餐：OpenCode Go 2（模型 32，新增 +0，移除 -0；补齐路由 …）…”；显示 `warnings`；`skipped` 若有 `plan` 前缀显示。中英文新增对应文案键（`modelsPlansNote`、`modelsPlanModels`、`modelsPlanCreated`、`modelsWarnings`）。
- 刷新成功后仍延时重新读取 `/api/dsh-usage/state`；新增路由的 `apiKeyEnv` 会让 `resolveAccountProviders` 自动归并到对应 `go-N` 账号页签，无需另改账号逻辑。

### 4.6 原子性与失败

- 所有套餐（主账号、extras、zen-free、编号套餐及补齐路由）都在**同一次** `editor.edit(target, fn)` 回调中构造新的 `providers`；由 Config Editor 校验候选、原子写入并重载插件。任何校验失败整次不落盘（保持既有行为，不存在的“部分写入”不会发生）。
- 仅保留原有针对主路由内置目录校验的重试（`provider "opencode-go" cannot serve model "..."` → 移入 extra 重试）；不因编号套餐逐个试探。
- 编辑成功后清空既有缓存（`modelUsageCache`、`catalogCache`、`consoleUsageCache`）并返回结果，同旧版。

### 4.7 明确不变

- `opencode-zen-free`：若存在且 `fetchZenFreeModels()` 返回非空，则仅替换其 `models`，保留其它字段（原逻辑）。
- 其它 providers 原样保留（浅拷贝 `providers` 后仅改受管键）。
- `agent-default-model` / `auxiliary-model` 等顶层条目不在 `providers` 内，回调只返回 `{ ...current, providers }`，不会被改动。新增/更新模型清单不得导致已配置的默认/辅助模型失去其 `reasoningEffort` 档位（真机验证时检查）。

## 5. 验收标准

1. `node --check index.js`、`node --check client.js` 通过；`npm test`（新增）全部通过。
2. 单测（mock 目录响应与 Config Editor）覆盖：
   - 仅 1 套餐：行为与旧版一致；无 `plans` 项；主路由/extras 拆分正确；`extras=[]` 当全部内置认识；
   - 2 套餐、3 套餐：所有编号套餐四路由被更新为按官方协议分组的同一份完整清单；路由头字段保留；其它 provider 与默认模型/辅助模型不动；
   - 新增第 4 套餐（有凭据无路由）：自动补齐 4 条路由，字段齐全，归并到 `_4`；`created` 正确；
   - 缺失某条协议路由：自动补齐；补齐 id 被占用时警告并跳过且不覆盖；
   - 下架模型：从对应路由移除并计入 `removed`；整个协议组为空时删除空路由并警告（不写入空 `models`）；
   - 内置不认识的新模型：主账号进 `extra`；编号套餐按协议进入完整清单；内置收录后再刷新迁回主路由并清理 extra；仅 `off` 档位模型不写非法 `reasoningEfforts`；
   - 无凭据：503 `key-missing`，不请求目录；无编辑器：503 `editor-unavailable`；
   - **一次目录请求**：任意套餐数量（1/2/3/4）下官方 Go 目录请求计数恒为 1，且只带主 key 的 Authorization；不出现按套餐 key 的目录请求或模型调用；
   - 幂等：连续两次刷新相同目录，第二次 `added/removed` 为空；
   - 原子性：编辑器校验失败时无部分写入、错误向上抛出；
   - `resolveAccountProviders` 归并：每个套餐的 4 条路由都归到一个账号；中英文文案键完整。
3. 隔离真实环境（临时 DSH_HOME + DSH 0.4.0-rc.2，真实官方目录一次，不碰真实 profile）验证：三套餐刷新后与官方最新一致：chat 32 个；主路由 29 + extra 3（responses 2 / completions 1）；go-2、go-3 各 19/6/6/1；各套餐同协议条目数组相同；路由头字段保留；`agent-default-model`（opencode-go-3 / deepseek-v4.1-flash / reasoningEffort max）与 `auxiliary-model`（opencode-go-2 / deepseek-v4.1-flash / high）配置不变且档位仍受支持；账号页签归并正常。
4. 文档完整：`docs/PRD-1.3.0.md`（需求来源/设计/验证结果）、`CHANGELOG.md` 改动总账与新版本条目、`README.md`/`README.en.md` 更新并各自留痕、`locale/*.json` 更新、`package.json` 版本 `1.3.0`。
5. 发布：GitHub 提交/tag/Release（中英双语）；npm `stage publish` 后等老板 2FA 批准（不擅自完成）；awesome-dsh-plugin 的 en/zh 条目说明与 PR 检查跟进；本机 profile 升级等批准后按 `plugin_manager` 流程执行（需要重启时先请示）。

## 6. 确认记录

| 日期 | 内容 | 依据 |
|---|---|---|
| 2027-01-02 | 老板原话：「让它把这个支持进去，就是用户有几个套餐就更新几个套餐的模型，并且用复制的方式，不要每个都去试一下」 | 老板消息原文 |
| 2027-01-02 | 同日派活逐条写明：一次目录请求、主账号沿用主路由+extra、编号套餐四协议路由写全字段、保留路由头、保留 zen-free、不动默认/辅助模型配置、新增套餐/缺路由自动补齐或清晰提示、响应兼容、账号归并正常、测试/文档/真机验证/发版流程 | 同日需求消息 |

自行决定（非老板逐条确认，如有异议可调整）：目标版本号 `1.3.0`；`plans/created/warnings` 字段命名；新增路由的 displayName/headers/默认 baseURL 约定；按官方 `capabilities` 生成完整条目（仅 `off` 视为非推理并省略字段）；空协议组删除空路由的处理（DSH 校验所迫）。

## 7. 实施与验证结果

### 7.1 实现（2027-01-02）

- `index.js`
  - 新增 `PLAN_PROTOCOLS`（4 协议 → `api`/`suffix`/`label`/`baseURL`）、`PLAN_REF_PATTERN`。
  - 新增 `fullModelEntry()`（编号套餐/extras 通用完整条目；`input` 与 `reasoningEfforts` 克隆为独立对象，避免共享引用导致 YAML 锚点）；`extraModelEntry()` 复用。
  - `goModelReasoningEfforts()` 增加规范化：无 `off` 之外档位时返回 `undefined`（不写 DSH 会拒绝的仅 `off` 字典）。
  - 新增 `planProtocolGroups()`、`applyPlanModelLists()`：从一份 `goModels` 生成协议分组并复制到全部编号套餐；按 `apiKeyEnv` 识别路由；只换已有路由的 `models`；新增套餐/缺失协议自动补建 4 条路由；冲突不覆盖并记 `warnings`/`skipped`；空协议组删除空路由并记 `protocol-empty`；未知协议记 `protocol-unknown`；不支持的协议仅告警不动。
  - `refreshModels()` 在同一个 `editor.edit()` 回调中先完成既有主路由/extras/zen-free 逻辑，再应用编号套餐；结果新增 `plans/created/warnings`，保留旧字段；`__testing` 导出内部函数供零依赖测试使用。
- `client.js`：保存并展示 `plans/created/warnings`；`skipped` 显示 `plan` 前缀；中英文各新增 4 个文案键；保留旧摘要行。
- `test/refresh-models.test.mjs`：13 项测试；`package.json` 增加 `scripts.test` 并升 `1.3.0`。
- `README.md`、`README.en.md`、`CHANGELOG.md`、`locale/*.json`、本文件同步更新并各自留痕。

### 7.2 自动化测试（本地，mock 官方目录与 Config Editor）

`npm test`：**13/13 通过**；`node --check index.js`、`node --check client.js` 通过；`git diff --check` 通过。

测试覆盖：仅 `reasoningEfforts` 只有 `off` 的模型；单套餐旧行为（主路由/extras/zen-free 与主账号摘要不变）；3 套餐复制（同协议条目深相等、路由头与自定义字段保留、`toggle-only` 不含 `reasoningEfforts`、条目无 `api/baseURL` 传输字段）；新增第 4 套餐自动补 4 条路由并归并进 `_4` 账号；缺失一条协议路由自动补齐；补齐 id 被占用不覆盖且给出 `warnings` 与带 `plan` 的跳过项；下架单个模型；整个协议组为空时删除空路由；连续刷新幂等；内置目录收录后 extra 迁回主路由并清理 extra；主路由校验重试仍有效；无凭据 503 `key-missing`、无编辑器 503 `editor-unavailable` 且**不发起网络请求**；校验失败整次不写入（原子）；**任何套餐数量下官方 Go 目录请求数恒为 1，且 Authorization 只带主 key**；账号 provider 归并；中英文文案键一一对应且 `t()` 引用全部存在。

### 7.3 隔离真实环境验证（真实 DSH 0.4.0-rc.2 + 真实官方目录）

环境：临时 `DSH_HOME`（全新 web profile，仅装入本轮 `npm pack` 的 dsh-go-quota 1.3.0 与真实 profile 的 `llm-pi-ai` providers、`agent-default-model`、`auxiliary-model`）；临时 DSH 为 0.4.0-rc.2，**pi-ai 固定为 1.11.0**（与桌面 `app.asar` 内置版本一致；否则 npx 当日解析到 1.12.0，内置目录会认识全部 32 个模型，见 7.4）；临时 `.credentials.yaml` 只追加三把 OPENCODE_GO key 的 refs 行。全程不动真实 profile、真实已装插件及 `.tmp/go3-setup`；测试后临时目录（含临时凭据、tarball、pinned 依赖）已清理。

实测结果：

- `POST /api/dsh-usage/refresh-models` → **HTTP 200**（约 1.6 s），`ok:true`；`total: 32`、`added: []`、`removed: []`（本机三套餐已在 21:57 手工同步到同一官方目录，故本次为幂等零变更）、`zenFree: 11`、`extras` 两路：`opencode-go-extra-openai-completions → [kimi-k3.2-flash]`、`opencode-go-extra-openai-responses → [subq-savant-1.4, subq-savant-1.5]`；`plans`：`go-2` 与 `go-3` 各 `total: 32`，路由 `19/6/6/1`；`warnings: []`、`created: []`、`skipped: []`。
- 25/25 检查通过：
  - 主路由 `opencode-go` 恰好 29 个模型（内置 pi-ai 1.11.0 认识的官方 chat 模型），每条仅 `id/name/contextWindow/maxTokens`，名称与限额与官方一致；extra 3 个模型条目为完整字段，主路由 + extra = 官方 chat **32**。
  - `go-2`、`go-3` 四协议路由条数与官方快照一致（19/6/6/1），每条为官方目录按 `recommended_api` 推导的完整条目（`input`/`reasoningEfforts` 逐项一致）；两套餐同协议 `models` 深相等。
  - 所有既有路由的非 `models` 字段（`displayName/apiKeyEnv/api/baseURL/headers` 等）保留；`opencode-zen-free` 非 `models` 字段保留。
  - `agent-default-model`（opencode-go-3 / deepseek-v4.1-flash / reasoningEffort `max`）与 `auxiliary-model`（opencode-go-2 / deepseek-v4.1-flash / `high`）条目与刷新前完全一致；刷新后对应模型条目仍提供 `max`/`high`。
  - 刷新后的 profile YAML 无 `&a` 锚点、无别名；`--dump-config` 正常组合；`/api/dsh-usage/state` 仍返回 go/go-2/go-3 三账号，provider 归并数量各为 4（主账号含 2 条 extra + zen-free）。
  - 真实 profile 的 `cordis.patch.yml` 内容与验证前快照语义一致（未写入）；本机 DSH 端口 62162 仍响应。

### 7.4 说明与边界

- 另一次首次试跑使用 npx 当日解析到的 **pi-ai 1.12.0**（比桌面内置 1.11.0 新，已认识全部 32 个官方模型）。刷新按既有“内置目录认识的模型写主路由、extra 迁回并清理”规则得到 `total: 32, extras: []`。这不是故障，而是既有自动迁移逻辑随运行时内置目录版本变化；桌面 DSH 0.4.0-rc.2 内置 pi-ai 1.11.0（`app.asar` 实测认识 29/32）下为 29 + extra 3。二者都不是按套餐试探。
- 首次对编号套餐刷新会按官方 `capabilities` 规范化已有模型的 `reasoningEfforts`（实测相对 21:57 手工同步版本：deepseek-v4.1-flash 去掉 `off`，claude-haiku-5-5 补全 `low/medium/high`，qwen3.8-max 新增档位等）；默认/辅助模型档位验证仍有效。
- 旧 `reasoningEfforts` 中仅 `off` 或空对象的模型现在不写该字段，避免 DSH 0.4 校验拒绝；这类模型按非推理模型处理。
- 整个协议组为空时删除空协议路由（DSH 要求显式协议路由的 `models` 非空）；当前官方目录四协议均有模型，该分支由测试覆盖。
- 本机真实 profile 的刷新（把模型同步）将在插件升级后由老板在真实 DSH 中执行或经老板同意后执行；当前真实 profile 状态未变。

### 7.5 发布状态

- **GitHub**：功能/文档提交 `f1f4f0c`（`feat: 1.3.0 — refresh model list for every plan by copying one catalog`）已推送 `main`；tag `v1.3.0` → `f1f4f0c`；GitHub Release id `507741466`（<https://github.com/tanson515/dsh-usage/releases/tag/v1.3.0>）已创建，中英双语说明（源文件 `D:\DSH Workspace\release-notes\dsh-go-quota-v1.3.0.md`）。
- **npm 已发布（2027-01-02 23:11:59 +08）**：`npm stage publish --registry https://registry.npmjs.org`（npm 11.21.3；本机默认 registry 是 npmmirror，认证 token 位于 user config 的 npmjs scope）staged id `c83136ec-414d-4ce3-92ab-b619ebe5fcdc`；老板回复「过了」批准后已发布：`npm view dsh-go-quota dist-tags` → `{ latest: '1.3.0' }`，发布时刻 `2027-01-02T15:11:59.480Z`（23:11:59 +08），shasum `bbebdaf1c374909bf3ffee8ccc2d7f2c50c9a144`、gitHead `f1f4f0c1786b04f3e4620d7166ae28d06b38bd64`，与 staged 及 `npm pack --dry-run` 一致；`npm stage list dsh-go-quota` 已无 staged 项。从 registry 下载 `dsh-go-quota-1.3.0.tgz`（55291 bytes）校验：sha1 与 staged 一致，解包 11 个条目（CHANGELOG.md、LICENSE、README.en.md、README.md、client.js、cordis.patch.yml、icon.svg、index.js、locale/、package.json），`index.js`/`client.js`/`README.md`/`README.en.md`/`CHANGELOG.md`/`locale/zh.json`/`locale/en.json`/`package.json`/`cordis.patch.yml`/`icon.svg`/`LICENSE` 的 SHA-256 逐个与仓库一致。
- **插件商城**：仓库 `awesome-dsh-plugin/awesome-dsh-plugin` 的 fork 分支 `tanson515:update-dsh-usage-1.3.0`（commit `a16e113`，基于 upstream main `0584553`）只改 `data/plugins/tanson515__dsh-usage.yml` 的 `description.en` / `description.zh`（多套餐复制刷新、自动补齐、保留旧功能说明）；PR **#29154** 已创建（<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/29154>）。截至记录时 `Submission gate` 与 `check` 均 `success`，`mergeable=true` / `mergeable_state=clean`，PR 仍 open 等待维护者合并；合并后商城 `plugins.json` 与详情页描述才会更新（版本徽章缓存属市场侧刷新延迟）。
- **本机升级（完成）**：备份到 `D:\DSH Workspace\backup-dsh-go-quota-1.3.0-20270102`（`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`cordis.patch.yml`、`node_modules/.modules.yaml`、旧 package.json、刷新前 providers/defaults 快照与验收截图）；`plugin_manager remove_bundle dsh-go-quota` → `application: applied`；`install_bundle dsh-go-quota@1.3.0` → `application: applied`（热加载，**未重启 DSH**，无 warnings）；profile 依赖与安装目录均为 `1.3.0`，`index.js`/`client.js`/`README.md`/`CHANGELOG.md` 的 SHA-256 与仓库一致；Client Slots `settings.section` 的 `dsh-usage`（order 90）active。

### 7.6 真实桌面 profile 验收（2027-01-02 23:20）

- 在真实 DSH 窗口（`DeepSeek Harness`）点 设置 → 用量 → **「刷新模型清单」**：面板「刷新中…」结束后显示：
  - `模型清单已更新: 新增 +0, 移除 -0, 32`
  - `已按同一份官方目录同步各套餐: OpenCode Go 2 (模型 32, 新增 +0, 移除 -0); OpenCode Go 3 (模型 32, 新增 +0, 移除 -0)`
  - `不在当前 DSH 内置目录中的新模型已放入独立路由: OpenCode Go · extra (Chat Completions) → kimi-k3.2-flash; OpenCode Go · extra (Responses) → subq-savant-1.4, subq-savant-1.5`
  - 随后「刷新」完成，用量面板正常加载；已关闭设置弹窗恢复原窗口。截图存于 `D:\DSH Workspace\backup-dsh-go-quota-1.3.0-20270102\usage-refresh-result.png`。
- 刷新后读取真实 `cordis.patch.yml`（rewritten，无 YAML 锚点，头部注释与 dsh-ops 注释块保留）核对：
  - 主路由 `opencode-go` 29 条（仅 `id/name/contextWindow/maxTokens`）与 extras 3 条（completions：`kimi-k3.2-flash`；responses：`subq-savant-1.4`、`subq-savant-1.5`）合计 32；主路由与 extras 条目与刷新前完全一致；
  - go-2 / go-3 各 19/6/6/1，同协议条目深相等，且逐项等于官方目录按 `recommended_api` 推导的完整条目；全部非 models 字段（`displayName/apiKeyEnv/api/baseURL/headers`）保留；
  - 编号套餐已存在模型的唯一变化字段是 `reasoningEfforts`（按官方 `capabilities` 规范化，17 个模型，两个套餐一致）；`opencode-zen-free` 的 models 由 8 变为 11（既有 Zen 免费模型刷新逻辑），非 models 字段保留；
  - `agent-default-model` 与 `auxiliary-model` 刷新前后完全一致：前者为 `provider: opencode-go-3, model: deepseek-v4.1-flash`，`reasoningEffort: high`（23:17 备份快照时已是 `high`；今日早些时候该配置为 `max`，非本次刷新所改）；后者为 `provider: opencode-go-2, model: deepseek-v4.1-flash, reasoningEffort: high`；两者刷新后均在模型条目中仍受支持；
  - 所有 19 个非 `llm-pi-ai` 顶层条目（`agent-default-model`、`auxiliary-model`、`dsh-ops`、`mnemon` 等）刷新前后完全一致；真实 profile 大小 32630 bytes。
