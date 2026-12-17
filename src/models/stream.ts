// 逐段通知调用方，同时保留完整回答，供会话保存。
export async function collectText(
  chunks: AsyncIterable<string>,
  onText: (text: string) => void,
): Promise<string> {
  let answer = ''

  for await (const chunk of chunks) {
    answer += chunk
    onText(chunk)
  }

  return answer
}

// 从 Chat Completions 的 SSE 响应中，逐条取出完整的 data 内容。
export async function* readSseData(response: Response) {
  if (!response.body) throw new Error('响应没有正文')

  // 同一个汉字的字节可能分几次到达，交给同一个解码器处理。
  const stream = response.body.pipeThrough(new TextDecoderStream())
  let buffer = ''

  for await (const chunk of stream) {
    buffer += chunk

    // 空行分隔事件。最后一段可能还没收完，留到下一次拼接。
    const events = buffer.split(/\r?\n\r?\n/)
    buffer = events.pop() ?? ''

    for (const event of events) {
      // 忽略注释等其他字段，同一事件的多行 data 用换行连接。
      const data = event.split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, ''))
        .join('\n')

      if (data === '[DONE]') return
      if (data) yield data
    }
  }

  // 避免把中途断开的回答当成完整结果。
  throw new Error('流式响应中断，缺少 [DONE]')
}

// 模型每次只发来一部分数据，后续片段可能省略 ID 和工具名。
type ToolCallPart = {
  index: number
  id?: string
  function?: { name?: string; arguments?: string }
}

export class ToolCallBuffer {
  // 每次模型回复使用一个收集器，按序号分开保存不同调用的参数。
  #calls = new Map<number, { id: string; name: string; args: string }>()

  append(part: ToolCallPart) {
    const { index, id, function: fn } = part
    if (!Number.isInteger(index) || index < 0) throw new Error('工具序号无效')

    // 第一次收到这个序号时，先创建一条空记录。
    const call = this.#calls.get(index) ?? { id: '', name: '', args: '' }
    if (id) call.id = id
    if (fn?.name) call.name = fn.name

    // 参数可能只是一半 JSON，先拼字符串。
    call.args += fn?.arguments ?? ''
    this.#calls.set(index, call)
  }

  // 全部片段收完后，按序号返回 AgentLoop 认识的工具调用。
  finish() {
    const entries = [...this.#calls].sort(([a], [b]) => a - b)
    return entries.map(([, call]) => {
      if (!call.id.trim() || !call.name.trim()) throw new Error('工具信息不完整')
      const input: unknown = JSON.parse(call.args)
      return { id: call.id, name: call.name, input }
    })
  }
}
