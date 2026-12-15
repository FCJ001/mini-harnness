import { randomUUID } from 'node:crypto'
import type { Message, Model } from '../core/agent.ts'
import type { ToolDefinition } from '../core/tools.ts'

type Completion = {
  choices?: Array<{
    finish_reason?: string
    message?: {
      content?: string | null
      tool_calls?: Array<{
        id?: string
        function?: { name?: string; arguments?: string }
      }>
    }
  }>
}

// 把项目里的消息转换成 Chat Completions 的请求格式。
function serializeMessage(message: Message) {
  switch (message.role) {
    case 'user':
      return { role: 'user', content: message.content }
    case 'assistant': {
      // 兼容旧的单工具消息，统一转成数组再发给模型。
      const calls = message.toolCalls ?? (message.toolCall ? [message.toolCall] : [])
      if (calls.length === 0) {
        return { role: 'assistant', content: message.content }
      }

      return {
        role: 'assistant',
        content: message.content || null,
        tool_calls: calls.map(call => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.input),
          },
        })),
      }
    }
    case 'tool':
      return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
  }
}

const DEFAULT_INSTRUCTIONS =
  '按需使用工具。互不依赖的工具调用可以在同一次回复中提出。'

export function createOpenCodeGoModel(
    tools: readonly ToolDefinition[] | (() => readonly ToolDefinition[]),
    sessionId = `ses_${randomUUID()}`,
    sessionInstructions: string | (() => string) = '',
): Model {
  return messages => {
    const text = typeof sessionInstructions === 'function'
      ? sessionInstructions()
      : sessionInstructions

    const instructions = text.trim()
    const systemPrompt = instructions
      ? `${DEFAULT_INSTRUCTIONS}\n\n${instructions}`
      : DEFAULT_INSTRUCTIONS

    // 每次请求模型前，取当前注册的工具。
    const definitions = typeof tools === 'function' ? tools() : tools
    return requestOpenCodeGo(messages, sessionId, definitions, systemPrompt)
  }
}

async function requestOpenCodeGo(
  messages: readonly Message[],
  sessionId: string,
  tools: readonly ToolDefinition[],
  systemPrompt: string,
): ReturnType<Model> {
  const key = process.env.OPENCODE_GO_API_KEY
  if (!key) throw new Error('请设置 OPENCODE_GO_API_KEY')

  const response = await fetch('https://opencode.ai/inference/go/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      'user-agent': 'mini-harness/0.1.0',
      'x-opencode-session': sessionId,
    },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: 'deepseek-v4.1-flash',
      thinking: { type: 'disabled' },
      max_tokens: 512,
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.map(serializeMessage),
      ],
      tools: tools.map(({ name, description, parameters }) => ({
        type: 'function',
        function: { name, description, parameters },
      })),
    }),
  })

  if (!response.ok) throw new Error(`OpenCode Go 请求失败（HTTP ${response.status}）`)
  const result: Completion = await response.json()
  const choice = result?.choices?.[0]
  if (choice?.finish_reason === 'length') throw new Error('模型回复达到长度上限')

  const message = choice?.message
  if (!message) throw new Error('OpenCode Go 没有返回消息')

  const calls = message.tool_calls ?? []
  if (!Array.isArray(calls)) throw new Error('工具调用列表格式错误')

  if (calls.length > 0) {
    // 先解析整组调用，再交给 AgentLoop 逐个执行。
    return calls.map(call => {
      const id = call?.id
      const fn = call?.function
      if (
        typeof id !== 'string' || !id.trim() ||
        typeof fn?.name !== 'string' || !fn.name.trim() ||
        typeof fn.arguments !== 'string'
      ) {
        throw new Error('OpenCode Go 返回了无效的工具调用')
      }

      // 接口用 JSON 字符串传参数，工具接收的是解析后的值。
      const input: unknown = JSON.parse(fn.arguments)
      return { id, name: fn.name, input }
    })
  }

  if (typeof message.content === 'string' && message.content.trim()) return message.content
  throw new Error('OpenCode Go 没有返回可用的文本或工具调用')
}
