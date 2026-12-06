/**
 * KurobridgeAdapter：平台无关适配核心（不 import koishi，依赖全注入）。
 *
 * 持有连接层 + 绑定集状态（SSOT 在服务端：hello_ack 快照 + bindings_updated 全量热更）
 * + 命令/查询 pending 表（UUID 关联，含 1.0.0 command_result 分段流式状态机）。
 *
 * 对宿主暴露回调：onLog / onGameEvent(type, rendered, channel)（宿主广播到平台）/
 * onStatus（服务器状态帧透传，StatusBody 无 channel）/ onServerStart / onServerStop。
 * 宿主调用面：start / handleInbound（绑定过滤 + 降级 + 命令前缀分流）/ forwardChat /
 * forwardCommand（不做绑定过滤，对齐服务端 dispatchCommand 语义）/ query / stop。
 */
import { randomUUID } from "node:crypto";
import {
    type ConnectionLogLevel,
    KurobridgeConnection,
    type KurobridgeHello,
    type ServerEventMessage,
} from "./connection.js";
import {
    KNOWN_CAPABILITIES,
    type QueryKind,
    type QueryResultBody,
    type ServerStartBody,
    type ServerStopBody,
    type StatusBody,
    type WsCommandResultBody,
} from "./protocol/index.js";
import {
    degradeElements,
    type GameEventKind,
    type RenderOptions,
    renderCommandResult,
    renderGameEvent,
    type TreeElement,
} from "./translate.js";

/** 广播到平台的事件类型（游戏频道事件 + 命令回执渲染）。 */
export type GameEventType = GameEventKind | "command_result";

/** 查询类别（对齐协议 query.kind：status / bindings / players）。 */
export type { QueryKind };

/** 宿主回调面（装配为 ctx.logger / ctx.broadcast / 状态与生命周期展示）。 */
export interface AdapterCallbacks {
    onLog: (level: ConnectionLogLevel, msg: string, extra?: Record<string, unknown>) => void;
    /** 渲染完成的游戏事件/命令回执（宿主负责广播到对应平台频道）。 */
    onGameEvent: (type: GameEventType, rendered: string, channel: string) => void;
    /** 服务器状态帧透传（全服状态，无 channel）。 */
    onStatus: (status: StatusBody) => void;
    /** 服务器启动就绪通知（1.0.0 全服生命周期事件，无 channel）。 */
    onServerStart?: (body: ServerStartBody) => void;
    /** 服务器即将关闭通知（1.0.0 全服生命周期事件，无 channel）。 */
    onServerStop?: (body: ServerStopBody) => void;
}

/** 适配层参数（连接节奏必填——测试快值 / 装配层 Schema 缺省二选一注入）。 */
export interface KurobridgeAdapterOptions {
    url: string;
    hello: KurobridgeHello;
    /** 入站命令前缀（前缀开头 → command 帧，不再作为 chat 发送）。 */
    commandPrefix: string;
    /** 出站渲染选项（模板/色码剥离/截断）。 */
    render: RenderOptions;
    pingIntervalMs: number;
    helloTimeoutMs: number;
    retryBaseDelayMs: number;
    retryMaxDelayMs: number;
    /** 退避抖动幅度 0..1（±ratio；测试传 0）。 */
    retryJitter: number;
    /** query 请求超时毫秒（服务端 IPC 超时 10s，对齐）。 */
    queryTimeoutMs: number;
    /** command 请求首帧超时毫秒（缺省复用 queryTimeoutMs）。 */
    commandTimeoutMs?: number;
    /** command_result 分段流式相邻分片空闲超时毫秒（协议推荐 30s）。 */
    commandStreamIdleTimeoutMs?: number;
    callbacks: AdapterCallbacks;
}

/** 1.0.0 command_result 分段流式单请求缓冲状态。 */
interface CommandStreamState {
    nextIndex: number;
    totalChunks: number | undefined;
    lines: string[];
    totalChars: number;
    truncated: boolean;
}

interface CommandPendingEntry {
    channel: string;
    timer: ReturnType<typeof setTimeout>;
    stream?: CommandStreamState;
}

/** 分段流式默认流间空闲超时（协议规范推荐 30s）。 */
const DEFAULT_COMMAND_STREAM_IDLE_TIMEOUT_MS = 30_000;

/**
 * kurobridge-ws 适配核心：连接生命周期 + 入站过滤链 + 出站渲染分发 +
 * 请求-响应关联（command/query 的 UUID pending 表与分段流式重组）。
 */
export class KurobridgeAdapter {
    private readonly opts: KurobridgeAdapterOptions;
    private readonly connection: KurobridgeConnection;
    /** 当前绑定频道集（服务端 SSOT 的本地镜像）。 */
    private bindings: ReadonlySet<string> = new Set();
    /** 命令 pending：请求 UUID → 来源频道 + 超时定时器 + 可选流式状态。 */
    private readonly commandPending = new Map<string, CommandPendingEntry>();
    /** 查询 pending：请求 UUID → resolve/reject + 超时定时器。 */
    private readonly queryPending = new Map<
        string,
        {
            resolve: (body: QueryResultBody) => void;
            reject: (err: Error) => void;
            timer: ReturnType<typeof setTimeout>;
        }
    >();

    constructor(opts: KurobridgeAdapterOptions) {
        this.opts = opts;
        const hello: KurobridgeHello =
            opts.hello.capabilities === undefined
                ? { ...opts.hello, capabilities: [KNOWN_CAPABILITIES.COMMAND_STREAMING] }
                : opts.hello;
        this.connection = new KurobridgeConnection({
            url: opts.url,
            hello,
            pingIntervalMs: opts.pingIntervalMs,
            helloTimeoutMs: opts.helloTimeoutMs,
            retryBaseDelayMs: opts.retryBaseDelayMs,
            retryMaxDelayMs: opts.retryMaxDelayMs,
            retryJitter: opts.retryJitter,
            onLog: (level, msg, extra) => opts.callbacks.onLog(level, msg, extra),
            onEstablished: (ack) => this.handleEstablished(ack.channelBindings),
            onFrame: (msg) => this.handleFrame(msg),
            onDisconnected: () => this.failAllPending("连接已断开"),
            onEnded: (reason) =>
                opts.callbacks.onLog(
                    "error",
                    `连接永久停止：${reason.detail}`,
                    reason.code === undefined && reason.errorCode === undefined
                        ? undefined
                        : {
                              ...(reason.code === undefined ? {} : { code: reason.code }),
                              ...(reason.errorCode === undefined
                                  ? {}
                                  : { errorCode: reason.errorCode }),
                          },
                ),
        });
    }

    /** 启动连接（幂等，见连接层）。 */
    start(): void {
        this.opts.callbacks.onLog("info", "适配器启动，发起连接");
        this.connection.start();
    }

    /** 停止连接（静默；宿主 dispose 时调用）。 */
    stop(): void {
        this.failAllPending("连接已停止");
        this.connection.stop();
    }

    /** 当前绑定频道集快照（调试/展示用）。 */
    getBindings(): string[] {
        return [...this.bindings];
    }

    /** 当前连接协商启用的能力列表快照。 */
    getNegotiatedCapabilities(): string[] {
        return this.connection.getNegotiatedCapabilities();
    }

    /** 当前连接是否协商启用了指定能力。 */
    hasCapability(capability: string): boolean {
        return this.connection.hasCapability(capability);
    }

    /**
     * 入站消息统一入口（装配传入 session 要素）：绑定过滤（命令不受限）→ 元素降级 →
     * 命令前缀分流（空命令忽略）→ chat 帧。
     */
    handleInbound(
        channel: string,
        userId: string,
        sender: string,
        elements: readonly TreeElement[],
    ): boolean {
        const content = degradeElements(elements);
        if (content === null) {
            return false; // 降级为空 = 不发
        }
        if (this.opts.commandPrefix !== "" && content.startsWith(this.opts.commandPrefix)) {
            const command = content.slice(this.opts.commandPrefix.length).trim();
            if (command === "") {
                return false; // 空命令忽略
            }
            return this.forwardCommand(channel, userId, command);
        }
        return this.sendChat(channel, sender, content);
    }

    /** 平台 → 游戏聊天（绑定过滤 + 降级 + chat 帧）。 */
    forwardChat(channel: string, sender: string, elements: readonly TreeElement[]): boolean {
        const content = degradeElements(elements);
        if (content === null) {
            return false;
        }
        return this.sendChat(channel, sender, content);
    }

    /** 群指令 → 游戏命令（pending 登记 + 超时清理 + command 帧；不做绑定过滤）。 */
    forwardCommand(channel: string, userId: string, command: string): boolean {
        if (command === "") {
            return false;
        }
        const id = randomUUID();
        const sent = this.connection.send({
            type: "command",
            id,
            body: { command, source: { channel, userId } },
        });
        if (!sent) {
            return false;
        }
        const timeoutMs = this.opts.commandTimeoutMs ?? this.opts.queryTimeoutMs;
        const timer = setTimeout(() => {
            this.commandPending.delete(id);
            this.opts.callbacks.onLog("debug", "command 请求超时，清理 pending", { id, channel });
        }, timeoutMs);
        this.commandPending.set(id, { channel, timer });
        return true;
    }

    /** 状态/绑定/在线玩家查询（请求-响应按 UUID 关联；超时 reject）。 */
    query(kind: QueryKind): Promise<QueryResultBody> {
        return new Promise((resolve, reject) => {
            if (!this.connection.isEstablished()) {
                reject(new Error("未建立连接"));
                return;
            }
            const id = randomUUID();
            const timer = setTimeout(() => {
                this.queryPending.delete(id);
                reject(new Error(`query ${kind} 超时`));
            }, this.opts.queryTimeoutMs);
            this.queryPending.set(id, { resolve, reject, timer });
            const sent = this.connection.send({ type: "query", id, body: { kind } });
            if (!sent) {
                clearTimeout(timer);
                this.queryPending.delete(id);
                reject(new Error("未建立连接"));
            }
        });
    }

    /** chat 帧发送（绑定过滤在调用前完成）。 */
    private sendChat(channel: string, sender: string, content: string): boolean {
        if (!this.bindings.has(channel)) {
            this.opts.callbacks.onLog("debug", "频道未绑定，丢弃出站 chat", { channel });
            return false;
        }
        return this.connection.send({ type: "chat", body: { channel, sender, content } });
    }

    /** 握手成功：绑定快照落地。 */
    private handleEstablished(channelBindings: string[]): void {
        this.bindings = new Set(channelBindings);
        this.opts.callbacks.onLog("info", "绑定快照已更新", { channelBindings });
    }

    /** 服务端帧分发（pong 忽略；事件渲染后回调宿主；响应按 pending 关联）。 */
    private handleFrame(msg: ServerEventMessage): void {
        switch (msg.type) {
            case "pong":
                break;
            case "chat":
                this.emitGameEvent(
                    "chat",
                    renderGameEvent(
                        "chat",
                        { player: msg.body.playerName, content: msg.body.content },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "join":
                this.emitGameEvent(
                    "join",
                    renderGameEvent("join", { player: msg.body.playerName }, this.opts.render),
                    msg.body.channel,
                );
                break;
            case "leave":
                this.emitGameEvent(
                    "leave",
                    renderGameEvent("leave", { player: msg.body.playerName }, this.opts.render),
                    msg.body.channel,
                );
                break;
            case "death":
                this.emitGameEvent(
                    "death",
                    renderGameEvent(
                        "death",
                        { player: msg.body.playerName, message: msg.body.message },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "advancement":
                this.emitGameEvent(
                    "advancement",
                    renderGameEvent(
                        "advancement",
                        { player: msg.body.playerName, title: msg.body.title },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "kick":
                this.emitGameEvent(
                    "kick",
                    renderGameEvent(
                        "kick",
                        {
                            player: msg.body.playerName,
                            reason: msg.body.reason,
                            ...(msg.body.operator === undefined
                                ? {}
                                : { operator: msg.body.operator }),
                        },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "ban":
                this.emitGameEvent(
                    "ban",
                    renderGameEvent(
                        "ban",
                        {
                            player: msg.body.playerName,
                            reason: msg.body.reason,
                            ...(msg.body.operator === undefined
                                ? {}
                                : { operator: msg.body.operator }),
                        },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "broadcast":
                this.emitGameEvent(
                    "broadcast",
                    renderGameEvent(
                        "broadcast",
                        {
                            content: msg.body.content,
                            ...(msg.body.source === undefined ? {} : { source: msg.body.source }),
                            ...(msg.body.level === undefined ? {} : { level: msg.body.level }),
                        },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "server_switch":
                this.emitGameEvent(
                    "server_switch",
                    renderGameEvent(
                        "server_switch",
                        {
                            player: msg.body.playerName,
                            from: msg.body.fromServer,
                            to: msg.body.toServer,
                        },
                        this.opts.render,
                    ),
                    msg.body.channel,
                );
                break;
            case "status":
                this.opts.callbacks.onStatus(msg.body);
                break;
            case "server_start":
                this.opts.callbacks.onServerStart?.(msg.body);
                break;
            case "server_stop":
                this.opts.callbacks.onServerStop?.(msg.body);
                break;
            case "bindings_updated":
                this.handleEstablished(msg.body.channelBindings);
                break;
            case "command_result":
                this.handleCommandResult(msg.id, msg.body);
                break;
            case "query_result":
                this.handleQueryResult(msg.id, msg.body);
                break;
        }
    }

    private emitGameEvent(type: GameEventType, rendered: string, channel: string): void {
        this.opts.callbacks.onGameEvent(type, rendered, channel);
    }

    /**
     * 命令回执（支持单帧与 1.0.0 分段流式状态机）：
     * - 错误帧立即终结并释放缓冲；
     * - 单帧直接渲染路由到来源频道；
     * - 分段帧按 chunkIndex 严格连续拼接（重复帧忽略、乱序/总数突变中止、
     *   单流缓冲上限防 OOM、流间空闲超时清理），isFinal:true 时合并渲染。
     */
    private handleCommandResult(id: string, body: WsCommandResultBody): void {
        const pending = this.commandPending.get(id);
        if (pending === undefined) {
            this.opts.callbacks.onLog("debug", "command_result 无对应 pending，丢弃", { id });
            return;
        }

        // 错误帧（含流式中途异常终结）：立即终结并释放已缓存分片
        if (!body.ok) {
            clearTimeout(pending.timer);
            this.commandPending.delete(id);
            this.emitGameEvent(
                "command_result",
                renderCommandResult(body, this.opts.render),
                pending.channel,
            );
            return;
        }

        const isChunked = body.chunkIndex !== undefined && body.isFinal !== undefined;
        if (!isChunked) {
            clearTimeout(pending.timer);
            this.commandPending.delete(id);
            if (pending.stream !== undefined) {
                this.opts.callbacks.onLog("warn", "分段流进行中收到非分段 command_result，中止", {
                    id,
                });
                this.emitGameEvent(
                    "command_result",
                    renderCommandResult(
                        { ok: false, error: "命令输出分片格式异常，已中止" },
                        this.opts.render,
                    ),
                    pending.channel,
                );
                return;
            }
            this.emitGameEvent(
                "command_result",
                renderCommandResult(body, this.opts.render),
                pending.channel,
            );
            return;
        }

        const chunkIndex = body.chunkIndex;
        const isFinal = body.isFinal;
        if (chunkIndex === undefined || isFinal === undefined) {
            return;
        }

        const stream: CommandStreamState = pending.stream ?? {
            nextIndex: 0,
            totalChunks: body.totalChunks,
            lines: [],
            totalChars: 0,
            truncated: false,
        };

        // 重复帧：直接丢弃，不重复追加输出
        if (chunkIndex < stream.nextIndex) {
            this.opts.callbacks.onLog("debug", "command_result 重复分片，忽略", {
                id,
                chunkIndex,
                expected: stream.nextIndex,
            });
            return;
        }

        // 乱序/跳号：立即中止并释放缓冲
        if (chunkIndex !== stream.nextIndex) {
            clearTimeout(pending.timer);
            this.commandPending.delete(id);
            this.opts.callbacks.onLog("warn", "command_result 分片乱序，中止流", {
                id,
                chunkIndex,
                expected: stream.nextIndex,
            });
            this.emitGameEvent(
                "command_result",
                renderCommandResult(
                    { ok: false, error: "命令输出分片乱序，已中止" },
                    this.opts.render,
                ),
                pending.channel,
            );
            return;
        }

        // totalChunks 一致性校验
        if (
            stream.totalChunks !== undefined &&
            body.totalChunks !== undefined &&
            body.totalChunks !== stream.totalChunks
        ) {
            clearTimeout(pending.timer);
            this.commandPending.delete(id);
            this.opts.callbacks.onLog("warn", "command_result totalChunks 变更，中止流", {
                id,
                previous: stream.totalChunks,
                current: body.totalChunks,
            });
            this.emitGameEvent(
                "command_result",
                renderCommandResult(
                    { ok: false, error: "命令输出分片总数不一致，已中止" },
                    this.opts.render,
                ),
                pending.channel,
            );
            return;
        }
        if (stream.totalChunks === undefined && body.totalChunks !== undefined) {
            stream.totalChunks = body.totalChunks;
        }

        // 缓冲追加（带单流字符上限保护，防止内存无限增长）
        const maxBufferChars = Math.max(this.opts.render.maxMessageLength * 4, 65_536);
        if (body.output !== undefined && !stream.truncated) {
            for (const line of body.output) {
                const nextLen = stream.totalChars + line.length + 1;
                if (nextLen <= maxBufferChars) {
                    stream.lines.push(line);
                    stream.totalChars = nextLen;
                } else {
                    const remaining = Math.max(0, maxBufferChars - stream.totalChars);
                    if (remaining > 0) {
                        stream.lines.push(line.slice(0, remaining));
                    }
                    stream.totalChars = maxBufferChars;
                    stream.truncated = true;
                    break;
                }
            }
        }

        stream.nextIndex += 1;
        pending.stream = stream;

        if (isFinal) {
            clearTimeout(pending.timer);
            this.commandPending.delete(id);
            const finalBody: WsCommandResultBody =
                stream.lines.length === 0 ? { ok: true } : { ok: true, output: stream.lines };
            this.emitGameEvent(
                "command_result",
                renderCommandResult(finalBody, this.opts.render),
                pending.channel,
            );
            return;
        }

        // 流尚未结束：重置流间空闲超时定时器
        clearTimeout(pending.timer);
        const idleMs =
            this.opts.commandStreamIdleTimeoutMs ?? DEFAULT_COMMAND_STREAM_IDLE_TIMEOUT_MS;
        pending.timer = setTimeout(() => {
            this.commandPending.delete(id);
            this.opts.callbacks.onLog("warn", "command_result 分段流空闲超时，中止并清理", {
                id,
                channel: pending.channel,
            });
            this.emitGameEvent(
                "command_result",
                renderCommandResult(
                    { ok: false, error: "命令输出流接收超时，已中止" },
                    this.opts.render,
                ),
                pending.channel,
            );
        }, idleMs);
    }

    /** 查询回执：resolve 对应 promise。 */
    private handleQueryResult(id: string, body: QueryResultBody): void {
        const pending = this.queryPending.get(id);
        this.queryPending.delete(id);
        if (pending === undefined) {
            this.opts.callbacks.onLog("debug", "query_result 无对应 pending，丢弃", { id });
            return;
        }
        clearTimeout(pending.timer);
        pending.resolve(body);
    }

    /** 停止或断线时清理 pending（查询统一 reject，命令清理定时器与流缓冲；避免悬挂 promise/定时器）。 */
    private failAllPending(reason: string): void {
        for (const [id, pending] of this.queryPending.entries()) {
            clearTimeout(pending.timer);
            pending.reject(new Error(reason));
            this.queryPending.delete(id);
        }
        for (const [id, pending] of this.commandPending.entries()) {
            clearTimeout(pending.timer);
            this.commandPending.delete(id);
        }
    }
}
