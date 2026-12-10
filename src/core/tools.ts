// parameters 供模型生成参数，execute 负责校验并执行实际收到的参数。
export type ToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (input: unknown) => string
}
