// AgentFleet 冻结共享契约 v1：把 contracts/protocol.ts 的请求/事件名声明进 orca 模块，
// 让面板的 plugin.request(...) / plugin.on(...) 与 worker 的 orca.panels.handle(...) /
// orca.panels.post(...) 端到端有类型。Orca 转译时会剥掉纯类型代码，不影响运行时。

import type { FleetPanelEvents, FleetRequests } from './protocol'

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests extends FleetRequests {}
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents extends FleetPanelEvents {}
}
