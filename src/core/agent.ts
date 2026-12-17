import type { Context } from '../cordis/context.ts'
import type { Listener } from '../cordis/events.ts'

type ToolCall = { id: string; name: string; input: unknown }
type Tool = (input: unknown) => string
type ToolLookup = Pick<ReadonlyMap<string, Tool>, 'get'>

export type Message =
  | { role: 'user'; content: string }
  | {
      role: 'assistant'
      content: string
      toolCall?: ToolCall     // 兼容原来的单个调用
      toolCalls?: ToolCall[]  // 一条回复中的多个调用
    }
  | { role: 'tool'; content: string; toolCallId: string }

// 模型可以直接回答，也可以一次请求一个或多个工具。
export type Model = (
  messages: readonly Message[],
  signal?: AbortSignal,
) => Promise<string | ToolCall | ToolCall[]>

export function runAgent(
    prompt: string,
    model: Model,
    tools: ToolLookup = new Map(),
    onToolResult?: Listener,
): Promise<string> {
  return createSession(model, tools, [], onToolResult).send(prompt)
}

export function createSession(
  model: Model,
  tools: ToolLookup = new Map(),
  initialHistory: readonly Message[] = [],
  onToolResult?: Listener,
  loop = new AgentLoop(),
) {
  let history = structuredClone(initialHistory)
  // 空闲时为 undefined，处理消息时保存这一轮的控制器。
  let active: AbortController | undefined

  return {
    // 当前已完成轮次的快照，可用于保存会话。
    getHistory(): readonly Message[] {
      return structuredClone(history)
    },

    // 仅标记本轮取消，等 send 结束后再释放控制器。
    cancel() {
      active?.abort()
    },

    async send(prompt: string): Promise<string> {
      if (active) throw new Error('当前会话正在处理上一条消息')

      // 取消过的信号不能重置，每轮都创建一个新的控制器。
      const controller = new AbortController()
      active = controller

      try {
        // 在副本上执行本轮。成功后保存，失败时可从上一轮继续。
        const messages: Message[] = [...history, { role: 'user', content: prompt }]
        const answer = await loop.runTurn(
          messages, model, tools, onToolResult, controller.signal,
        )

        // 如果等待期间取消了本轮，抛出 AbortError，保留原来的历史。
        controller.signal.throwIfAborted()
        messages.push({ role: 'assistant', content: answer })
        history = messages
        return answer
      } finally {
        // 正常完成、取消或出错后，都允许下一次提问。
        active = undefined
      }
    },
  }
}

type StepResult =
    | { kind: 'answer'; text: string }
    | { kind: 'continue' }

export class AgentLoop {
  async runTurn(
      messages: Message[],
      model: Model,
      tools: ToolLookup,
      onToolResult?: Listener,
      signal?: AbortSignal,
  ): Promise<string> {
    // 一轮最多发四次模型请求。
    for (let step = 0; step < 4; step++) {
      // 如果上一步执行后已取消，就不再请求模型。
      signal?.throwIfAborted()
      const result = await this.#runStep(messages, model, tools, onToolResult, signal)
      if (result.kind === 'answer') return result.text
    }

    throw new Error('达到模型请求次数上限')
  }

  async #runStep(
      messages: Message[],
      model: Model,
      tools: ToolLookup,
      onToolResult?: Listener,
      signal?: AbortSignal,
  ): Promise<StepResult> {
    const reply = await model(messages, signal)
    // 等待模型时可能发生取消，先检查再处理回复。
    signal?.throwIfAborted()
    if (typeof reply === 'string') return { kind: 'answer', text: reply }

    // 单个请求也放进数组，后面统一用循环处理。
    const calls = Array.isArray(reply) ? reply : [reply]
    if (calls.length === 0) throw new Error('工具调用列表不能为空')

    // 同一次回复里的每个调用都要有独立的 ID，结果才能一一配对。
    const ids = calls.map(call => call.id)
    if (new Set(ids).size !== ids.length) {
      throw new Error('工具调用 ID 重复')
    }

    // 模型只回复了一次，所以只保存一条助手消息。
    if (calls.length === 1) {
      messages.push({ role: 'assistant', content: '', toolCall: calls[0] })
    } else {
      messages.push({ role: 'assistant', content: '', toolCalls: calls })
    }

    // 依次查找并执行工具，每次调用单独保存结果、通知监听器。
    for (const call of calls) {
      // 同一批有多个调用时，取消后跳过剩余工具。
      signal?.throwIfAborted()
      const tool = tools.get(call.name)
      if (!tool) throw new Error(`未知工具：${call.name}`)

      const result = tool(call.input)
      messages.push({ role: 'tool', content: result, toolCallId: call.id })

      try {
        onToolResult?.({ name: call.name, result })
      } catch (error) {
        console.warn('工具结果监听失败', error)
      }
    }

    // 等所有结果都写入消息后，才让 runTurn 再问一次模型。
    return { kind: 'continue' }
  }
}

export function agentLoopPlugin(ctx: Context): undefined {
  ctx.provide('agentLoop', new AgentLoop())
}
