# dsh-go-quota

OpenCode Go 套餐用量面板，DeepSeek Harness（DSH）插件。在 **设置 → 用量** 里一次性看到：

- **OpenCode Go 官方额度**：滚动 5 小时 / 每周 / 每月三个窗口的已用百分比、重置时间、限流状态；
- **本地 token 统计**：未命中输入 / 输出 / 缓存读 / 缓存写、缓存命中率、会话数与按日用量；
- **模型用量与费用**：按模型聚合的请求数、token 和按官方单价估算的费用；
- **全部模型额度消耗**：每个模型的月额度、本周期已用、消耗占比；
- **一键刷新 Go 模型清单**：从官方 `/inference/go/v1/models` 拉取最新目录，经 Config Editor 热更新 `llm-pi-ai`；内置目录已认识的模型写入 `opencode-go`，DSH 0.3 尚未收录的新模型自动放到插件管理的独立路由（`opencode-go-extra-*`），等 DSH 更新后再次刷新会自动迁回并清理独立路由；无法确定协议的新模型会跳过并在面板提示，不再让整次刷新失败；
- **已下架模型不丢账**：本周期用过、但已从上游目录下架的模型会保留在额度卡里（标「已下架」），新计费周期开始后自动清退；
- **口径对账**：token 卡给出「本周期明细 / 周期外·未计入 / 全部历史」三档，保证 明细 + 周期外 = 全部；
- **多账号切换**：自动发现 `.credentials.yaml` 里的 `OPENCODE_GO_API_KEY`、`OPENCODE_GO_API_KEY_2`…，顶部标签切换账号分别查看套餐额度与模型用量；按 provider 的 `apiKeyEnv` 把同一账号的多条协议路由（例如 `opencode-go-2/-3/-4`）归并到一起；本地 token 卡为全部账号合计。每轮重读凭据，换 key 不用重启。

数据优先走本机会话缓存（`$DSH_HOME/storages/session_projcache` 与会话日志），官方额度接口最多缓存 30 秒；panel 只做只读展示，不上传任何数据。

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
- 在 `$DSH_HOME/.credentials.yaml` 中配置 `OPENCODE_GO_API_KEY`（OpenCode Go 订阅的 API key）。没有 key 时面板仍会打开，但只显示本地统计，官方额度区块会提示缺少 key。

## 面板说明

- 官方额度接口：`GET https://opencode.ai/zen/go/v1/usage`（Bearer key）；
- 模型目录：`GET https://opencode.ai/inference/go/v1/models`；
- 本地统计来源：`$DSH_HOME/storages/session_projcache/sessions/*.json` 与会话日志（zstd）；
- 费用按 Go 官方单价估算，不含时段倍率；仅供参考，以官方账单为准。
- 「全部模型额度消耗」只列 chat 类型模型；decision / embedding 路由不进入可选列表，也不占用额度卡；
- 多账号：模型用量表按账号拆分；本地 token 卡来自整会话汇总，不能按账号拆分，页面标注为「全部账号合计」；
- 独立路由：DSH 0.3 的 pi-ai 校验不接受内置目录不认识、且所在 provider 使用多种 API 协议的模型；官方目录新增的这类模型会先出现在 `opencode-go-extra-<协议>` 分组（如 `OpenCode Go · extra (Responses)`），不代表重复计费；
- 已下架模型的用量只统计本计费周期内的请求，新周期开始后自动清退，不跨周期保留；
- 订阅周期以官方 `monthly.resetsAt` 倒推一个月；官方额度接口不可用时，按本地自然月兜底并在页面标注。

## 更新记录

- **1.2.1**（2026-12-22）：设置 → 用量 的后端路由迁到 DSH 宿主认证的 Connection Fetch 通道（`/api/dsh-usage/*`，需要 DSH `>= 0.2.3`）；功能与展示不变。详见 [CHANGELOG.md](CHANGELOG.md)。
- **1.2.0**（2026-12-17）：新增多账号切换（按 `.credentials.yaml` 中的 `OPENCODE_GO_API_KEY` / `_2`… 分账号查看配额与模型用量，并按 `apiKeyEnv` 合并同一账号的多协议路由）；修复 DSH 0.3 上「刷新模型清单」被内置目录不认识的新模型整批拒绝的问题，这类模型改由插件管理的独立路由 `opencode-go-extra-*` 承载，DSH 内置目录更新后再次刷新会自动迁回，面板补充独立路由与跳过提示。详见 [CHANGELOG.md](CHANGELOG.md)。
- **1.1.0**：修复「刷新模型清单」报 `maxTokens expected number >= 1 but got 0`（上游目录混入 decision / embedding 模型，过滤非 chat 与非正 limit）；额度卡保留本周期已下架模型并标记「已下架」，新周期自动清退；token 卡新增「本周期明细 / 周期外 / 全部历史」恒等对账；官方额度接口不可用时按本地自然月兜底周期。
- **1.0.0**：首个版本。

## 开发

```sh
# 本地 link 安装（在 DSH profile 中）
dsh plugin add link:/path/to/this/repo
```

结构：

| 文件 | 作用 |
|---|---|
| `index.js` | Host 半边：提供 `/api/dsh-usage/state`、`/api/dsh-usage/refresh-models` 两个宿主认证 HTTP 接口 |
| `client.js` | Client 半边：注册设置页「用量」section，轮询 host 快照 |
| `cordis.patch.yml` | bundle manifest：向 loader 插入 `dsh-go-quota` 行 |
| `locale/*.json` | 中英文文案 |
| `CHANGELOG.md` | 版本变更记录（含问题根因、验证与兼容性说明） |

Host 半边只用 Node 内置模块，无第三方依赖；Client 半边从浏览器模块表取 React，不打包额外依赖。

## 免责声明

本插件由社区维护，与 OpenCode / Anomaly 官方无关；OpenCode Go 是其订阅服务，费用与额度以官方为准。插件只读取本机 DSH 数据与会话日志，不会上传。

## License

MIT © 2026 tanson515
