/**
 * Capability Panel 的 MCP 域视图。
 *
 * 左列表按 **项目 / 全局** 两组常驻分组（项目在前、全局其次）：组头可点击
 * 收起/展开整组（空组默认收起），组内「+」按钮直接向该组新增；搜索时忽略
 * 收起状态、有命中的组强制展开。**全局组把 DSH 原生连接器行与全局文件条目
 * 按名称混排**（不区分来源，行上用「DSH」胶囊标记归属）。项目条目 =
 * `<项目根>/.mcp.json`，全局条目 = `~/.agents/mcp.json`（兼容旧位置；同名键
 * 项目遮蔽全局），叠加每个 session 的实时挂载状态。**全局组没有启停开关**
 * ——写操作只有「导入到本项目」（物理复制快照，此后在本项目内独立控制）/
 * 编辑/删除；启停只出现在项目组。写入直接落配置文件，宿主在每次写操作后
 * 重挂受影响 session 的连接。
 *
 * DSH 原生连接器行（设置 › 连接器里的组合配置行）单独成组展示，详情头用
 * 「DSH」胶囊标记归属；启停/重连/删除走宿主官方 connectors 服务（带冲突
 * 检测），编辑弹窗只暴露官方可编辑的字段，机密行（已存凭据引用）原样往返
 * 不丢失。
 *
 * @module dsh-plugin-capability-panel/client/mcp-panel
 */
import type { CapabilityPanelApi } from "./api.js";
/**
 * MCP 视图主组件：状态管理 + 拉取/重拉 + 列表 + 详情/表单。
 * 两区制：项目区条目可启停/编辑/删除；全局区条目只有「导入到本项目」/
 * 编辑/删除（导入 = 物理复制快照到 `<项目根>/.mcp.json`，项目内已有同名
 * 时两击确认覆盖；同名项目条目遮蔽全局条目）。
 */
export declare function McpView({ api, workspace }: {
    api: CapabilityPanelApi;
    workspace?: string;
}): import("react").JSX.Element;
