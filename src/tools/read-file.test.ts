import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Context } from '../cordis/context.ts'
import type { Listener } from '../cordis/events.ts'
import { agentLoopPlugin, createSession, type Model } from '../core/agent.ts'
import { toolsPlugin } from '../core/tools.ts'
import { readFilePlugin } from './read-file.ts'

test('模型请求一次 read_file，收到 README 正文后回答标题', async t => {
  const ctx = new Context()
  t.after(() => ctx.dispose())
  ctx.plugin(toolsPlugin)
  ctx.plugin(readFilePlugin)
  ctx.plugin(agentLoopPlugin)

  // 只模拟模型。工具注册、文件读取和 AgentLoop 都使用项目代码。
  const model: Model = async messages => {
    const last = messages.at(-1)
    assert.ok(last)
    console.log('模型收到', last.role)

    if (last.role === 'user') {
      return { id: 'A', name: 'read_file', input: { path: 'README.md' } }
    }

    // 第二次请求要带回调用 A 的完整结果。
    assert.equal(last.role, 'tool')
    assert.equal(last.toolCallId, 'A')
    assert.equal(last.content, readFileSync(new URL('../../README.md', import.meta.url), 'utf8'))
    return '文件标题是 ' + last.content.split(/\r?\n/)[0]
  }

  const notify: Listener = event => ctx.emit('tools/result', event)
  const session = createSession(model, ctx.tools, [], notify, ctx.agentLoop)
  const answer = await session.send('请读取 README.md 的标题')
  console.log(answer)

  assert.equal(answer, '文件标题是 # Mini Harness')
  assert.deepEqual(session.getHistory().map(m => m.role), ['user', 'assistant', 'tool', 'assistant'])
})
