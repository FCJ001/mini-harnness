import { createInterface } from 'node:readline'
import { Context } from './cordis/context.ts'
import type { Listener } from './cordis/events.ts'
import { agentLoopPlugin, createSession } from './core/agent.ts'
import { loadSession, saveSession } from './core/session-file.ts'
import { systemPromptPlugin } from './core/system-prompt.ts'
import { toolsPlugin } from './core/tools.ts'
import { calculatorModel } from './models/calculator.ts'
import { createOpenCodeGoModel } from './models/opencode-go.ts'
import { addPlugin } from './tools/add.ts'
import { countCharsTool } from './tools/count-chars.ts'
import { readFilePlugin } from './tools/read-file.ts'

const args = process.argv.slice(2)
let useOpenCodeGo = false
let trace = false
let toolNames: string[] | undefined
let systemInstructions = ''

while (args[0] !== undefined) {
  const flag = args[0]

  if (flag === '--go') {
    useOpenCodeGo = true
  } else if (flag === '--trace') {
    trace = true
  } else if (flag.startsWith('--tools=')) {
    toolNames = flag.slice('--tools='.length).split(',').map(name => name.trim()).filter(Boolean)
  } else if (flag.startsWith('--system=')) {
    systemInstructions = flag.slice('--system='.length)
  } else {
    break
  }

  args.shift()
}

const prompt = args.join(' ').trim()
const sessionPath = '.mini-harness-session.json'
const saveHistory = prompt === '--chat --save'
const saved = saveHistory ? await loadSession(sessionPath) : undefined

const ctx = new Context()

try {
  // 两个插件都先声明依赖，工具表准备好后再启动。
  ctx.plugin({
    inject: ['tools'],
    apply: addPlugin,
  })
  ctx.plugin({
    inject: ['tools'],
    apply: readFilePlugin,
  })
  ctx.plugin(toolsPlugin)
  const registry = ctx.tools
  ctx.effect(() => registry.register(countCharsTool))
  const tools = toolNames === undefined ? registry : registry.scope(toolNames)

  ctx.plugin(systemPromptPlugin)

  if (systemInstructions.trim()) {
    ctx.effect(() => ctx.systemPrompt.section({
      name: 'cli:instructions',
      order: 10,
      text: systemInstructions,
    }))
  }

  ctx.plugin({
    inject: ['tools', 'systemPrompt'],
    apply(modelCtx) {
      const model = useOpenCodeGo
        ? createOpenCodeGoModel(
            () => tools.list(),
            saved?.id,
            () => modelCtx.systemPrompt.assemble(),
          )
        : calculatorModel

      modelCtx.provide('llm', model)
    },
  })
  const model = ctx.llm

  const onToolResult: Listener = event => ctx.emit('tools/result', event)

  if (trace) {
    ctx.plugin(traceCtx => {
      traceCtx.on('tools/result', event => {
        console.error(`${event.name} -> ${event.result}`)
      })
    })
  }

  // 加载插件，注册 AgentLoop 服务。
  ctx.plugin(agentLoopPlugin)

  // 单次提问和聊天都使用插件提供的循环。
  const session = createSession(
    model,           // 使用哪个模型
    tools,           // 当前会话可用的工具
    saved?.messages, // 上次保存的聊天记录
    onToolResult,    // 工具执行完成后的回调
    ctx.agentLoop,   // 插件注册的 AgentLoop 实例
  )

  if (prompt === '--chat' || saveHistory) {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: '你> ',
    })

    // 等待模型时，输入流可能已经关闭。
    let showPrompt = process.stdin.isTTY === true
    rl.once('close', () => {
      showPrompt = false
    })

    try {
      if (showPrompt) rl.prompt()

      for await (const line of rl) {
        const question = line.trim()
        if (question === '/exit') break

        if (question) {
          const answer = await session.send(question)

          if (saved) {
            await saveSession(sessionPath, {
              ...saved,
              messages: session.getHistory(),
            })
          }

          console.log(answer)
        }

        if (showPrompt) rl.prompt()
      }
    } finally {
      rl.close()
    }
  } else if (prompt) {
    // 单次提问也使用上面创建好的会话。
    console.log(await session.send(prompt))
  } else {
    console.error('用法 npm start -- [--go] [--trace] [--tools=名称,名称] [--system=规则] "你的问题" 或 npm start -- [--go] [--trace] [--tools=名称,名称] [--system=规则] --chat [--save]')
    process.exitCode = 1
  }
} finally {
  // CLI 退出时，卸载插件并清理工具注册。
  ctx.dispose()
}
