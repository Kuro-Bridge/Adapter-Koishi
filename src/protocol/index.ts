/**
 * 协议依赖统一出口
 *
 * 从 `@kuro-bridge/protocol`（Protocol 协议 SSOT 的 npm 发布件）按需具名 re-export，
 * 符号名与包导出一致。仓内代码一律 `import ... from "../protocol/index.js"`
 * （或等价相对路径），禁止直探包内深层模块——协议升级只改这一处。
 *
 * golden 对表测试（`./golden.test.ts`）锁定包导出的 encodeFrame/schema 线格式，
 * 防上游发布件与本仓预期漂移。
 */

export type {
    AdvancementBody,
    BanBody,
    BindingsUpdatedBody,
    DeathBody,
    GameChatBody,
    HelloAckOkBody,
    JoinBody,
    KickBody,
    LeaveBody,
    PongBody,
    QueryKind,
    QueryResultBody,
    ServerStartBody,
    ServerStopBody,
    ServerSwitchBody,
    StatusBody,
    SystemBroadcastBody,
    WsCommandResultBody,
} from "@kuro-bridge/protocol";
export {
    advancementFrame,
    banFrame,
    bindingsUpdatedFrame,
    broadcastFrame,
    commandFrame,
    commandResultFrame,
    deathFrame,
    ERROR_CODES,
    encodeFrame,
    gameChatFrame,
    helloAckFrame,
    helloFrame,
    isProtocolVersionCompatible,
    joinFrame,
    KNOWN_CAPABILITIES,
    kickFrame,
    leaveFrame,
    PROTOCOL_NAME,
    PROTOCOL_VERSION,
    pingFrame,
    platformChatFrame,
    pongFrame,
    queryFrame,
    queryResultFrame,
    serverStartFrame,
    serverStopFrame,
    serverSwitchFrame,
    statusFrame,
    validateFixture,
    WS_INBOUND_TYPES,
    WS_OUTBOUND_TYPES,
    WS_SUBPROTOCOL,
    wireFrameSchema,
    wsOutboundFrame,
} from "@kuro-bridge/protocol";
