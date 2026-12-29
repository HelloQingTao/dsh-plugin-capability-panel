/**
 * DSH 原生连接器桥接：把宿主「设置 › 连接器」里的 MCP server 行
 * （组合配置里的 `@deepseek-ai/dsh-mcp-manager/server` 行）投影成面板
 * 可渲染/可编辑的视图，写操作全部转发给官方 `connectors` 服务
 * （saveServer / removeServer / setServerEnabled），面板不自写配置。
 *
 * 转换语义照抄官方 `dsh-client-ui-connectors/src/server-form.ts`：
 *   - 值为 `${credential:REF}` 的行是「已存凭据」的机密行：投影时空值 +
 *     ref，往返后引用不丢；
 *   - `Authorization: Bearer ${credential:REF}` 头提升为令牌认证（auth
 *     = 'token'），该头从普通请求头清单里剔除，保存时由官方
 *     entryFromDraft 语义重组；
 *   - 含 `__jsExpr` 表达式或 transport 非法的行官方判为不可编辑（raw 缺
 *     失），面板据此置灰「编辑」。
 *
 * @module dsh-plugin-capability-panel/mcp/native
 */
import type { McpToolInfo } from "./types.js";
/** 一行机密/明文键值（与官方 DraftRow 同构）。 */
export interface NativeDraftRow {
    key: string;
    /** 明文值；机密行恒为 ""（真值在凭据库里，引用见 ref）。 */
    value: string;
    secret: boolean;
    /** 机密行持有：该行值存的凭据引用名。 */
    ref?: string;
}
/** 原生行的认证方式。 */
export type NativeAuth = "none" | "token" | "oauth";
/** 面板视角下的一条原生 server 行。 */
export interface NativeMcpServerView {
    /** 行 id（官方组合配置里的条目 id，写操作按它寻址）。 */
    id: string;
    /** server 名（组合配置里的 serverName）。 */
    name: string;
    state: "on" | "off" | "failed";
    /** state === "failed" 时的原因。 */
    error?: string;
    /** 为 true 表示行来自捆绑包等上层配置（官方拒绝删除，只能断开）。 */
    inherited: boolean;
    /** 为 false 表示行配置含表达式/形状非法，官方不允许表单编辑。 */
    editable: boolean;
    transport?: "stdio" | "http";
    /** stdio 的命令行或 http 的端点 URL。 */
    endpoint?: string;
    /** stdio 的参数列表（编辑弹窗回填用）。 */
    args?: string[];
    /** stdio 子进程工作目录。 */
    cwd?: string;
    auth: NativeAuth;
    /** auth === "token" 时：Bearer 头引用的凭据名。 */
    tokenRef?: string;
    /** auth === "oauth" 时：OAuth 客户端 id。 */
    clientId?: string;
    /** auth === "oauth" 时：OAuth scope。 */
    oauthScope?: string;
    /** 环境变量行（值可能是 `${credential:…}` → 空值 + secret + ref）。 */
    env: NativeDraftRow[];
    /** 请求头行（token 认证时已剔除 Authorization，重组由官方保存语义负责）。 */
    headers: NativeDraftRow[];
}
/** 原生 server 清单快照。 */
export type NativeServersSnapshot = {
    available: true;
    servers: NativeMcpServerView[];
} | {
    available: false;
    reason?: string;
};
/** 保存一条原生行的入参（字段与官方 ServerDraft 对齐；name 恒取行上现名）。 */
export interface NativeSaveInput {
    id: string;
    transport: "stdio" | "http";
    url: string;
    command: string;
    args: string[];
    cwd: string;
    env: NativeDraftRow[];
    headers: NativeDraftRow[];
    auth: NativeAuth;
    /** token 认证时必须回传原 ref（面板不提供改令牌，留空保引用）。 */
    tokenRef?: string;
    clientId?: string;
    oauthScope?: string;
}
/** 统一的操作结果（与插件其它域同构）。 */
export type NativeOpResult = {
    ok: true;
} | {
    ok: false;
    errors: string[];
};
/** 一次性探测一条原生连接器的结果（与通用 ClientMcpTools 同构；unavailable = 桥接层自身不可用）。 */
export type NativeToolsResult = {
    ok: true;
    serverInfo?: {
        name: string;
        version: string;
    };
    toolNames: string[];
    tools?: McpToolInfo[];
    truncated: boolean;
    durationMs: number;
} | {
    ok: false;
    stage: "connect" | "list" | "unavailable";
    message: string;
    durationMs: number;
};
export interface NativeMcpBridge {
    /** 原生行清单快照（connectors 服务不可用时 available:false）。 */
    nativeList(): Promise<NativeServersSnapshot>;
    /** 断开/启用一行（官方 setServerEnabled；写前现拉 revision）。 */
    nativeSetEnabled(input: {
        id: string;
        enabled: boolean;
    }): Promise<NativeOpResult>;
    /** 保存一行（官方 saveServer，带冲突检测）。 */
    nativeSave(input: NativeSaveInput): Promise<NativeOpResult>;
    /** 删除一行（官方 removeServer；继承行由官方拒绝，错误透传）。 */
    nativeRemove(input: {
        id: string;
    }): Promise<NativeOpResult>;
    /** 重连：运行中的行先断再启（官方无 restart 方法，等价两步开关）。 */
    nativeReconnect(input: {
        id: string;
    }): Promise<NativeOpResult>;
    /** 一次性探测一行（宿主 mcpManager 按 serverName 探测，凭据引用自动解析）。 */
    nativeTools(input: {
        id: string;
    }): Promise<NativeToolsResult>;
}
/**
 * 构建原生连接器桥接。所有写操作都在调用现场向官方拉最新快照取
 * revision（冲突窗口 = 一次 list 往返），写失败（conflict/refused）的
 * 官方错误信息原样透传给面板展示。
 */
export declare function createNativeMcpBridge(ctx: any): NativeMcpBridge;
