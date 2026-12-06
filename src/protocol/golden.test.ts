/**
 * golden 帧对表测试 —— 锁定 `@kuro-bridge/protocol` 发布件的线格式
 *
 * 对表对象为包导出（协议 1.0.0）：常量逐字、encodeFrame 逐字节、schema 线格式
 * 双向（正形收窄为扁平消息、错形拒绝）。上游发布件若与预期漂移，此处立即红。
 */
import { describe, expect, it } from "vitest";

import {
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
    WS_INBOUND_TYPES,
    WS_OUTBOUND_TYPES,
    WS_SUBPROTOCOL,
    wsOutboundFrame,
} from "./index.js";

/** 固定 v4 形状 UUID（版本/变体位合法，通过 z.uuid()） */
const UUID = "00000000-0000-4000-8000-000000000000";

describe("协议常量对表（1.0.0）", () => {
    it("PROTOCOL_NAME / PROTOCOL_VERSION / WS_SUBPROTOCOL / KNOWN_CAPABILITIES / ERROR_CODES", () => {
        expect(PROTOCOL_NAME).toBe("kurobridge-ws");
        expect(PROTOCOL_VERSION).toBe("1.0.0");
        expect(WS_SUBPROTOCOL).toBe("kurobridge-ws.v1");
        expect(KNOWN_CAPABILITIES.COMMAND_STREAMING).toBe("command_streaming");
        expect(ERROR_CODES).toEqual({
            PROTOCOL_VERSION_MISMATCH: "PROTOCOL_VERSION_MISMATCH",
            AUTH_FAILED: "AUTH_FAILED",
            UNKNOWN_FRAME_TYPE: "UNKNOWN_FRAME_TYPE",
            INVALID_PARAMS: "INVALID_PARAMS",
            FORBIDDEN: "FORBIDDEN",
            TIMEOUT: "TIMEOUT",
            UNAVAILABLE: "UNAVAILABLE",
            INTERNAL_ERROR: "INTERNAL_ERROR",
        });
        expect(WS_INBOUND_TYPES).toHaveLength(5);
        expect(WS_OUTBOUND_TYPES).toHaveLength(17);
    });

    it("isProtocolVersionCompatible：主版本号相同即兼容", () => {
        expect(isProtocolVersionCompatible("1.0.0", "1.0.0")).toBe(true);
        expect(isProtocolVersionCompatible("1.2.3", "1.0.0")).toBe(true);
        expect(isProtocolVersionCompatible("0.5.0", "1.0.0")).toBe(false);
        expect(isProtocolVersionCompatible("2.0.0", "1.0.0")).toBe(false);
        expect(isProtocolVersionCompatible("garbage", "1.0.0")).toBe(false);
        expect(isProtocolVersionCompatible("1.0.0", "x.y.z")).toBe(false);
    });
});

describe("encodeFrame 线格式逐字节（扁平消息 → 单行 JSON 文本帧）", () => {
    it("事件帧：header 只有 type，无 id 字段", () => {
        const wire = encodeFrame({
            type: "chat",
            body: { channel: "967493177", sender: "alice", content: "你好" },
        });
        expect(wire).toBe(
            '{"header":{"type":"chat"},"body":{"channel":"967493177","sender":"alice","content":"你好"}}',
        );
    });

    it("请求帧：header 为 type+id（id 存在才产生字段）", () => {
        const wire = encodeFrame({ type: "ping", id: UUID, body: { timestamp: 1700000000 } });
        expect(wire).toBe(
            '{"header":{"type":"ping","id":"00000000-0000-4000-8000-000000000000"},"body":{"timestamp":1700000000}}',
        );
    });

    it("body 键序 = 传入对象插入序（服务端 golden 依赖此稳定性）", () => {
        const wire = encodeFrame({
            type: "hello",
            id: UUID,
            body: {
                peerId: "koishi",
                platform: "koishi",
                version: "0.2.1",
                protocolVersion: "1.0.0",
            },
        });
        expect(wire).toBe(
            '{"header":{"type":"hello","id":"00000000-0000-4000-8000-000000000000"},' +
                '"body":{"peerId":"koishi","platform":"koishi","version":"0.2.1","protocolVersion":"1.0.0"}}',
        );
    });
});

/** 线 JSON → schema.parse → 扁平消息（两段式解析第二段） */
function parseWire<T extends { parse: (input: unknown) => unknown }>(
    schema: T,
    wire: string,
): unknown {
    return schema.parse(JSON.parse(wire));
}

describe("Peer → Server 帧线格式", () => {
    it("hello：全字段（token/client/capabilities 可选）收窄为扁平请求", () => {
        const parsed = parseWire(
            helloFrame,
            encodeFrame({
                type: "hello",
                id: UUID,
                body: {
                    peerId: "koishi",
                    platform: "koishi",
                    version: "0.3.0",
                    protocolVersion: "1.0.0",
                    token: "secret",
                    client: "koishi-plugin-kurobridge/0.3.0",
                    capabilities: ["command_streaming"],
                },
            }),
        );
        expect(parsed).toEqual({
            type: "hello",
            id: UUID,
            body: {
                peerId: "koishi",
                platform: "koishi",
                version: "0.3.0",
                protocolVersion: "1.0.0",
                token: "secret",
                client: "koishi-plugin-kurobridge/0.3.0",
                capabilities: ["command_streaming"],
            },
        });
    });

    it("hello：token/client 缺省合法；空串与缺 peerId 拒绝", () => {
        const base = encodeFrame({
            type: "hello",
            id: UUID,
            body: {
                peerId: "koishi",
                platform: "koishi",
                version: "0.3.0",
                protocolVersion: "1.0.0",
            },
        });
        expect(parseWire(helloFrame, base)).toEqual({
            type: "hello",
            id: UUID,
            body: {
                peerId: "koishi",
                platform: "koishi",
                version: "0.3.0",
                protocolVersion: "1.0.0",
            },
        });
        expect(() =>
            parseWire(
                helloFrame,
                encodeFrame({
                    type: "hello",
                    id: UUID,
                    body: { platform: "koishi", version: "0.3.0", protocolVersion: "1.0.0" },
                }),
            ),
        ).toThrow();
        expect(() =>
            parseWire(
                helloFrame,
                encodeFrame({
                    type: "hello",
                    id: UUID,
                    body: {
                        peerId: "koishi",
                        platform: "koishi",
                        version: "0.3.0",
                        protocolVersion: "1.0.0",
                        token: "",
                    },
                }),
            ),
        ).toThrow();
    });

    it("hello：protocolVersion 非语义化三元组拒绝", () => {
        expect(() =>
            parseWire(
                helloFrame,
                encodeFrame({
                    type: "hello",
                    id: UUID,
                    body: { peerId: "k", platform: "k", version: "1", protocolVersion: "1.0" },
                }),
            ),
        ).toThrow();
    });

    it("chat（平台→游戏）：channel/sender/content", () => {
        const parsed = parseWire(
            platformChatFrame,
            encodeFrame({ type: "chat", body: { channel: "1", sender: "bob", content: "hi" } }),
        );
        expect(parsed).toEqual({
            type: "chat",
            body: { channel: "1", sender: "bob", content: "hi" },
        });
    });

    it("command：command + source{channel,userId}", () => {
        const parsed = parseWire(
            commandFrame,
            encodeFrame({
                type: "command",
                id: UUID,
                body: { command: "whitelist list", source: { channel: "1", userId: "42" } },
            }),
        );
        expect(parsed).toEqual({
            type: "command",
            id: UUID,
            body: { command: "whitelist list", source: { channel: "1", userId: "42" } },
        });
    });

    it("query：kind 三值字面量（status / bindings / players）", () => {
        for (const kind of ["status", "bindings", "players"] as const) {
            expect(
                parseWire(queryFrame, encodeFrame({ type: "query", id: UUID, body: { kind } })),
            ).toEqual({ type: "query", id: UUID, body: { kind } });
        }
        expect(() =>
            parseWire(
                queryFrame,
                encodeFrame({ type: "query", id: UUID, body: { kind: "other" } }),
            ),
        ).toThrow();
    });

    it("ping：timestamp 非负整数", () => {
        expect(
            parseWire(pingFrame, encodeFrame({ type: "ping", id: UUID, body: { timestamp: 0 } })),
        ).toEqual({ type: "ping", id: UUID, body: { timestamp: 0 } });
        expect(() =>
            parseWire(pingFrame, encodeFrame({ type: "ping", id: UUID, body: { timestamp: -1 } })),
        ).toThrow();
    });
});

describe("Server → Peer 帧线格式（1.0.0）", () => {
    it("hello_ack ok:true：serverId/version/protocolVersion/channelBindings/capabilities", () => {
        const parsed = parseWire(
            helloAckFrame,
            encodeFrame({
                type: "hello_ack",
                id: UUID,
                body: {
                    ok: true,
                    serverId: "paper-01",
                    version: "1.0.0",
                    protocolVersion: "1.0.0",
                    channelBindings: ["967493177"],
                    capabilities: ["command_streaming"],
                },
            }),
        );
        expect(parsed).toEqual({
            type: "hello_ack",
            id: UUID,
            body: {
                ok: true,
                serverId: "paper-01",
                version: "1.0.0",
                protocolVersion: "1.0.0",
                channelBindings: ["967493177"],
                capabilities: ["command_streaming"],
            },
        });
    });

    it("hello_ack ok:true：空绑定数组合法", () => {
        const parsed = parseWire(
            helloAckFrame,
            encodeFrame({
                type: "hello_ack",
                id: UUID,
                body: {
                    ok: true,
                    serverId: "s",
                    version: "1.0.0",
                    protocolVersion: "1.0.0",
                    channelBindings: [],
                },
            }),
        );
        expect(parsed).toMatchObject({ body: { ok: true, channelBindings: [] } });
    });

    it("hello_ack ok:false：统一 errorBodySchema（error 必填、code 可选，旧 reason 拒绝）", () => {
        const parsed = parseWire(
            helloAckFrame,
            encodeFrame({
                type: "hello_ack",
                id: UUID,
                body: { ok: false, error: "auth failed", code: "AUTH_FAILED" },
            }),
        );
        expect(parsed).toMatchObject({
            body: { ok: false, error: "auth failed", code: "AUTH_FAILED" },
        });
        expect(() =>
            parseWire(
                helloAckFrame,
                encodeFrame({
                    type: "hello_ack",
                    id: UUID,
                    body: { ok: false, reason: "auth failed" },
                }),
            ),
        ).toThrow();
    });

    it("pong：同 id 回 timestamp", () => {
        expect(
            parseWire(pongFrame, encodeFrame({ type: "pong", id: UUID, body: { timestamp: 7 } })),
        ).toEqual({ type: "pong", id: UUID, body: { timestamp: 7 } });
    });

    it("chat（游戏→平台）：playerName + 可选 playerUuid/事件信封", () => {
        const parsed = parseWire(
            gameChatFrame,
            encodeFrame({
                type: "chat",
                body: {
                    channel: "1",
                    playerName: "Steve",
                    playerUuid: UUID,
                    content: "gg",
                    serverId: "srv-1",
                    timestamp: 1760000000000,
                },
            }),
        );
        expect(parsed).toEqual({
            type: "chat",
            body: {
                channel: "1",
                playerName: "Steve",
                playerUuid: UUID,
                content: "gg",
                serverId: "srv-1",
                timestamp: 1760000000000,
            },
        });
    });

    it("join / leave：channel + playerName", () => {
        expect(
            parseWire(
                joinFrame,
                encodeFrame({ type: "join", body: { channel: "1", playerName: "Steve" } }),
            ),
        ).toEqual({ type: "join", body: { channel: "1", playerName: "Steve" } });
        expect(
            parseWire(
                leaveFrame,
                encodeFrame({ type: "leave", body: { channel: "1", playerName: "Steve" } }),
            ),
        ).toEqual({ type: "leave", body: { channel: "1", playerName: "Steve" } });
    });

    it("death：1.0.0 统一对齐为 playerName + message（旧 player 字段拒绝）", () => {
        const parsed = parseWire(
            deathFrame,
            encodeFrame({
                type: "death",
                body: { channel: "1", playerName: "Steve", message: "" },
            }),
        );
        expect(parsed).toEqual({
            type: "death",
            body: { channel: "1", playerName: "Steve", message: "" },
        });
        expect(() =>
            parseWire(
                deathFrame,
                encodeFrame({
                    type: "death",
                    body: { channel: "1", player: "Steve", message: "" },
                }),
            ),
        ).toThrow();
    });

    it("新增出站事件：advancement / kick / ban / broadcast / server_switch / server_start / server_stop", () => {
        expect(
            parseWire(
                advancementFrame,
                encodeFrame({
                    type: "advancement",
                    body: {
                        channel: "1",
                        playerName: "Steve",
                        advancementKey: "minecraft:story/mine_diamond",
                        title: "Diamonds!",
                        frameType: "task",
                    },
                }),
            ),
        ).toMatchObject({ type: "advancement", body: { title: "Diamonds!" } });
        expect(
            parseWire(
                kickFrame,
                encodeFrame({
                    type: "kick",
                    body: { channel: "1", playerName: "Steve", reason: "spam", operator: "Admin" },
                }),
            ),
        ).toMatchObject({ type: "kick", body: { reason: "spam" } });
        expect(
            parseWire(
                banFrame,
                encodeFrame({
                    type: "ban",
                    body: { channel: "1", playerName: "Steve", reason: "" },
                }),
            ),
        ).toMatchObject({ type: "ban", body: { reason: "" } });
        expect(
            parseWire(
                broadcastFrame,
                encodeFrame({
                    type: "broadcast",
                    body: { channel: "1", content: "TPS low", source: "monitor", level: "warn" },
                }),
            ),
        ).toMatchObject({ type: "broadcast", body: { content: "TPS low" } });
        expect(
            parseWire(
                serverSwitchFrame,
                encodeFrame({
                    type: "server_switch",
                    body: {
                        channel: "1",
                        playerName: "Steve",
                        fromServer: "lobby",
                        toServer: "survival",
                    },
                }),
            ),
        ).toMatchObject({
            type: "server_switch",
            body: { fromServer: "lobby", toServer: "survival" },
        });
        expect(
            parseWire(
                serverStartFrame,
                encodeFrame({ type: "server_start", body: { serverId: "s1" } }),
            ),
        ).toEqual({ type: "server_start", body: { serverId: "s1" } });
        expect(
            parseWire(
                serverStopFrame,
                encodeFrame({ type: "server_stop", body: { serverId: "s1" } }),
            ),
        ).toEqual({ type: "server_stop", body: { serverId: "s1" } });
    });

    it("status：无 channel（全服状态，支持可选 players）", () => {
        const parsed = parseWire(
            statusFrame,
            encodeFrame({
                type: "status",
                body: { tps: 19.95, onlinePlayers: 1, uptimeSeconds: 120, players: ["Steve"] },
            }),
        );
        expect(parsed).toEqual({
            type: "status",
            body: { tps: 19.95, onlinePlayers: 1, uptimeSeconds: 120, players: ["Steve"] },
        });
    });

    it("bindings_updated：全量列表（非增量）", () => {
        const parsed = parseWire(
            bindingsUpdatedFrame,
            encodeFrame({ type: "bindings_updated", body: { channelBindings: ["1", "2"] } }),
        );
        expect(parsed).toEqual({ type: "bindings_updated", body: { channelBindings: ["1", "2"] } });
    });

    it("command_result：单帧 / 分段流式 / 错误体（含可选 code）", () => {
        expect(
            parseWire(
                commandResultFrame,
                encodeFrame({
                    type: "command_result",
                    id: UUID,
                    body: { ok: false, error: "forbidden", code: "FORBIDDEN" },
                }),
            ),
        ).toMatchObject({ body: { ok: false, error: "forbidden", code: "FORBIDDEN" } });
        expect(
            parseWire(
                commandResultFrame,
                encodeFrame({ type: "command_result", id: UUID, body: { ok: true } }),
            ),
        ).toMatchObject({ body: { ok: true } });
        expect(
            parseWire(
                commandResultFrame,
                encodeFrame({
                    type: "command_result",
                    id: UUID,
                    body: {
                        ok: true,
                        output: ["line1"],
                        chunkIndex: 0,
                        totalChunks: 2,
                        isFinal: false,
                    },
                }),
            ),
        ).toMatchObject({
            body: { ok: true, output: ["line1"], chunkIndex: 0, totalChunks: 2, isFinal: false },
        });
        // 只传 chunkIndex 缺 isFinal 拒绝
        expect(() =>
            parseWire(
                commandResultFrame,
                encodeFrame({
                    type: "command_result",
                    id: UUID,
                    body: { ok: true, chunkIndex: 0 },
                }),
            ),
        ).toThrow();
    });

    it("query_result：1.0.0 按 kind 判别联合体强校验 data 形状", () => {
        expect(
            parseWire(
                queryResultFrame,
                encodeFrame({
                    type: "query_result",
                    id: UUID,
                    body: {
                        ok: true,
                        kind: "status",
                        data: { tps: 20, onlinePlayers: 1, uptimeSeconds: 60 },
                    },
                }),
            ),
        ).toMatchObject({
            body: {
                ok: true,
                kind: "status",
                data: { tps: 20, onlinePlayers: 1, uptimeSeconds: 60 },
            },
        });
        expect(
            parseWire(
                queryResultFrame,
                encodeFrame({
                    type: "query_result",
                    id: UUID,
                    body: { ok: true, kind: "bindings", data: ["1"] },
                }),
            ),
        ).toMatchObject({ body: { ok: true, kind: "bindings", data: ["1"] } });
        expect(
            parseWire(
                queryResultFrame,
                encodeFrame({
                    type: "query_result",
                    id: UUID,
                    body: { ok: true, kind: "players", data: ["Steve"] },
                }),
            ),
        ).toMatchObject({ body: { ok: true, kind: "players", data: ["Steve"] } });
        // 缺 kind 拒绝
        expect(() =>
            parseWire(
                queryResultFrame,
                encodeFrame({ type: "query_result", id: UUID, body: { ok: true, data: ["1"] } }),
            ),
        ).toThrow();
    });
});

describe("帧骨架约束（方向误用尽早暴露）", () => {
    it("事件帧携带 id → 拒绝", () => {
        expect(() =>
            parseWire(
                joinFrame,
                encodeFrame({ type: "join", id: UUID, body: { channel: "1", playerName: "S" } }),
            ),
        ).toThrow();
    });

    it("请求帧缺 id / id 非 UUID → 拒绝", () => {
        expect(() =>
            parseWire(pingFrame, '{"header":{"type":"ping"},"body":{"timestamp":1}}'),
        ).toThrow();
        expect(() =>
            parseWire(
                pingFrame,
                '{"header":{"type":"ping","id":"not-uuid"},"body":{"timestamp":1}}',
            ),
        ).toThrow();
    });

    it("帧 type 不匹配字面量 → 拒绝", () => {
        expect(() =>
            parseWire(
                joinFrame,
                '{"header":{"type":"leave"},"body":{"channel":"1","playerName":"S"}}',
            ),
        ).toThrow();
    });

    it("wsOutboundFrame：接受全部 17 类 Server → Peer 已知帧", () => {
        const samples = [
            `{"header":{"type":"hello_ack","id":"${UUID}"},"body":{"ok":true,"serverId":"s","version":"1.0.0","protocolVersion":"1.0.0","channelBindings":[]}}`,
            `{"header":{"type":"pong","id":"${UUID}"},"body":{"timestamp":1}}`,
            '{"header":{"type":"chat"},"body":{"channel":"1","playerName":"S","content":"c"}}',
            '{"header":{"type":"join"},"body":{"channel":"1","playerName":"S"}}',
            '{"header":{"type":"leave"},"body":{"channel":"1","playerName":"S"}}',
            '{"header":{"type":"death"},"body":{"channel":"1","playerName":"S","message":"m"}}',
            '{"header":{"type":"advancement"},"body":{"channel":"1","playerName":"S","advancementKey":"mc:a","title":"A"}}',
            '{"header":{"type":"kick"},"body":{"channel":"1","playerName":"S","reason":"r"}}',
            '{"header":{"type":"ban"},"body":{"channel":"1","playerName":"S","reason":"r"}}',
            '{"header":{"type":"broadcast"},"body":{"channel":"1","content":"hi"}}',
            '{"header":{"type":"server_switch"},"body":{"channel":"1","playerName":"S","fromServer":"a","toServer":"b"}}',
            '{"header":{"type":"status"},"body":{"tps":20,"onlinePlayers":0,"uptimeSeconds":1}}',
            '{"header":{"type":"server_start"},"body":{}}',
            '{"header":{"type":"server_stop"},"body":{}}',
            '{"header":{"type":"bindings_updated"},"body":{"channelBindings":[]}}',
            `{"header":{"type":"command_result","id":"${UUID}"},"body":{"ok":true}}`,
            `{"header":{"type":"query_result","id":"${UUID}"},"body":{"ok":true,"kind":"players","data":[]}}`,
        ];
        for (const wire of samples) {
            expect(() => wsOutboundFrame.parse(JSON.parse(wire))).not.toThrow();
        }
    });
});
