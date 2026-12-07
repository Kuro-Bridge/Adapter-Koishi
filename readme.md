<div align="center">
<h1 id="kurobridge-adapter-koishi">
  <img src=".github/assets/wordmark.svg" alt="KuroBridge Adapter-Koishi" width="1000">
</h1>
<p>
  <a href="https://github.com/Kuro-Bridge/Adapter-Koishi/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Kuro-Bridge/Adapter-Koishi/ci.yml?style=flat-square&label=CI" alt="CI"></a>&emsp;
  <a href="https://www.npmjs.com/package/koishi-plugin-kurobridge"><img src="https://img.shields.io/npm/v/koishi-plugin-kurobridge?style=flat-square&label=npm" alt="npm"></a>&emsp;
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License"></a>
</p>
</div>

**KuroBridge Adapter-Koishi**（`koishi-plugin-kurobridge`）是 KuroBridge 的官方 Koishi v4 聊天对端，以 WebSocket 客户端连入 MC 侧 `kurobridge-ws` 服务端，实现群聊与游戏双向互通、群指令转发及进服/退服/死亡广播，协议契约消费自 [Protocol](https://github.com/Kuro-Bridge/Protocol)（`@kuro-bridge/protocol`）。

---

## 部署与配置

- **安装**：在 Koishi 插件市场搜索 `kurobridge`，或执行 `npm i koishi-plugin-kurobridge`（需 Koishi `^4.18`）。
- **对接**：在 MC 侧服务端（[Omni](https://github.com/Kuro-Bridge/Omni) / [PureJE](https://github.com/Kuro-Bridge/PureJE)）启用 WS 服务并配置 `token` 与 `channels` 绑定；Koishi 侧填入 `url` 与一致的 `token` 即可互通（跨公网建议经反代 TLS 终结 `wss://` 或 WireGuard）。
- **原则**：单实例仅连接同一服务端一次，绑定表（`channels`）与管理员（`admins`）均由 MC 侧配置决定。



| 配置项 | 缺省 | 说明 |
| :--- | :--- | :--- |
| `url` | **必填** | KuroBridge 服务端地址（`ws://` / `wss://`） |
| `token` | `""` | 鉴权 token，服务端非空时须一致（否则 close 1008 且不重连） |
| `name` | `"koishi"` | 对端实例标识（`hello.peerId`） |
| `commandPrefix` | `"/"` | 触发服务器命令的前缀 |
| `pingIntervalMs` | `15000` | 应用层心跳间隔（ms，须显著小于服务端 30s 空闲阈值） |
| `stripColorCodes` | `true` | 剥离 MC `§` 颜色代码 |
| `maxMessageLength` | `1500` | 出站文本上限（UTF-16 码元，超长截断） |
| `*Template` | — | `chatTemplate` / `joinTemplate` / `leaveTemplate` / `deathTemplate` / `advancementTemplate` / `kickTemplate` / `banTemplate` / `broadcastTemplate` / `serverSwitchTemplate` |

---

## 文档

完整文档路由见 [文档索引](./docs/README.md)：

- **架构与模块**：[架构总览](./docs/architecture/overview.md) · [协议出口](./docs/architecture/protocol.md) · [WS 连接](./docs/architecture/connection.md) · [消息翻译](./docs/architecture/translation.md) · [核心适配](./docs/architecture/adapter.md) · [Koishi 装配](./docs/architecture/assembly.md)
- **开发与发布**：[测试体系](./docs/development/testing.md) · [开发工作流](./docs/development/workflow.md) · [发版指南](./docs/development/release.md) · [工程指南](./AGENTS.md) · [变更日志](./CHANGELOG.md)

---

## English

**KuroBridge Adapter-Koishi** (`koishi-plugin-kurobridge`) is the official Koishi v4 peer for KuroBridge. It connects as a WebSocket client to a Minecraft-side `kurobridge-ws` server ([Omni](https://github.com/Kuro-Bridge/Omni) / [PureJE](https://github.com/Kuro-Bridge/PureJE)), bridging chat, server commands, and player lifecycle events using contracts from `@kuro-bridge/protocol` ([Protocol](https://github.com/Kuro-Bridge/Protocol)).

- **Install**: `npm i koishi-plugin-kurobridge` (or search `kurobridge` in the Koishi marketplace).
- **Check & Build**: `bun run gate` (biome + tsc + fallow + vitest + tsdown).
- **Documentation**: Maintained in Chinese; see [docs/README.md](./docs/README.md).

*MIT License ([LICENSE](./LICENSE)).*
