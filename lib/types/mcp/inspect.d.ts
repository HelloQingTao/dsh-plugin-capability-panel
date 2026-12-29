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
/** 单个工具的展示投影：名字 + 一句话描述（描述缺失则不带字段）。 */
export interface InspectTool {
    name: string;
    description?: string;
}
export type InspectResult = {
    kind: "done";
    ok: true;
    serverInfo?: {
        name: string;
        version: string;
    };
    tools: InspectTool[];
    truncated: boolean;
    durationMs: number;
} | {
    kind: "done";
    ok: false;
    stage: "connect" | "list";
    message: string;
    durationMs: number;
} | {
    kind: "unsupported";
};
/**
 * 自建探测主入口：连接 + 翻页 `tools/list` + 立即关闭。失败按阶段归类
 * （connect / list），不抛异常；单次点击单次连接，不自动重试。
 */
export declare function inspectTools(entry: unknown, timeoutMs?: number): Promise<InspectResult>;
