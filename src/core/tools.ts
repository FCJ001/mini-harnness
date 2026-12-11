import type { Context } from '../cordis/context.ts'
import type { EventListener } from '../cordis/events.ts'

// parameters 供模型生成参数，execute 负责校验并执行实际收到的参数。
export type ToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (input: unknown) => string
}

type ToolRunner = EventListener<'tools/execute'>

export class ToolRegistry {
  #definitions = new Map<string, ToolDefinition>()
  #runTool?: ToolRunner

  constructor(runTool?: ToolRunner) {
    this.#runTool = runTool
  }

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
    const execute = this.#definitions.get(name)?.execute
    const runTool = this.#runTool
    if (!execute || !runTool) return execute

    // Agent 调用这个函数时，才进入拦截链。
    return input => runTool({ name, input }, () => execute(input))
  }

  list(): ToolDefinition[] {
    return [...this.#definitions.values()]
  }

  scope(names: readonly string[]): Pick<ToolRegistry, 'get' | 'list'> {
    const allowed = new Set(names)

    return {
      get: name => allowed.has(name) ? this.get(name) : undefined,
      list: () => this.list().filter(tool => allowed.has(tool.name)),
    }
  }
}

export function toolsPlugin(ctx: Context): undefined {
  const tools = new ToolRegistry((event, next) => ctx.waterfall('tools/execute', event, next))
  ctx.provide('tools', tools)
}
