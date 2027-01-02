# dsh-go-quota

简体中文 | [English](README.en.md)

OpenCode Go 套餐用量面板，DeepSeek Harness（DSH）插件。在 **设置 → 用量** 里一次性看到：

- **OpenCode Go 官方额度**：滚动 5 小时 / 每周 / 每月三个窗口的已用百分比、重置时间、限流状态；
- **本地 token 统计**：未命中输入 / 输出 / 缓存读 / 缓存写、缓存命中率、会话数与按日用量（仅本机 DSH 会话，全部账号合计；不含其他 agent）；
- **官方 Console 模型用量**：按账号展示 OpenCode Console 官方用量导出（workspace 级，覆盖该账号下所有成员和 agent）的模型明细：月额度、官方费用、折算占比（官方费用 ÷ 该模型月额度）、请求数；按账号自己的计费周期（UTC 日近似）聚合，带合计行；
- **已下架 / 免费模型不丢账**：下架或没有当前月额度的模型照列官方费用并标「已下架」，不参与折算合计；免费模型标「免费」、费用 $0；
- **一键刷新 Go 模型清单（多套餐复制）**：从官方 `/inference/go/v1/models` **只取一次**目录、生成一份模型清单，经 Config Editor 热更新 `llm-pi-ai`，再**复制**到每个套餐的路由——不逐套餐请求、不逐模型试探。主账号保持 `opencode-go` 主路由 + 插件管理的 `opencode-go-extra-*`：内置目录认识的模型写入主路由，尚未收录的新模型放到独立路由，内置目录更新后再次刷新自动迁回并清理；编号套餐（`OPENCODE_GO_API_KEY_2`…）各有 4 条协议路由（Chat / Responses / Qwen / Gemini），按官方 `recommended_api` 分组写入同一份完整条目（`id/name/contextWindow/maxTokens/input/reasoningEfforts`），保留各路由原有 `displayName/api/baseURL/headers`。凭据里新增第 4、5…个套餐而 profile 还没有路由时自动补齐 4 条协议路由；某套餐缺协议路由也会自动补齐（目标 id 被占用时不覆盖，面板给出提示和跳过项）；无法确定协议的模型跳过并在面板提示；
- **口径对账**：本地 token 卡给出「本周期明细 / 周期外·未计入 / 全部历史」三档，保证 明细 + 周期外 = 全部；
- **多账号切换**：自动发现 `.credentials.yaml` 里的 `OPENCODE_GO_API_KEY`、`OPENCODE_GO_API_KEY_2`…，顶部标签切换账号分别查看套餐额度与模型用量；按 provider 的 `apiKeyEnv` 把同一账号的多条协议路由（例如 `opencode-go-2/-3/-4`）归并到一起；「刷新模型清单」同样按套餐同步每个编号套餐的模型路由，新增路由自动归到对应账号；本地 token 卡为全部账号合计。每轮重读凭据，换 key 不用重启。

数据来自本机会话缓存（`$DSH_HOME/storages/session_projcache` 与会话日志）和 OpenCode 官方接口：官方额度最多缓存 30 秒，官方 Console 用量每账号缓存 5 分钟（手动刷新强制重拉）；panel 只做只读展示，不上传任何本机数据。

## 安装

从插件市场（Discover）安装：

```sh
dsh plugin add dsh-go-quota
```

或在本仓库目录里：

```sh
dsh plugin add github:tanson515/dsh-usage
```

安装后重启/刷新 DSH，在 **设置 → 用量** 打开面板（不需要重启 Host，热加载生效）。

## 前提条件

- DSH 运行时 `>= 0.2.3`（设置页路由走宿主认证的 Connection Fetch `/api` 通道）；
- 在 `$DSH_HOME/.credentials.yaml` 中配置 `OPENCODE_GO_API_KEY`（OpenCode Go 订阅的 API key；可选 `_2`/`_3`… 多账号）。没有 key 时面板仍会打开，但只显示本地统计，官方额度区块会提示缺少 key。
- **key 需要 `usage:read` 权限**：「官方 Console 模型用量」卡调用 `usage/export` 接口，缺少这个 scope 时该卡会显示 403 指引。启用方法（不用新建/替换 key）：OpenCode Console → **API → 服务账号** → 对应账号 → 页面下方「登录方式」→ 该 key 右侧 `…` → **编辑…** → 权限选 **自定义** → 保留「模型：可调用」，在「工作区管理 → 用量」选 **只读** → **保存**。注意不要选预设「只读」（会失去调用模型的能力）。

## 面板说明

- 官方额度接口：`GET https://opencode.ai/zen/go/v1/usage`（Bearer key）；
- 官方 Console 模型用量：`GET https://opencode.ai/console/api/v2/usage/export?range=90d`（Bearer key，需 `usage:read`）。官方 CSV 按 **UTC 日**聚合 workspace 的所有成员/服务账号；只统计 `provider === "opencode-go"`，用该账号 `monthly.resetsAt` 倒推一个月取起始 UTC 日、过滤 `day >= 起始日`，因此**周期首日 00:00–重置时刻的上一周期用量会计入，是近似口径**（实测 go-2 与官方 meter 差约 0.02pp；go 因重置在 04:47Z 差约 1.8pp）。官方月度额度仍以顶部额度卡/官方接口为准；
- 模型目录：`GET https://opencode.ai/inference/go/v1/models`（月额度取 `go.monthly_usage.go`）；
- 本地统计来源：`$DSH_HOME/storages/session_projcache/sessions/*.json` 与会话日志（zstd）；本地 token 卡只含本机 DSH、全部账号合计，不含其他 agent；
- 官方费用取 Console 导出的 `cost_micro_cents` / `cost_usd` 累加（workspace 全部成员与服务账号、含官方倍率）；「折算占比」= 官方费用 ÷ 该模型月额度，合计为各模型折算占比之和，与顶部官方月额度口径基本一致但可能差 1–2pp（见上条）；
- 缓存：官方额度最多 30 秒；官方 Console 用量每账号 5 分钟；点「刷新」会带 `?refresh=1` 强制重拉；失败时若同周期有上次成功数据则保留并显示 stale 提示，否则显示错误；403/缺 scope 会给出补权限指引；
- 多账号：每个账号各自计费周期（如 go 每月 19 日 04:47Z、go-2 每月 24 日 05:14Z）；官方 Console 表按账号展示，本地 token 卡不能按账号拆分，页面标注为「全部账号合计」；
- 免费模型（月额度为空）显示官方费用 $0、折算「—」，不占额度；已下架模型保留官方费用但不参与折算合计；模型表只列本周期有请求的 Go 模型，非 Go provider（`opencode`）不计入 Go 额度表；
- 独立路由：DSH 0.3 的 pi-ai 校验不接受内置目录不认识、且所在 provider 使用多种 API 协议的模型；官方目录新增的这类模型会先出现在 `opencode-go-extra-<协议>` 分组（如 `OpenCode Go · extra (Responses)`），不代表重复计费；
- 多套餐刷新：每次刷新只用主 key（没有主 key 时用排序第一的编号 key）请求一次官方 Go 目录，其他套餐不发目录请求、不做模型调用；编号套餐的完整条目由这同一份官方清单按 `recommended_api` 分组复制而来，所以同协议下各套餐的 `models` 完全一致（只有路由自身的 `apiKeyEnv`、provider id、`displayName/api/baseURL/headers` 不同）。新增路由的默认 `displayName` 为 `OpenCode Go N · Chat/Responses/Qwen/Gemini`，`x-opencode-session` 为 `dsh-opencode-go-N`（带协议后缀）；`anthropic-messages` 路由的 `baseURL` 沿用 pi-ai 约定 `https://opencode.ai/inference/go/anthropic`（不带 `/v1`，与官方目录的 `base_url` 不同）；
- 编号套餐的条目按官方目录 `capabilities` 写全；DSH 不接受只声明 `off` 一档的 `reasoningEfforts`，这类模型按非推理模型处理（省略该字段）。首次刷新可能把已存在模型的 `reasoningEfforts` 规范化成官方档位（与旧手工同步的档位可能略有差异）；`agent-default-model` / `auxiliary-model` 等配置不动，已验证默认 `deepseek-v4.1-flash` 仍支持 `max`/`high`；
- 一个套餐的整个协议分组都从官方目录消失时，为满足 DSH「显式协议路由的 `models` 必须非空」的校验，该协议路由会被移除并在面板「提示」中列出；通常只有单个模型下架时只从对应路由移除该模型；
- 订阅周期以官方 `monthly.resetsAt` 倒推一个月；官方额度接口不可用时，本地 token 卡按本地自然月兜底，官方 Console 卡显示官方近 30 天并在页面标注。

## 更新记录

- **1.3.0**（2027-01-02）：「刷新模型清单」支持多套餐：一次取官方目录、复制到所有套餐的协议路由（主账号 29 + extra 3 的机制不变，编号套餐 4 条协议路由写全字段）；新增套餐/缺失路由自动补齐、冲突或未知协议明确提示；响应新增 `plans/created/warnings`，面板逐套餐显示同步结果；新增 13 项自动化测试。详见 [CHANGELOG.md](CHANGELOG.md) 与 [docs/PRD-1.3.0.md](docs/PRD-1.3.0.md)。
- **1.2.2**（2026-12-26）：模型维度改用 OpenCode Console 官方用量导出（workspace 级，覆盖所有 agent），去掉本地估算费用展示；按账号各自的计费周期（UTC 日近似）聚合，带官方费用、折算占比与合计行；修复旧 `summarizeModelRows` 同一模型多路由时后写覆盖前写的汇总 bug；payload 新增 `consoleUsage`。详见 [CHANGELOG.md](CHANGELOG.md)。
- **1.2.1**（2026-12-22）：设置 → 用量 的后端路由迁到 DSH 宿主认证的 Connection Fetch 通道（`/api/dsh-usage/*`，需要 DSH `>= 0.2.3`）；功能与展示不变。详见 [CHANGELOG.md](CHANGELOG.md)。
- **1.2.0**（2026-12-17）：新增多账号切换（按 `.credentials.yaml` 中的 `OPENCODE_GO_API_KEY` / `_2`… 分账号查看配额与模型用量，并按 `apiKeyEnv` 合并同一账号的多协议路由）；修复 DSH 0.3 上「刷新模型清单」被内置目录不认识的新模型整批拒绝的问题，这类模型改由插件管理的独立路由 `opencode-go-extra-*` 承载，DSH 内置目录更新后再次刷新会自动迁回，面板补充独立路由与跳过提示。详见 [CHANGELOG.md](CHANGELOG.md)。
- **1.1.0**：修复「刷新模型清单」报 `maxTokens expected number >= 1 but got 0`（上游目录混入 decision / embedding 模型，过滤非 chat 与非正 limit）；额度卡保留本周期已下架模型并标记「已下架」，新周期自动清退；token 卡新增「本周期明细 / 周期外 / 全部历史」恒等对账；官方额度接口不可用时按本地自然月兜底周期。
- **1.0.0**：首个版本。

## 开发

```sh
# 本地 link 安装（在 DSH profile 中）
dsh plugin add link:/path/to/this/repo
npm test   # 零依赖的 Node 内置测试：mock 官方目录与 Config Editor，不发起真实套餐调用
```

结构：

| 文件 | 作用 |
|---|---|
| `index.js` | Host 半边：提供 `/api/dsh-usage/state`、`/api/dsh-usage/refresh-models` 两个宿主认证 HTTP 接口 |
| `client.js` | Client 半边：注册设置页「用量」section，轮询 host 快照 |
| `cordis.patch.yml` | bundle manifest：向 loader 插入 `dsh-go-quota` 行 |
| `locale/*.json` | 中英文文案 |
| `CHANGELOG.md` | 版本变更记录（含问题根因、验证与兼容性说明） |
| `docs/PRD.md` | 1.2.2 需求确认单与官方 Console 用量口径/验收记录 |
| `docs/PRD-1.3.0.md` | 1.3.0 需求确认单与多套餐复制刷新设计/验收记录 |
| `test/refresh-models.test.mjs` | 1.3.0 刷新模型清单测试（单次目录请求、套餐复制、补齐/冲突/下架/回迁、原子性、文案键） |

Host 半边只用 Node 内置模块，无第三方依赖；Client 半边从浏览器模块表取 React，不打包额外依赖。

## 免责声明

本插件由社区维护，与 OpenCode / Anomaly 官方无关；OpenCode Go 是其订阅服务，费用与额度以官方为准。插件在本机读取 DSH 数据与会话日志，并用本机 `.credentials.yaml` 中的 key 向 OpenCode 官方接口只读查询额度与用量，不向任何第三方上传本机数据。

## License

MIT © 2026 tanson515

## 文档变更记录

- 2027-01-02：更新 1.3.0——「一键刷新 Go 模型清单」支持多套餐复制；补充面板说明（单次目录请求、路由补齐/冲突、`reasoningEfforts` 规范化、空协议组处理）、更新记录、测试命令与结构表。依据：老板 2027-01-02 原话「让它把这个支持进去，就是用户有几个套餐就更新几个套餐的模型，并且用复制的方式，不要每个都去试一下」及同日派活；设计与实测见 [docs/PRD-1.3.0.md](docs/PRD-1.3.0.md)、[CHANGELOG.md](CHANGELOG.md) 1.3.0。
- 2026-12-26：新增完整英文版 [README.en.md](README.en.md) 与顶部语言切换；GitHub Release v1.2.2 发布说明与仓库简介同步改为中英双语。功能与已发布 npm 包（1.2.2）不变。依据：老板 2026-12-26「github上需要写中英文双版面的说明」。
