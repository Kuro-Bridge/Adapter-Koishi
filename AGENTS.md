# koishi-plugin-kurobridge 工程指南

> **上下文省流铁律（必读）**：
> 1. **按需读文档**：严禁开局通读 `docs/`。只按文末「文档地图」读当前改动涉及的那一篇。
> 2. **禁止全量刷屏**：日常验证优先针对单个测试文件，使用 `bunx vitest run <file> --reporter=dot`；构建走 `bun run build:quiet`；`bun run gate` 已串联 `check`、`check:fallow`、`test` 与静默构建，勿重复调用 `bun run lint`、`bun run typecheck` 或裸 `bun run build`。
> 3. **不读生成物**：严禁通读 `lib/`、`node_modules/`、`.fallow/`；源码与契约以 `src/`、`package.json` 及 `@kuro-bridge/protocol` 公开类型为准。

## 项目概览

`koishi-plugin-kurobridge`（仓名 `Adapter-Koishi`）是 `kurobridge-ws` 的官方 Koishi v4 参考对端插件。插件以 WebSocket 客户端主动连入 MC 侧服务端（`Omni` / `PureJE`），基于 `@kuro-bridge/protocol`（`Protocol` 仓）实现群聊与游戏双向消息互通、群指令转发、游戏事件渲染广播及服务端生命周期通知。

技术栈：宿主工作区 `external/` 成员（包管理器一律 Bun，依赖由工作区根提升提供，仓内无需单独 install）+ TypeScript 7（ESM / NodeNext）+ tsdown（输出 CJS 产物 `lib/index.cjs`）+ Biome + Fallow + Vitest + Changesets。

## 硬性约束

1. **全程简体中文、零 Emoji**：回复、代码注释、提交信息与文档一律使用简体中文，严禁 Emoji；只写现行机制，禁止写入版本号、哈希、测试条数或日期化的施工流水账。
2. **五层单向依赖**：`src/index.ts`（装配层，全仓唯一允许 import `koishi` 的源文件）→ `src/adapter.ts`（平台无关核心）→ `src/connection.ts` / `src/translate.ts` → `src/protocol/index.ts`（协议单点出口）。严禁越层或反向依赖（由 `.fallowrc.jsonc` `boundaries` 强制检查）。
3. **协议单一来源**：仓内消费 `@kuro-bridge/protocol` 一律经 `src/protocol/index.ts` 按需具名 re-export，禁止直探包内深层路径或本地复制协议定义。
4. **发布形态与产物边界**：`tsdown.config.ts` 保持 `deps.bundle: false`，产物固定为 `lib/index.cjs` 与 `lib/index.d.ts`；`package.json` 的 `files` 仅包含 `lib`（不包含 `src`）。
5. **死代码与配置豁免纪律**：禁止引入未使用的导出、方法、依赖或重复代码块；`.fallowrc.jsonc` 仅在确属框架契约或非生产脚本边界时精确配置并写明根因，严禁放宽阈值。
6. **发布红线**：一切发布走 `.github/workflows/release.yml`（npm OIDC 可信发布 + `release` environment 审批），严禁本地执行 `npm publish`。

## 代码风格

- **Biome（覆盖 `src/`）**：4 空格缩进、行宽 100、双引号、尾逗号 `all`、LF 换行、自动整理 import；`noFloatingPromises` 为 error，异步调用必须 `await` 或显式 `void` / `.catch`。
- **TypeScript strict 约束**：启用 `noUncheckedIndexedAccess`、`noPropertyAccessFromIndexSignature`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax`（类型导入一律 `import type`）、`erasableSyntaxOnly`（禁止 `enum` 与构造器参数属性，用 `const` 对象或字面量联合类型替代）。
- **模块导入**：源码为 ESM + NodeNext，相对导入带 `.js` 后缀（测试文件内引用 `.ts` 亦可被 Vitest 解析）。
- **可选属性与 barrel 最小化**：`exactOptionalPropertyTypes` 下用条件展开 `...(x === undefined ? {} : { x })` 传递可选字段；`src/protocol/index.ts` 仅 re-export 仓内有实际消费者的符号，避免死导出。

## 工作流与门禁

### 常用命令

```bash
bun run check                            # biome check + tsc --noEmit
bun run fix                              # biome 自动修复 + 类型检查
bun run check:fallow                     # dead-code + dupes + architecture 静态审计
bunx vitest run <file> --reporter=dot    # 日常单文件精确测试
bun run test                             # vitest 全量（--reporter=agent --silent=passed-only）
bun run build:quiet                      # tsdown 静默构建（仅输出错误）
bun run gate                             # 全量门禁：check + check:fallow + test + build:quiet（与 CI 同构）
bun run verify:release                   # 发布件清单与契约校验（需先 build）
```

### Changesets 与提交规范

- **Changesets**：改动发布包运行时行为或公开配置时，随提交在 `.changeset/` 手写条目（0.x 阶段：破坏性变更用 `minor`，修复用 `patch`）；纯工程治理（`chore` / `docs` / `ci`）无需写 `.changeset/`。
  ```md
  ---
  "koishi-plugin-kurobridge": patch
  ---

  fix: 简明说明改动内容
  ```
- **发版路径**：通过 `bun run release`（`changeset version` + `bun run gate` + `bun run verify:release`）或 `bunx changeset version` 消费 `.changeset/` 条目后提交推送 `main`，再于 GitHub Actions 审批 `release` environment；仅新增条目不 bump 版本号不会触发发布。
- **提交流程**：门禁全绿后小步提交，使用简体中文提交说明（`feat:` / `fix:` / `docs:` / `chore:` / `ci:`）。

## 文档地图

| 改动 / 问题 | 先读 |
| :--- | :--- |
| 文档索引与全仓约定 | [docs/README.md](docs/README.md) |
| 生态定位、五层架构、数据链路与关键裁决 | [docs/architecture/overview.md](docs/architecture/overview.md) |
| `@kuro-bridge/protocol` 单点出口与 golden 契约 | [docs/architecture/protocol.md](docs/architecture/protocol.md) |
| WS 客户端状态机、握手、心跳与退避重连 | [docs/architecture/connection.md](docs/architecture/connection.md) |
| 元素树降级、模板渲染、色码剥离与截断 | [docs/architecture/translation.md](docs/architecture/translation.md) |
| 绑定镜像、入站过滤链、命令流式重组与查询关联 | [docs/architecture/adapter.md](docs/architecture/adapter.md) |
| Koishi 装配、Schema 配置与广播路由 | [docs/architecture/assembly.md](docs/architecture/assembly.md) |
| 假服务端、测试桩与测试体系 | [docs/development/testing.md](docs/development/testing.md) |
| 工作区、门禁脚本、构建产物与已知坑 | [docs/development/workflow.md](docs/development/workflow.md) |
| OIDC 可信发布流水线、仓库设置与排障 | [docs/development/release.md](docs/development/release.md) |
