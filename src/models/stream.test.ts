import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createSession } from '../core/agent.ts'
import { addTool } from '../tools/add.ts'
import { createOpenCodeGoModel } from './opencode-go.ts'
import { collectText, readSseData, ToolCallBuffer } from './stream.ts'

// 只替换 HTTP 请求，实际走适配器和会话代码，测试不需要真实密钥。
function mockGo(
  t: TestContext,
  reply: (body: string, signal: AbortSignal) => Response | Promise<Response>,
) {
  const previous = process.env.OPENCODE_GO_API_KEY
  process.env.OPENCODE_GO_API_KEY = 'offline-test'
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_GO_API_KEY
    else process.env.OPENCODE_GO_API_KEY = previous
  })
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.ok(init.signal)
    return reply(String(init.body), init.signal)
  })
}

test('每段文字到达时立即通知，最后返回完整回答', async () => {
  const received: string[] = []

  async function* mockModel() {
    yield '结果'
    // 下一段还没发出时，第一段就应该已经显示了。
    assert.deepEqual(received, ['结果'])
    yield '是 '
    yield '5'
  }

  const answer = await collectText(mockModel(), chunk => received.push(chunk))
  assert.deepEqual(received, ['结果', '是 ', '5'])
  assert.equal(answer, '结果是 5')
})

test('开启流式请求，连续收到多个事件，只保存一条完整回答', async t => {
  mockGo(t, body => {
    const request = JSON.parse(body)
    assert.equal(request.stream, true)
    assert.equal(request.tools, undefined)
    return new Response(
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"结果"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"是 5"}}]}\n\n' +
      'data: [DONE]\n\n' +
      'data: 不应读到这里\n\n'
    )
  })
  const parts: string[] = []
  const model = createOpenCodeGoModel([], undefined, '', text => parts.push(text))
  const session = createSession(model)
  const answer = await session.send('2 + 3')
  assert.deepEqual(parts, ['结果', '是 5'])
  assert.equal(answer, '结果是 5')
  assert.deepEqual(session.getHistory(), [
    { role: 'user', content: '2 + 3' },
    { role: 'assistant', content: answer },
  ])
})

test('流式回答中途断开时，已显示的片段不写入历史', async t => {
  mockGo(t, () => new Response('data: {"choices":[{"delta":{"content":"结果"}}]}\n\n'))
  const parts: string[] = []
  const session = createSession(createOpenCodeGoModel([], undefined, '', text => parts.push(text)))
  await assert.rejects(session.send('2 + 3'), /流式响应中断/)
  assert.deepEqual(parts, ['结果'])
  assert.deepEqual(session.getHistory(), [])
})

test('不传 onText 时，普通请求仍可调用 add 并回传结果', async t => {
  mockGo(t, body => {
    const request = JSON.parse(body)
    assert.equal(request.stream, undefined)
    assert.equal(request.tools[0].function.name, 'add')
    const last = request.messages.at(-1)
    if (last.role === 'user') {
      const call = { id: 'A', type: 'function', function: { name: 'add', arguments: '{"a":2,"b":3}' } }
      return Response.json({ choices: [{ message: { tool_calls: [call] } }] })
    }
    assert.deepEqual(last, { role: 'tool', tool_call_id: 'A', content: '5' })
    return Response.json({ choices: [{ message: { content: '结果是 5' } }] })
  })
  const model = createOpenCodeGoModel([addTool])
  const session = createSession(model, new Map([['add', addTool.execute]]))
  assert.equal(await session.send('2 + 3'), '结果是 5')
})

test('逐字节接收中文和表情，正确处理跨块的空行和多行 data', async () => {
  const bytes = new TextEncoder().encode(
    ': 心跳\r\n\r\ndata: 你😀\r\ndata: 好\r\n\r\ndata: [DONE]\r\n\r\n'
  )
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))

  assert.deepEqual(await Array.fromAsync(readSseData(response)), ['你😀\n好'])
})

test('没有正文或缺少 [DONE] 时拒绝不完整的响应', async () => {
  await assert.rejects(Array.fromAsync(readSseData(new Response())), /没有正文/)
  const broken = new Response('data: 第一段\n\ndata: 没收完')
  await assert.rejects(Array.fromAsync(readSseData(broken)), /流式响应中断/)
})

test('两段参数拼成一次 add 调用', () => {
  const buffer = new ToolCallBuffer()
  buffer.append({ index: 0, id: 'A', function: { name: 'add', arguments: '{"a":2,' } })
  buffer.append({ index: 0, function: { arguments: '"b":3}' } })

  assert.deepEqual(buffer.finish(), [
    { id: 'A', name: 'add', input: { a: 2, b: 3 } },
  ])
})

test('两个工具交替返回片段，参数按序号分开拼接并排序', () => {
  const buffer = new ToolCallBuffer()
  buffer.append({ index: 1, id: 'B', function: { name: 'count_chars', arguments: '{"text":' } })
  buffer.append({ index: 0, id: 'A', function: { name: 'add', arguments: '{"a":2,' } })
  buffer.append({ index: 1, function: { arguments: '"你好"}' } })
  buffer.append({ index: 0, function: { arguments: '"b":3}' } })

  assert.deepEqual(buffer.finish(), [
    { id: 'A', name: 'add', input: { a: 2, b: 3 } },
    { id: 'B', name: 'count_chars', input: { text: '你好' } },
  ])
})

test('遇到半截 JSON、缺少工具信息或无效序号时拒绝调用', () => {
  const incomplete = new ToolCallBuffer()
  incomplete.append({ index: 0, id: 'A', function: { name: 'add', arguments: '{"a":2,' } })
  assert.throws(() => incomplete.finish(), SyntaxError)

  const missing = new ToolCallBuffer()
  missing.append({ index: 0, function: { arguments: '{}' } })
  assert.throws(() => missing.finish(), /工具信息不完整/)
  assert.throws(() => missing.append({ index: -1 }), /工具序号无效/)
})

// 按 Chat Completions 的格式模拟一条 SSE 事件。
function streamEvent(delta: object, finishReason?: string) {
  const data = { choices: [{ delta, finish_reason: finishReason }] }
  return 'data: ' + JSON.stringify(data) + '\n\n'
}

test('流式加法请求模型两次，参数分两段返回，只执行一次 add', async t => {
  let requests = 0
  mockGo(t, body => {
    requests++
    const request = JSON.parse(body)
    assert.equal(request.stream, true)
    assert.equal(request.tools[0].function.name, 'add')

    if (requests === 1) {
      const first = { index: 0, id: 'A', function: { name: 'add', arguments: '{"a":2,' } }
      const second = { index: 0, function: { arguments: '"b":3}' } }
      return new Response(
        streamEvent({ tool_calls: [first] }) +
        streamEvent({ tool_calls: [second] }) +
        streamEvent({}, 'tool_calls') +
        'data: [DONE]\n\n'
      )
    }

    // 第二次请求带着上一次的调用 ID 和真实加法结果。
    const last = request.messages.at(-1)
    assert.deepEqual(last, { role: 'tool', tool_call_id: 'A', content: '5' })
    return new Response(
      streamEvent({ content: '结果是 ' }) +
      streamEvent({ content: last.content }, 'stop') +
      'data: [DONE]\n\n'
    )
  })

  const parts: string[] = []
  const model = createOpenCodeGoModel([addTool], undefined, '', text => parts.push(text))
  const add = t.mock.fn(addTool.execute)
  const session = createSession(model, new Map([['add', add]]))

  assert.equal(await session.send('2 + 3'), '结果是 5')
  assert.equal(requests, 2)
  assert.equal(add.mock.callCount(), 1)
  assert.deepEqual(parts, ['结果是 ', '5'])
  assert.deepEqual(session.getHistory().map(m => m.role), ['user', 'assistant', 'tool', 'assistant'])
})

test('工具参数已拼齐但没有收到 [DONE]，不执行工具也不保存本轮', async t => {
  const part = { index: 0, id: 'A', function: { name: 'add', arguments: '{"a":2,"b":3}' } }
  mockGo(t, () => new Response(streamEvent({ tool_calls: [part] }, 'tool_calls')))
  const model = createOpenCodeGoModel([addTool], undefined, '', () => {})
  const add = t.mock.fn(addTool.execute)
  const session = createSession(model, new Map([['add', add]]))

  await assert.rejects(session.send('2 + 3'), /流式响应中断/)
  assert.equal(add.mock.callCount(), 0)
  assert.deepEqual(session.getHistory(), [])
})

test('等待响应时取消，fetch 收到信号，同一会话可以再问', async t => {
  let attempts = 0
  mockGo(t, (_body, signal) => {
    if (++attempts === 1) {
      // 模拟一直在等待响应的请求。只有收到取消信号才结束。
      return new Promise<Response>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    return Response.json({ choices: [{ message: { content: '5' } }] })
  })

  const session = createSession(createOpenCodeGoModel([]))
  const pending = session.send('2 + 3')
  session.cancel()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(session.getHistory(), [])
  assert.equal(await session.send('2 + 3'), '5')
})

test('流式输出中取消，已到达的后续片段也不再显示', async t => {
  mockGo(t, () => new Response(
    streamEvent({ content: '结果' }) +
    streamEvent({ content: '是 5' }) +
    'data: [DONE]\n\n'
  ))

  const parts: string[] = []
  const model = createOpenCodeGoModel([], undefined, '', text => {
    parts.push(text)
    session.cancel()
  })
  const session = createSession(model)
  await assert.rejects(session.send('2 + 3'), { name: 'AbortError' })
  assert.deepEqual(parts, ['结果'])
  assert.deepEqual(session.getHistory(), [])
})

test('传入会话信号后仍保留 30 秒请求超时', async t => {
  // 用手动触发的信号模拟超时，测试无需真的等 30 秒。
  const timer = new AbortController()
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 30_000)
    return timer.signal
  })
  mockGo(t, (_body, signal) => {
    timer.abort(new DOMException('请求超时', 'TimeoutError'))
    signal.throwIfAborted()
    throw new Error('未收到超时信号')
  })

  const session = createSession(createOpenCodeGoModel([]))
  await assert.rejects(session.send('2 + 3'), { name: 'TimeoutError' })
  assert.deepEqual(session.getHistory(), [])
})
