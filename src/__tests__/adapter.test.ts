/**
 * adapter.test.ts：KurobridgeAdapter 假服务端全链路单测。
 *
 * 覆盖：入站过滤链（绑定/空文本/命令分流/空命令忽略）、command_result 三态渲染、
 * 服务端四事件模板渲染 + § 剥离 + 截断、bindings 热更、query 往返、status 透传、
 * forwardCommand 不做绑定过滤。
 */
import { afterAll, describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import type { GameEventType } from "../adapter.ts";
import { KurobridgeAdapter } from "../adapter.ts";
import {
    type FakeKurobridgeServer,
    type FakeServerFrame,
    startFakeKurobridgeServer,
    waitFor,
} from "../test-support.ts";
import { DEFAULT_TEMPLATES, type RenderOptions } from "../translate.ts";

/** 测试快参数（抖动归零保确定性）。 */
const FAST = {
    pingIntervalMs: 30,
    helloTimeoutMs: 1000,
    retryBaseDelayMs: 20,
    retryMaxDelayMs: 60,
    retryJitter: 0,
    queryTimeoutMs: 500,
} as const;

/** 捕获回调的适配器工厂。 */
function makeAdapter(
    url: string,
    overrides?: {
        commandPrefix?: string;
        commandTimeoutMs?: number;
        commandStreamIdleTimeoutMs?: number;
        queryTimeoutMs?: number;
        render?: Partial<RenderOptions>;
    },
): {
    adapter: KurobridgeAdapter;
    events: { type: GameEventType; rendered: string; channel: string }[];
    statuses: unknown[];
    serverStarts: unknown[];
    serverStops: unknown[];
    logs: string[];
} {
    const events: { type: GameEventType; rendered: string; channel: string }[] = [];
    const statuses: unknown[] = [];
    const serverStarts: unknown[] = [];
    const serverStops: unknown[] = [];
    const logs: string[] = [];
    const render: RenderOptions = {
        chatTemplate: DEFAULT_TEMPLATES.chat,
        joinTemplate: DEFAULT_TEMPLATES.join,
        leaveTemplate: DEFAULT_TEMPLATES.leave,
        deathTemplate: DEFAULT_TEMPLATES.death,
        stripColorCodes: true,
        maxMessageLength: 1500,
        ...overrides?.render,
    };
    const adapter = new KurobridgeAdapter({
        url,
        hello: {
            peerId: "koishi",
            platform: "koishi",
            version: "0.3.0",
            protocolVersion: "1.0.0",
            client: "koishi-plugin-kurobridge/0.3.0",
        },
        commandPrefix: overrides?.commandPrefix ?? "/",
        render,
        ...FAST,
        ...(overrides?.commandTimeoutMs === undefined
            ? {}
            : { commandTimeoutMs: overrides.commandTimeoutMs }),
        ...(overrides?.commandStreamIdleTimeoutMs === undefined
            ? {}
            : { commandStreamIdleTimeoutMs: overrides.commandStreamIdleTimeoutMs }),
        ...(overrides?.queryTimeoutMs === undefined
            ? {}
            : { queryTimeoutMs: overrides.queryTimeoutMs }),
        callbacks: {
            onLog: (_level, msg) => logs.push(msg),
            onGameEvent: (type, rendered, channel) => events.push({ type, rendered, channel }),
            onStatus: (status) => statuses.push(status),
            onServerStart: (body) => serverStarts.push(body),
            onServerStop: (body) => serverStops.push(body),
        },
    });
    return { adapter, events, statuses, serverStarts, serverStops, logs };
}

/** 服务端自动应答 hello（ok + 绑定快照）。 */
function autoAck(server: FakeKurobridgeServer, bindings: string[]): void {
    server.onClientFrame = (frame, conn) => {
        if (frame.header.type === "hello" && frame.header.id !== undefined) {
            server.send(conn, {
                type: "hello_ack",
                id: frame.header.id,
                body: {
                    ok: true,
                    serverId: "fake-server",
                    version: "1.0.0",
                    protocolVersion: "1.0.0",
                    channelBindings: bindings,
                    capabilities: ["command_streaming"],
                },
            });
        }
    };
}

/** 服务端应答 command → command_result（可注入 body）。 */
function answerCommands(server: FakeKurobridgeServer, body: (id: string) => unknown): void {
    const prev = server.onClientFrame;
    server.onClientFrame = (frame: FakeServerFrame, conn: WebSocket) => {
        prev(frame, conn);
        if (frame.header.type === "command" && frame.header.id !== undefined) {
            server.send(conn, {
                type: "command_result",
                id: frame.header.id,
                body: body(frame.header.id),
            });
        }
    };
}

/** 服务端应答 query → query_result（按 kind 返回对应判别联合体）。 */
function answerQueries(server: FakeKurobridgeServer): void {
    const prev = server.onClientFrame;
    server.onClientFrame = (frame, conn) => {
        prev(frame, conn);
        if (frame.header.type === "query" && frame.header.id !== undefined) {
            const kind = (frame.body as { kind?: string } | undefined)?.kind;
            if (kind === "players") {
                server.send(conn, {
                    type: "query_result",
                    id: frame.header.id,
                    body: { ok: true, kind: "players", data: ["Steve", "Alex"] },
                });
            } else if (kind === "status") {
                server.send(conn, {
                    type: "query_result",
                    id: frame.header.id,
                    body: {
                        ok: true,
                        kind: "status",
                        data: { tps: 20, onlinePlayers: 2, uptimeSeconds: 60 },
                    },
                });
            } else {
                server.send(conn, {
                    type: "query_result",
                    id: frame.header.id,
                    body: { ok: true, kind: "bindings", data: ["967493177"] },
                });
            }
        }
    };
}

let shared: FakeKurobridgeServer | null = null;

async function server(): Promise<FakeKurobridgeServer> {
    if (shared === null) {
        shared = await startFakeKurobridgeServer();
    }
    return shared;
}

/** 建立到 established 的适配器（等待绑定快照落地）。 */
async function establishedAdapter(
    bindings: string[],
    overrides?: { commandPrefix?: string; render?: Partial<RenderOptions> },
): Promise<ReturnType<typeof makeAdapter>> {
    const s = await server();
    s.frames.length = 0;
    autoAck(s, bindings);
    const made = makeAdapter(`ws://127.0.0.1:${s.port}`, overrides);
    made.adapter.start();
    await s.nextConnection();
    await waitFor(() => (made.adapter.getBindings().length === bindings.length ? true : null));
    return made;
}

afterAll(async () => {
    await shared?.stop();
}, 10_000);

/** 元素便捷构造（TreeElement 结构面）。 */
function textEl(content: string): {
    type: string;
    attrs: Record<string, unknown>;
    children: never[];
} {
    return { type: "text", attrs: { content }, children: [] };
}

describe("入站过滤链", () => {
    it("绑定频道文本 → chat 帧（sender + 降级内容）", async () => {
        const { adapter } = await establishedAdapter(["967493177"]);
        const ok = adapter.handleInbound("967493177", "10001", "群友A", [textEl("你好 MC")]);
        expect(ok).toBe(true);
        const s = await server();
        await waitFor(() => s.frames.find((f) => f.header.type === "chat") ?? null);
        const chat = s.frames.find((f) => f.header.type === "chat");
        expect(chat?.body).toEqual({ channel: "967493177", sender: "群友A", content: "你好 MC" });
        adapter.stop();
    });

    it("未绑定频道 → 丢弃（绑定表 SSOT 在服务端）", async () => {
        const { adapter } = await establishedAdapter(["967493177"]);
        expect(adapter.handleInbound("999", "10001", "群友A", [textEl("你好")])).toBe(false);
        const s = await server();
        await new Promise((r) => setTimeout(r, 60));
        expect(s.frames.find((f) => f.header.type === "chat")).toBeUndefined();
        adapter.stop();
    });

    it("降级为空（纯空白）→ 不发", async () => {
        const { adapter } = await establishedAdapter(["967493177"]);
        expect(adapter.handleInbound("967493177", "10001", "群友A", [textEl("   ")])).toBe(false);
        const s = await server();
        await new Promise((r) => setTimeout(r, 60));
        expect(s.frames.find((f) => f.header.type === "chat")).toBeUndefined();
        adapter.stop();
    });

    it("命令前缀分流：/开头 → command 帧不发 chat；斜杠本身不出现在 command", async () => {
        const { adapter } = await establishedAdapter(["967493177"]);
        const ok = adapter.handleInbound("967493177", "10001", "群友A", [
            textEl("/whitelist list"),
        ]);
        expect(ok).toBe(true);
        const s = await server();
        await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        const command = s.frames.find((f) => f.header.type === "command");
        expect(command?.body).toEqual({
            command: "whitelist list",
            source: { channel: "967493177", userId: "10001" },
        });
        expect(s.frames.find((f) => f.header.type === "chat")).toBeUndefined();
        adapter.stop();
    });

    it("空命令忽略（只有前缀）", async () => {
        const { adapter } = await establishedAdapter(["967493177"]);
        expect(adapter.handleInbound("967493177", "10001", "群友A", [textEl("/")])).toBe(false);
        expect(adapter.handleInbound("967493177", "10001", "群友A", [textEl("/   ")])).toBe(false);
        const s = await server();
        await new Promise((r) => setTimeout(r, 60));
        expect(s.frames.find((f) => f.header.type === "command")).toBeUndefined();
        expect(s.frames.find((f) => f.header.type === "chat")).toBeUndefined();
        adapter.stop();
    });

    it("forwardCommand 不做绑定过滤（对齐服务端 dispatchCommand 语义）", async () => {
        const { adapter } = await establishedAdapter(["967493177"]);
        expect(adapter.forwardCommand("999", "10001", "list")).toBe(true);
        const s = await server();
        await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        expect(s.frames.find((f) => f.header.type === "command")?.body).toMatchObject({
            source: { channel: "999" },
        });
        adapter.stop();
    });
});

describe("command_result 三态渲染（pending 路由回来源频道）", () => {
    it.each([
        {
            name: "ok:false → 命令失败",
            body: { ok: false, error: "forbidden", code: "FORBIDDEN" },
            expected: "命令失败：forbidden",
        },
        { name: "ok:true 无输出", body: { ok: true }, expected: "（命令执行成功，无输出）" },
        { name: "ok:true 多行输出", body: { ok: true, output: ["a", "b"] }, expected: "a\nb" },
    ])("$name", async ({ body, expected }) => {
        const { adapter, events } = await establishedAdapter(["967493177"]);
        const s = await server();
        answerCommands(s, () => body);
        adapter.handleInbound("967493177", "10001", "群友A", [textEl("/list")]);
        await waitFor(() => events.find((e) => e.type === "command_result") ?? null);
        const event = events.find((e) => e.type === "command_result");
        expect(event?.rendered).toBe(expected);
        expect(event?.channel).toBe("967493177");
        adapter.stop();
    });
});

describe("服务端事件 → 模板渲染广播", () => {
    it("四事件 + § 剥离 + 截断", async () => {
        const { adapter, events } = await establishedAdapter(["1"], {
            render: { maxMessageLength: 20 },
        });
        const s = await server();
        const conn = s.connections[s.connections.length - 1];
        if (conn === undefined) {
            throw new Error("无活跃连接");
        }
        s.send(conn, {
            type: "chat",
            body: { channel: "1", playerName: "§aSteve", content: "§r大家好" },
        });
        s.send(conn, { type: "join", body: { channel: "1", playerName: "Alex" } });
        s.send(conn, { type: "leave", body: { channel: "1", playerName: "Alex" } });
        s.send(conn, { type: "death", body: { channel: "1", playerName: "Steve", message: "" } });
        s.send(conn, {
            type: "chat",
            body: { channel: "1", playerName: "P", content: "x".repeat(30) },
        });
        await waitFor(() => (events.filter((e) => e.type === "death").length > 0 ? true : null));
        expect(
            events.find((e) => e.type === "chat" && e.rendered.includes("Steve"))?.rendered,
        ).toBe("[Steve] 大家好");
        expect(events.find((e) => e.type === "join")?.rendered).toBe("Alex 加入了服务器");
        expect(events.find((e) => e.type === "leave")?.rendered).toBe("Alex 离开了服务器");
        expect(events.find((e) => e.type === "death")?.rendered).toBe("Steve 死亡了");
        expect(
            events.filter((e) => e.type === "chat" && e.rendered.includes("x"))[0]?.rendered,
        ).toBe(`[P] ${"x".repeat(11)}…(截断)`);
        adapter.stop();
    });

    it("新增 1.0.0 出站事件：advancement / kick / ban / broadcast / server_switch / server_start / server_stop", async () => {
        const { adapter, events, serverStarts, serverStops } = await establishedAdapter(["1"]);
        const s = await server();
        const conn = s.connections[s.connections.length - 1];
        if (conn === undefined) {
            throw new Error("无活跃连接");
        }
        s.send(conn, {
            type: "advancement",
            body: {
                channel: "1",
                playerName: "Steve",
                advancementKey: "minecraft:story/mine_diamond",
                title: "Diamonds!",
            },
        });
        s.send(conn, {
            type: "kick",
            body: { channel: "1", playerName: "Alex", reason: "刷屏", operator: "Admin" },
        });
        s.send(conn, {
            type: "ban",
            body: { channel: "1", playerName: "BadGuy", reason: "" },
        });
        s.send(conn, {
            type: "broadcast",
            body: { channel: "1", content: "即将维护", level: "warn" },
        });
        s.send(conn, {
            type: "server_switch",
            body: {
                channel: "1",
                playerName: "Steve",
                fromServer: "lobby",
                toServer: "survival",
            },
        });
        s.send(conn, { type: "server_start", body: { serverId: "srv-1" } });
        s.send(conn, { type: "server_stop", body: { serverId: "srv-1" } });
        await waitFor(() => (serverStops.length > 0 ? true : null));
        expect(events.find((e) => e.type === "advancement")?.rendered).toBe(
            "Steve 达成了进度 [Diamonds!]",
        );
        expect(events.find((e) => e.type === "kick")?.rendered).toBe("Alex 被踢出了服务器：刷屏");
        expect(events.find((e) => e.type === "ban")?.rendered).toBe("BadGuy 被封禁：无原因");
        expect(events.find((e) => e.type === "broadcast")?.rendered).toBe("[公告] 即将维护");
        expect(events.find((e) => e.type === "server_switch")?.rendered).toBe(
            "Steve 从 lobby 切换到了 survival",
        );
        expect(serverStarts[0]).toEqual({ serverId: "srv-1" });
        expect(serverStops[0]).toEqual({ serverId: "srv-1" });
        adapter.stop();
    });

    it("status 帧透传 onStatus（无 channel）", async () => {
        const { adapter, statuses } = await establishedAdapter(["1"]);
        const s = await server();
        const conn = s.connections[s.connections.length - 1];
        if (conn === undefined) {
            throw new Error("无活跃连接");
        }
        s.send(conn, { type: "status", body: { tps: 20, onlinePlayers: 2, uptimeSeconds: 60 } });
        await waitFor(() => (statuses.length > 0 ? statuses[0] : null));
        expect(statuses[0]).toEqual({ tps: 20, onlinePlayers: 2, uptimeSeconds: 60 });
        adapter.stop();
    });
});

describe("绑定集热更与查询", () => {
    it("bindings_updated 全量热更：旧频道失效、新频道生效", async () => {
        const { adapter } = await establishedAdapter(["1"]);
        const s = await server();
        const conn = s.connections[s.connections.length - 1];
        if (conn === undefined) {
            throw new Error("无活跃连接");
        }
        expect(adapter.getBindings()).toEqual(["1"]);
        s.send(conn, { type: "bindings_updated", body: { channelBindings: ["2"] } });
        await waitFor(() => (adapter.getBindings().includes("2") ? true : null));
        expect(adapter.getBindings()).toEqual(["2"]);
        expect(adapter.handleInbound("1", "u", "s", [textEl("hi")])).toBe(false); // 旧频道过滤
        expect(adapter.handleInbound("2", "u", "s", [textEl("hi")])).toBe(true); // 新频道放行
        adapter.stop();
    });

    it("query bindings / players 往返 resolve；未建立连接直接 reject", async () => {
        const { adapter } = await establishedAdapter(["1"]);
        const s = await server();
        answerQueries(s);
        const bindingsRes = await adapter.query("bindings");
        expect(bindingsRes).toMatchObject({ ok: true, kind: "bindings", data: ["967493177"] });
        const playersRes = await adapter.query("players");
        expect(playersRes).toMatchObject({ ok: true, kind: "players", data: ["Steve", "Alex"] });
        adapter.stop();
        await expect(adapter.query("bindings")).rejects.toThrow("未建立连接");
    });

    it("command_result 分段流式：正常合片、重复片忽略、空 EOF 尾帧", async () => {
        const { adapter, events } = await establishedAdapter(["1"]);
        const s = await server();
        const conn = s.connections[s.connections.length - 1];
        if (conn === undefined) {
            throw new Error("无活跃连接");
        }
        // 场景 1：已知 totalChunks + 重复分片忽略 + 终结后冗余帧丢弃
        expect(adapter.forwardCommand("1", "u1", "list")).toBe(true);
        const cmd1 = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        const id1 = cmd1.header.id as string;
        s.send(conn, {
            type: "command_result",
            id: id1,
            body: { ok: true, output: ["line1"], chunkIndex: 0, totalChunks: 2, isFinal: false },
        });
        // 重复分片 0：应忽略不重复追加
        s.send(conn, {
            type: "command_result",
            id: id1,
            body: { ok: true, output: ["line1"], chunkIndex: 0, totalChunks: 2, isFinal: false },
        });
        s.send(conn, {
            type: "command_result",
            id: id1,
            body: { ok: true, output: ["line2"], chunkIndex: 1, totalChunks: 2, isFinal: true },
        });
        // 终结后冗余帧：应丢弃
        s.send(conn, {
            type: "command_result",
            id: id1,
            body: { ok: true, output: ["extra"], chunkIndex: 2, isFinal: true },
        });
        await waitFor(() => (events.length === 1 ? true : null));
        await new Promise((r) => setTimeout(r, 40));
        expect(events).toHaveLength(1);
        expect(events[0]?.rendered).toBe("line1\nline2");

        // 场景 2：未知 totalChunks + 空 EOF 尾帧
        s.frames.length = 0;
        expect(adapter.forwardCommand("1", "u1", "plugins")).toBe(true);
        const cmd2 = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        const id2 = cmd2.header.id as string;
        s.send(conn, {
            type: "command_result",
            id: id2,
            body: { ok: true, output: ["chunkA"], chunkIndex: 0, isFinal: false },
        });
        s.send(conn, {
            type: "command_result",
            id: id2,
            body: { ok: true, chunkIndex: 1, isFinal: true },
        });
        await waitFor(() => (events.length === 2 ? true : null));
        expect(events[1]?.rendered).toBe("chunkA");
        adapter.stop();
    });

    it("command_result 分段流式异常：中途错误终结、乱序中止、流间空闲超时", async () => {
        const s = await server();
        s.frames.length = 0;
        autoAck(s, ["1"]);
        const { adapter, events } = makeAdapter(`ws://127.0.0.1:${s.port}`, {
            commandStreamIdleTimeoutMs: 50,
        });
        adapter.start();
        const conn = await s.nextConnection();
        await waitFor(() => (adapter.getBindings().length > 0 ? true : null));

        // 1. 中途错误终结
        expect(adapter.forwardCommand("1", "u1", "cmd1")).toBe(true);
        const cmd1 = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        const id1 = cmd1.header.id as string;
        s.send(conn, {
            type: "command_result",
            id: id1,
            body: { ok: true, output: ["partial"], chunkIndex: 0, isFinal: false },
        });
        s.send(conn, {
            type: "command_result",
            id: id1,
            body: { ok: false, error: "stream aborted", code: "INTERNAL_ERROR" },
        });
        await waitFor(() => (events.length === 1 ? true : null));
        expect(events[0]?.rendered).toBe("命令失败：stream aborted");

        // 2. 乱序跳号中止
        s.frames.length = 0;
        expect(adapter.forwardCommand("1", "u1", "cmd2")).toBe(true);
        const cmd2 = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        const id2 = cmd2.header.id as string;
        s.send(conn, {
            type: "command_result",
            id: id2,
            body: { ok: true, output: ["skip"], chunkIndex: 1, isFinal: true },
        });
        await waitFor(() => (events.length === 2 ? true : null));
        expect(events[1]?.rendered).toContain("分片乱序");

        // 3. 流间空闲超时
        s.frames.length = 0;
        expect(adapter.forwardCommand("1", "u1", "cmd3")).toBe(true);
        const cmd3 = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        const id3 = cmd3.header.id as string;
        s.send(conn, {
            type: "command_result",
            id: id3,
            body: { ok: true, output: ["first"], chunkIndex: 0, isFinal: false },
        });
        await waitFor(() => (events.length === 3 ? true : null));
        expect(events[2]?.rendered).toContain("接收超时");
        adapter.stop();
    });

    it("commandPending 超时清理：超时后迟到的 command_result 被丢弃", async () => {
        const s = await server();
        s.frames.length = 0;
        autoAck(s, ["1"]);
        const { adapter, events } = makeAdapter(`ws://127.0.0.1:${s.port}`, {
            commandTimeoutMs: 40,
        });
        adapter.start();
        const conn = await s.nextConnection();
        await waitFor(() => (adapter.getBindings().length > 0 ? true : null));
        expect(adapter.forwardCommand("1", "u1", "list")).toBe(true);
        const cmd = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        // 等 commandPending 超时（40ms）后服务端再回 command_result
        await new Promise((r) => setTimeout(r, 80));
        if (cmd.header.id !== undefined) {
            s.send(conn, {
                type: "command_result",
                id: cmd.header.id,
                body: { ok: true, output: ["late"] },
            });
        }
        await new Promise((r) => setTimeout(r, 40));
        expect(events.filter((e) => e.type === "command_result")).toHaveLength(0);
        adapter.stop();
    });

    it("断线重连时立即 reject 在途 queryPending 并清理 commandPending", async () => {
        const s = await server();
        s.frames.length = 0;
        autoAck(s, ["1"]);
        const { adapter, events } = makeAdapter(`ws://127.0.0.1:${s.port}`, {
            queryTimeoutMs: 5000,
        });
        adapter.start();
        const conn0 = await s.nextConnection();
        await waitFor(() => (adapter.getBindings().length > 0 ? true : null));
        // 服务端不回包，先发 query 与 command
        const queryPromise = adapter.query("status");
        expect(adapter.forwardCommand("1", "u1", "list")).toBe(true);
        const cmd = await waitFor(() => s.frames.find((f) => f.header.type === "command") ?? null);
        // 服务端断开连接 → queryPromise 应立即 reject（而非等 5s 超时）
        s.close(conn0, 1001, "drop");
        await expect(queryPromise).rejects.toThrow("连接已断开");
        // 等重连完成后，旧连接的 command_result 即使到达也应已被清理
        const conn1 = await s.nextConnection();
        if (cmd.header.id !== undefined) {
            s.send(conn1, {
                type: "command_result",
                id: cmd.header.id,
                body: { ok: true, output: ["stale"] },
            });
        }
        await new Promise((r) => setTimeout(r, 40));
        expect(events.filter((e) => e.type === "command_result")).toHaveLength(0);
        adapter.stop();
    });
});
