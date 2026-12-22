# dsh-go-quota 变更记录

日期为 Asia/Shanghai（UTC+8）。安装命令见 [README.md](README.md)。

## 改动总账

| 日期 | 版本 | 改动 | 原因 | 依据 |
|---|---|---|---|---|
| 2026-12-22 | 1.2.1 | 设置 → 用量 的后端路由迁到 DSH 宿主认证的 Connection Fetch 通道（`/api/dsh-usage/*`）；`engines.dsh >=0.2.3` | 原 `webServer.register('/dsh-usage/*')` 在旧宿主上无访问校验，市场条目需保留 HTTP 路由披露；接入宿主准入后移除披露 | 见下方 1.2.1 条目 |
| 2026-12-17 | 1.2.0 | 新增多账号切换；刷新模型清单时把 DSH 内置目录不认识的官方模型放到独立路由，兼容 DSH 0.3 | 旧逻辑在 DSH 0.3 上被整批校验拒绝导致刷新失败；多账号能力补齐文档与发布 | 见下方 1.2.0 条目 |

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
