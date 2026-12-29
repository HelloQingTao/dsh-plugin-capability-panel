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

import { inspectTools } from "./inspect.js";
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
export type NativeServersSnapshot =
  | { available: true; servers: NativeMcpServerView[] }
  | { available: false; reason?: string };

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
export type NativeOpResult = { ok: true } | { ok: false; errors: string[] };

/** 一次性探测一条原生连接器的结果（与通用 ClientMcpTools 同构；unavailable = 桥接层自身不可用）。 */
export type NativeToolsResult =
  | { ok: true; serverInfo?: { name: string; version: string }; toolNames: string[]; tools?: McpToolInfo[]; truncated: boolean; durationMs: number }
  | { ok: false; stage: "connect" | "list" | "unavailable"; message: string; durationMs: number };

// --- 官方 server-form.ts 的转换语义（重实现为纯函数，不 import 官方包） ---

const SECRET_VALUE = /^\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}$/;
const BEARER_VALUE = /^Bearer \$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}$/;
/** Loader 会把带这个键的映射当 `!!js` 表达式求值 —— 官方判其不可编辑。 */
const EXPRESSION_KEY = "__jsExpr";

/** 把值不明的记录安全读成 string 记录。 */
function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 值匹配 `${credential:REF}` 的行 → 机密行（空值 + ref），其余 → 明文行。 */
function rowsOf(values: Record<string, unknown> | undefined): NativeDraftRow[] {
  return Object.entries(values ?? {}).map(([key, raw]) => {
    const value = typeof raw === "string" ? raw : "";
    const secret = SECRET_VALUE.exec(value);
    return secret === null ? { key, value, secret: false } : { key, value: "", secret: true, ref: secret[1] };
  });
}

/** 官方 holdsExpression：值里嵌着 `__jsExpr` 字符串的行不可表单编辑。 */
function holdsExpression(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => holdsExpression(item));
  const fields = recordOf(value);
  return typeof fields[EXPRESSION_KEY] === "string" || Object.values(fields).some((item) => holdsExpression(item));
}

/**
 * 官方 editable 的同款判定：serverName 是字符串、transport 合法、
 * 且整棵配置无表达式，才允许表单编辑。
 */
function isEditable(raw: Record<string, unknown> | undefined): boolean {
  if (raw === undefined) return false;
  if (typeof raw.serverName !== "string") return false;
  const transport = raw.transport;
  if (transport !== "stdio" && transport !== "streamable-http") return false;
  return !holdsExpression(raw);
}

// --- 桥接服务 ---

export interface NativeMcpBridge {
  /** 原生行清单快照（connectors 服务不可用时 available:false）。 */
  nativeList(): Promise<NativeServersSnapshot>;
  /** 断开/启用一行（官方 setServerEnabled；写前现拉 revision）。 */
  nativeSetEnabled(input: { id: string; enabled: boolean }): Promise<NativeOpResult>;
  /** 保存一行（官方 saveServer，带冲突检测）。 */
  nativeSave(input: NativeSaveInput): Promise<NativeOpResult>;
  /** 删除一行（官方 removeServer；继承行由官方拒绝，错误透传）。 */
  nativeRemove(input: { id: string }): Promise<NativeOpResult>;
  /** 重连：运行中的行先断再启（官方无 restart 方法，等价两步开关）。 */
  nativeReconnect(input: { id: string }): Promise<NativeOpResult>;
  /** 一次性探测一行（宿主 mcpManager 按 serverName 探测，凭据引用自动解析）。 */
  nativeTools(input: { id: string }): Promise<NativeToolsResult>;
}

/** 官方 RemoteError 的 message 抽取（错误对象可能不是 Error 实例）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : String(error);
}

/** 取宿主 connectors 服务（未安装/未就绪返回 undefined，不抛）。 */
function connectorsOf(ctx: any): any | undefined {
  try {
    const service = ctx.get?.("connectors");
    return service ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * 官方私有 `list()` 的运行时直调：返回
 * `{ available, revision?, servers?: CustomServerView[] }`。
 */
async function snapshotOf(service: any): Promise<{ available: boolean; revision?: string; rows: any[] }> {
  const snapshot = await service.list();
  if (snapshot?.available !== true) return { available: false, rows: [] };
  return { available: true, revision: snapshot.revision, rows: snapshot.servers ?? [] };
}

/** 把官方 CustomServerView（raw = 可编辑配置或缺省）投影成面板视图。 */
function projectRow(view: any): NativeMcpServerView {
  const raw: Record<string, unknown> | undefined = recordOf(view.raw);
  const hasRaw = view.raw !== undefined && Object.keys(raw).length > 0;
  const failed = view.state === "failed";
  const headersAll = rowsOf(recordOf(raw.headers));
  const oauth = recordOf(raw.oauth);
  // Bearer ${credential:REF} 头 → 令牌认证；该头从普通清单剔除（保存语义重组）。
  const headersRec = recordOf(raw.headers);
  const authorizationKey = Object.keys(headersRec).find((key) => key.toLowerCase() === "authorization");
  const authorizationValue = authorizationKey === undefined ? undefined : headersRec[authorizationKey];
  const bearer = authorizationValue === undefined || typeof authorizationValue !== "string" ? null : BEARER_VALUE.exec(authorizationValue);
  const headers = bearer === null ? headersAll : headersAll.filter((row) => row.key !== authorizationKey);
  const base: NativeMcpServerView = {
    id: String(view.id),
    name: String(view.name),
    state: failed ? "failed" : view.state === "off" ? "off" : "on",
    ...(failed && typeof view.error === "string" ? { error: view.error } : {}),
    inherited: view.inherited === true,
    editable: hasRaw && isEditable(raw),
    auth: bearer !== null ? "token" : view.raw?.oauth !== undefined ? "oauth" : "none",
    ...(bearer !== null ? { tokenRef: bearer[1] } : {}),
    ...(view.raw?.oauth !== undefined && typeof oauth.clientId === "string" ? { clientId: oauth.clientId } : {}),
    ...(view.raw?.oauth !== undefined && typeof oauth.scope === "string" ? { oauthScope: oauth.scope } : {}),
    env: rowsOf(recordOf(raw.env)),
    headers,
  };
  if (!hasRaw || !base.editable) return base;
  return {
    ...base,
    ...(raw.transport === "stdio"
      ? {
          transport: "stdio" as const,
          ...(typeof raw.command === "string" ? { endpoint: raw.command } : {}),
          ...(Array.isArray(raw.args) ? { args: raw.args.filter((item): item is string => typeof item === "string") } : {}),
          ...(typeof raw.cwd === "string" ? { cwd: raw.cwd } : {}),
        }
      : { transport: "http" as const, ...(typeof raw.url === "string" ? { endpoint: raw.url } : {}) }),
  };
}

/** 客户端行 → 官方 ServerDraft（name 由宿主按 id 取行上现名，编辑不可改名）。 */
function draftOf(view: any, input: NativeSaveInput): Record<string, unknown> {
  const name = String(view.name);
  return {
    name,
    transport: input.transport === "stdio" ? "stdio" : "streamable-http",
    url: input.url,
    headers: input.headers.map((row0) => ({
      key: row0.key,
      value: row0.value,
      secret: row0.secret === true,
      ...(row0.ref !== undefined ? { ref: row0.ref } : {}),
    })),
    command: input.command,
    args: [...input.args],
    env: input.env.map((row0) => ({
      key: row0.key,
      value: row0.value,
      secret: row0.secret === true,
      ...(row0.ref !== undefined ? { ref: row0.ref } : {}),
    })),
    cwd: input.cwd,
    auth: input.auth,
    token: "",
    ...(input.auth === "token" && input.tokenRef !== undefined ? { tokenRef: input.tokenRef } : {}),
    clientId: input.clientId ?? "",
    scope: input.oauthScope ?? "",
  };
}

/** 500ms 等待（重连两步之间给行 teardown 留时间）。 */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 构建原生连接器桥接。所有写操作都在调用现场向官方拉最新快照取
 * revision（冲突窗口 = 一次 list 往返），写失败（conflict/refused）的
 * 官方错误信息原样透传给面板展示。
 */
export function createNativeMcpBridge(ctx: any): NativeMcpBridge {
  /** 拉快照并按 id 找行；找不到返回 undefined。 */
  const freshRow = async (service: any, id: string) => {
    const snapshot = await snapshotOf(service);
    if (!snapshot.available) throw new Error("宿主连接器服务不可用，无法执行该操作");
    const row = snapshot.rows.find((candidate) => (candidate?.view?.id ?? candidate?.id) === id);
    if (row === undefined) throw new Error("该服务器行已不存在（可能刚被删除或改名）");
    return { snapshot, view: (row.view ?? row) as any };
  };

  /** 统一包一层错误归一。 */
  const guard = async (op: () => Promise<void>): Promise<NativeOpResult> => {
    try {
      await op();
      return { ok: true };
    } catch (error) {
      return { ok: false, errors: [messageOf(error)] };
    }
  };

  return {
    async nativeList() {
      const service = connectorsOf(ctx);
      if (service === undefined || typeof service.list !== "function") {
        return { available: false, reason: "宿主连接器服务未安装（旧版 DSH 或服务未就绪）" };
      }
      try {
        const snapshot = await snapshotOf(service);
        if (!snapshot.available) return { available: false, reason: "宿主连接器服务未就绪（编辑器/凭据服务等未就绪）" };
        return { available: true, servers: snapshot.rows.map(projectRow) };
      } catch (error) {
        return { available: false, reason: messageOf(error) };
      }
    },

    async nativeTools(input: { id: string }): Promise<NativeToolsResult> {
      try {
        const service = connectorsOf(ctx);
        if (service === undefined) throw new Error("宿主连接器服务未安装");
        const { view } = await freshRow(service, input.id);
        // 优先插件自建探测（SDK 直连拿 name + description）：连接器 raw 与
        // .mcp.json 条目同构；含模板（credential 引用/表达式）或 OAuth 的行
        // 降级宿主 mcpManager.probe（按 serverName，凭据由宿主解析，覆盖面
        // 更全但只回名字）。
        const inspected = await inspectTools(view.raw);
        if (inspected.kind === "done") {
          return inspected.ok
            ? {
                ok: true,
                ...(inspected.serverInfo !== undefined ? { serverInfo: inspected.serverInfo } : {}),
                toolNames: inspected.tools.map((tool) => tool.name),
                tools: inspected.tools,
                truncated: inspected.truncated,
                durationMs: inspected.durationMs,
              }
            : { ok: false, stage: inspected.stage, message: inspected.message, durationMs: inspected.durationMs };
        }
        // 探测走宿主 mcpManager：连接器行本就注册在它名下，probe 按
        // serverName 真连接 + listTools 后立即关闭，凭据引用由宿主解析
        //（比插件自建探测宿主覆盖面更全）。
        const manager = typeof ctx.get === "function" ? ctx.get("mcpManager") : undefined;
        if (manager === undefined || typeof manager.probe !== "function") {
          return { ok: false, stage: "unavailable", message: "宿主 MCP 管理器不可用，无法探测连接器", durationMs: 0 };
        }
        const result = await manager.probe(String(view.name));
        if (result?.ok === true) {
          return {
            ok: true,
            ...(result.serverInfo !== undefined ? { serverInfo: result.serverInfo } : {}),
            toolNames: Array.isArray(result.toolNames) ? result.toolNames.filter((item: unknown) => typeof item === "string") : [],
            truncated: result.truncated === true,
            durationMs: typeof result.durationMs === "number" ? result.durationMs : 0,
          };
        }
        return {
          ok: false,
          stage: result?.stage === "list" ? "list" : "connect",
          message: typeof result?.message === "string" ? result.message : "探测失败",
          durationMs: typeof result?.durationMs === "number" ? result.durationMs : 0,
        };
      } catch (error) {
        return { ok: false, stage: "unavailable", message: messageOf(error), durationMs: 0 };
      }
    },

    nativeSetEnabled(input) {
      return guard(async () => {
        const service = connectorsOf(ctx);
        if (service === undefined) throw new Error("宿主连接器服务未安装");
        const { snapshot } = await freshRow(service, input.id);
        if (snapshot.revision === undefined) throw new Error("快照缺少 revision，无法安全写入");
        await service.setServerEnabled(input.id, input.enabled, snapshot.revision);
      });
    },

    nativeSave(input) {
      return guard(async () => {
        const service = connectorsOf(ctx);
        if (service === undefined) throw new Error("宿主连接器服务未安装");
        const { snapshot, view } = await freshRow(service, input.id);
        if (snapshot.revision === undefined) throw new Error("快照缺少 revision，无法安全写入");
        if (view.raw === undefined) throw new Error("该行配置含表达式或形状非法，不能在这里编辑（请到「设置 › 连接器」）");
        await service.saveServer(draftOf(view, input), snapshot.revision, input.id);
      });
    },

    nativeRemove(input) {
      return guard(async () => {
        const service = connectorsOf(ctx);
        if (service === undefined) throw new Error("宿主连接器服务未安装");
        const { snapshot } = await freshRow(service, input.id);
        if (snapshot.revision === undefined) throw new Error("快照缺少 revision，无法安全写入");
        await service.removeServer(input.id, snapshot.revision);
      });
    },

    nativeReconnect(input) {
      return guard(async () => {
        const service = connectorsOf(ctx);
        if (service === undefined) throw new Error("宿主连接器服务未安装");
        const { snapshot, view } = await freshRow(service, input.id);
        if (snapshot.revision === undefined) throw new Error("快照缺少 revision，无法安全写入");
        // 已断开的行没有可重连的连接：直接当作「启用」。
        if (view.state === "off") {
          await service.setServerEnabled(input.id, true, snapshot.revision);
          return;
        }
        await service.setServerEnabled(input.id, false, snapshot.revision);
        await sleep(300);
        const retry = await freshRow(service, input.id);
        if (retry.snapshot.revision === undefined) throw new Error("快照缺少 revision，无法安全写入");
        await service.setServerEnabled(input.id, true, retry.snapshot.revision);
      });
    },
  };
}
