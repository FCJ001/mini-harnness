import type { Listener } from '../cordis/events.ts'

type ToolCall = { id: string; name: string; input: unknown }
type Tool = (input: unknown) => string
type ToolLookup = Pick<ReadonlyMap<string, Tool>, 'get'>

export type Message =
    | { role: 'user'; content: string }
    | { role: 'assistant'; content: string; toolCall?: ToolCall }
    | { role: 'tool'; content: string; toolCallId: string }

// 模型可以直接返回答案，也可以请求项目里的工具。
export type Model = (messages: readonly Message[]) => Promise<string | ToolCall>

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
) {
  let history = structuredClone(initialHistory)
  let active = false

  return {
    // 当前已完成轮次的快照，可用于保存会话。
    getHistory(): readonly Message[] {
      return structuredClone(history)
    },

    async send(prompt: string): Promise<string> {
      if (active) throw new Error('当前会话正在处理上一条消息')
      active = true

      try {
        // 在副本上执行本轮。成功后保存，失败时可从上一轮继续。
        const messages: Message[] = [...history, { role: 'user', content: prompt }]
        const answer = await runTurn(messages, model, tools, onToolResult)
        messages.push({ role: 'assistant', content: answer })
        history = messages
        return answer
      } finally {
        active = false
      }
    },
  }
}

async function runTurn(
  messages: Message[],
  model: Model,
  tools: ToolLookup,
  onToolResult?: Listener,
): Promise<string> {
  // 一轮对话可能多次请求模型。设置上限，避免模型一直调用工具。
  for (let step = 0; step < 4; step++) {
    const reply = await model(messages)
    if (typeof reply === 'string') return reply

    const tool = tools.get(reply.name)
    if (!tool) throw new Error(`未知工具：${reply.name}`)

    const result = tool(reply.input)

    // 下次请求带上调用和结果，模型通过相同的 ID 把两条消息配对。
    messages.push(
        { role: 'assistant', content: '', toolCall: reply },
        { role: 'tool', content: result, toolCallId: reply.id },
    )

    try {
      onToolResult?.({ name: reply.name, result })
    } catch (error) {
      console.warn('工具结果监听失败', error)
    }
  }

  throw new Error('达到模型请求次数上限')
}
