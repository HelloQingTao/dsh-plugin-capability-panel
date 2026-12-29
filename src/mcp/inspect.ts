/**
 * 插件自建 MCP 工具探测：直接用 MCP SDK 连接 + `tools/list`，拿**完整工具
 * 对象（name + description）**后立即关闭。宿主 `mcpManager.probe` 只回
 * 工具名（内部有完整对象但不对外投影），这里补上描述这一层。
 *
 * 覆盖面（与宿主探测对齐的部分）：
 * - stdio：command/args/env/cwd，子进程环境 = 清洗后的父环境 + config.env
 *   （镜像宿主 `buildChildEnv` 语义）；
 * - streamable-http：url/headers 直连。
 *
 * 主动降级（返回 `unsupported`，调用方回退宿主名字探测）：
 * - 配置含 `${...}` 模板（`${credential:REF}` / 表达式）——凭据解析是宿主
 *   职责，插件侧拿不到；
 * - streamable-http 带 OAuth——授权流程复用宿主，不在这里重造；
 * - 配置形状无法识别（既无 command 也无 url）。
 *
 * 探测是纯临时连接：不注册工具、不占 serverName、禁用条目也能探。
 */

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

/** 单个工具的展示投影：名字 + 一句话描述（描述缺失则不带字段）。 */
export interface InspectTool {
  name: string;
  description?: string;
}

export type InspectResult =
  | {
      kind: "done";
      ok: true;
      serverInfo?: { name: string; version: string };
      tools: InspectTool[];
      truncated: boolean;
      durationMs: number;
    }
  | { kind: "done"; ok: false; stage: "connect" | "list"; message: string; durationMs: number }
  | { kind: "unsupported" };

/** 单次探测的硬预算（与宿主探测一致：网关死地址等满预算再报失败）。 */
const PROBE_TIMEOUT_MS = 10_000;

/** 工具数安全上限：防止恶意/异常 server 无限翻页。 */
const MAX_TOOLS = 500;

/** 翻页上限（每页由 server 决定大小）。 */
const MAX_PAGES = 20;

/** 命中即降级：任何 `${...}` 模板（credential 引用或表达式）都交给宿主解析。 */
const TEMPLATE_PATTERN = /\$\{/;

/** 归一后的传输配置（inspect 内部使用）。 */
type NormalizedConfig =
  | { transport: "stdio"; command: string; args: string[]; env: Record<string, string>; cwd?: string }
  | { transport: "http"; url: string; headers: Record<string, string> };

/**
 * 从 raw 配置（.mcp.json 条目 / 连接器 raw，同构形状）归一出传输配置。
 * 无法识别或需要宿主能力的形状返回 undefined → 调用方降级。
 */
function normalizeEntry(entry: unknown): NormalizedConfig | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const raw = entry as Record<string, unknown>;
  // 含任何模板（credential 引用/表达式）：凭据解析是宿主职责，插件侧降级。
  if (TEMPLATE_PATTERN.test(JSON.stringify(raw))) return undefined;
  if (typeof raw.command === "string" && raw.command.length > 0) {
    return {
      transport: "stdio",
      command: raw.command,
      args: Array.isArray(raw.args) ? raw.args.filter((item): item is string => typeof item === "string") : [],
      env: stringDict(raw.env),
      ...(typeof raw.cwd === "string" && raw.cwd.length > 0 ? { cwd: raw.cwd } : {}),
    };
  }
  if (typeof raw.url === "string" && raw.url.length > 0) {
    // 带 OAuth 的远端行：授权流程不在这里重造，降级走宿主探测。
    if (raw.oauth !== undefined) return undefined;
    return { transport: "http", url: raw.url, headers: stringDict(raw.headers) };
  }
  return undefined;
}

/** 收敛成纯字符串字典（非法值丢弃）。 */
function stringDict(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

/** 兜底错误信息（Error 优先取 message）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return String(error);
}

/**
 * 自建探测主入口：连接 + 翻页 `tools/list` + 立即关闭。失败按阶段归类
 * （connect / list），不抛异常；单次点击单次连接，不自动重试。
 */
export async function inspectTools(entry: unknown, timeoutMs = PROBE_TIMEOUT_MS): Promise<InspectResult> {
  const config = normalizeEntry(entry);
  if (config === undefined) return { kind: "unsupported" };
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("probe timed out")), timeoutMs);
  const client = new Client({ name: "dsh-capability-panel-probe", version: "0.0.1" }, { capabilities: {} });
  let stage: "connect" | "list" = "connect";
  try {
    const transport =
      config.transport === "stdio"
        ? new StdioClientTransport({
            command: config.command,
            args: config.args,
            // 镜像宿主 buildChildEnv：清洗后的父环境 + config.env 覆盖。
            env: { ...process.env, ...config.env } as Record<string, string>,
            ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
          })
        : new StreamableHTTPClientTransport(new URL(config.url), {
            ...(Object.keys(config.headers).length > 0 ? { requestInit: { headers: config.headers } } : {}),
          });
    await client.connect(transport, { signal: controller.signal } as never);
    const identity = client.getServerVersion();
    const serverInfo = identity === undefined ? undefined : { name: identity.name, version: identity.version };
    stage = "list";
    const tools: InspectTool[] = [];
    let truncated = false;
    let cursor: string | undefined;
    if (client.getServerCapabilities()?.tools !== undefined) {
      for (let page = 0; page < MAX_PAGES; page++) {
        const response = await client.request(
          { method: "tools/list", ...(cursor === undefined ? {} : { params: { cursor } }) },
          { signal: controller.signal } as never,
        );
        for (const tool of response.tools ?? []) {
          if (typeof tool?.name !== "string") continue;
          if (tools.length >= MAX_TOOLS) {
            truncated = true;
            break;
          }
          tools.push({
            name: tool.name,
            ...(typeof tool.description === "string" && tool.description.length > 0 ? { description: tool.description } : {}),
          });
        }
        cursor = typeof response.nextCursor === "string" ? response.nextCursor : undefined;
        if (cursor === undefined || truncated) break;
        if (page === MAX_PAGES - 1) truncated = true;
      }
    }
    return {
      kind: "done",
      ok: true,
      ...(serverInfo !== undefined ? { serverInfo } : {}),
      tools,
      truncated,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    const message = controller.signal.aborted && messageOf(error).length === 0 ? "probe timed out" : messageOf(error);
    return { kind: "done", ok: false, stage, message, durationMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
    try {
      await client.close();
    } catch {
      // 关闭失败不影响结果（连接由进程退出/超时兜底回收）。
    }
  }
}
