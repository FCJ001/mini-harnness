import type { Context } from '../cordis/context.ts'

// parameters 供模型生成参数，execute 负责校验并执行实际收到的参数。
export type ToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (input: unknown) => string
}

export class ToolRegistry {
  #definitions = new Map<string, ToolDefinition>()

  register(tool: ToolDefinition): () => undefined {
    const { name } = tool

    if (this.#definitions.has(name)) {
      throw new Error(`工具已注册：${name}`)
    }

    this.#definitions.set(name, tool)

    let registered = true

    // 现在已经注册好了。把以后要执行的注销函数交给调用方。
    return () => {
      if (!registered) return
      this.#definitions.delete(name)
      registered = false
    }
  }

  get(name: string): ToolDefinition['execute'] | undefined {
    return this.#definitions.get(name)?.execute
  }

  list(): ToolDefinition[] {
    return [...this.#definitions.values()]
  }
}

export function toolsPlugin(ctx: Context): undefined {
  const tools = new ToolRegistry()
  ctx.provide('tools', tools)
}
