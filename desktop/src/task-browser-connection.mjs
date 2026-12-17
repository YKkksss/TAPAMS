// 核对已有提交或继续原标签时只连接；旧版执行器及注入的适配器仍可使用原连接接口。
export function connectTaskBrowser(transport, config, openIfClosed = true) {
  if (openIfClosed && transport.workConnection) return transport.workConnection(config);
  return transport.connection(config);
}
