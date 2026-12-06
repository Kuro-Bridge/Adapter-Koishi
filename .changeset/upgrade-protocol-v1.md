---
"koishi-plugin-kurobridge": minor
---

feat: 升级 `@kuro-bridge/protocol` 至 1.0.0 协议

- 升级协议版本至 `1.0.0`（与 `0.x` 主版本隔离），适配 `hello_ack` 结构化错误体（`error` + 可选 `code`）、`death.playerName` 字段统一与 `query_result` 按 `kind` 判别联合体。
- 支持握手能力协商（`capabilities` 交集协商），默认宣告并实现 `command_streaming` 分段流式命令输出重组状态机（含重复分片忽略、乱序/总数突变/中途错误中止、流间空闲超时与单流缓冲上限保护）。
- 支持 1.0.0 新增出站事件渲染与回调：`advancement` / `kick` / `ban` / `broadcast` / `server_switch`（含对应配置模板）与 `server_start` / `server_stop` 生命周期事件，以及 `query("players")` 查询。
- 未知请求帧回执补全 `ERROR_CODES.UNKNOWN_FRAME_TYPE` 错误码，规范化 `hello.token`/`client` 空串省略与 `capabilities` 去重。
