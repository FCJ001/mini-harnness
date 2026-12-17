import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculatorModel } from '../models/calculator.ts'
import { addTool } from '../tools/add.ts'
import { createSession } from './agent.ts'

test('取消本轮保留旧历史，同一会话可以再次提问', async () => {
  const session = createSession(async () => '结果是 5')
  await session.send('第一轮')
  const before = session.getHistory()

  // send 返回的是还未完成的 Promise，先取消，再等它结束。
  const pending = session.send('取消这轮')
  session.cancel()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(session.getHistory(), before)

  session.cancel() // 空闲时取消不影响下一轮。
  assert.equal(await session.send('2 + 3'), '结果是 5')
  assert.deepEqual(session.getHistory(), [
    ...before,
    { role: 'user', content: '2 + 3' },
    { role: 'assistant', content: '结果是 5' },
  ])
})

test('取消后等待本轮结束，期间不允许并发提问', async () => {
  // 手动决定模拟模型何时返回，避免测试依赖计时器。
  const reply = Promise.withResolvers<string>()
  const session = createSession(() => reply.promise)
  const pending = session.send('2 + 3')
  session.cancel()
  session.cancel()

  await assert.rejects(session.send('新问题'), /当前会话正在处理/)
  reply.resolve('结果是 5')
  await assert.rejects(pending, { name: 'AbortError' })
  assert.deepEqual(session.getHistory(), [])
})

test('等待模型时取消，收到加法请求也不执行，下一轮照常计算', async t => {
  const add = t.mock.fn(addTool.execute)
  const session = createSession(calculatorModel, new Map([['add', add]]))

  const pending = session.send('2 + 3')
  session.cancel()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(add.mock.callCount(), 0)
  assert.deepEqual(session.getHistory(), [])

  assert.equal(await session.send('2 + 3'), '结果是 5')
  assert.equal(add.mock.callCount(), 1)
})

test('第一个工具执行后取消，跳过同一批中的第二个工具', async t => {
  const add = t.mock.fn(addTool.execute)
  const tools = new Map([['add', add]])
  const session = createSession(async () => [
    { id: 'A', name: 'add', input: { a: 2, b: 3 } },
    { id: 'B', name: 'add', input: { a: 4, b: 5 } },
  ], tools, [], () => session.cancel())

  await assert.rejects(session.send('算两道题'), { name: 'AbortError' })
  assert.equal(add.mock.callCount(), 1)
  assert.deepEqual(session.getHistory(), [])
})

test('本步工具执行后取消，不再发起下一次模型请求', async t => {
  const model = t.mock.fn(calculatorModel)
  const tools = new Map([['add', addTool.execute]])
  const session = createSession(model, tools, [], () => session.cancel())

  await assert.rejects(session.send('2 + 3'), { name: 'AbortError' })
  assert.equal(model.mock.callCount(), 1)
  assert.deepEqual(session.getHistory(), [])
})
