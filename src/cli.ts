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
let stream = false
let toolNames: string[] | undefined
let systemInstructions = ''

while (args[0] !== undefined) {
  const flag = args[0]

  if (flag === '--go') {
    useOpenCodeGo = true
  } else if (flag === '--stream') {
    stream = true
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

// 流式输出目前只支持 OpenCode Go，沿用普通模式的工具范围。
if (stream && !useOpenCodeGo) {
  console.error('--stream 需要配合 --go 使用')
  process.exit(1)
}

function printAnswer(answer: string) {
  if (!stream) {
    console.log(answer)
  } else if (!answer.endsWith('\n')) {
    // 流式模式已经逐段打印过正文，只补一个换行。
    console.log()
  }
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
            stream ? text => process.stdout.write(text) : undefined,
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

    // 回答中按 Ctrl+C 只取消本轮，等待输入时按 Ctrl+C 退出聊天。
    let answering = false
    rl.on('SIGINT', () => {
      if (answering) {
        session.cancel()
      } else {
        rl.close()
      }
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
          let answer: string | undefined
          answering = true

          try {
            answer = await session.send(question)
          } catch (error) {
            // 只处理取消，超时和其他错误继续向外抛出。
            if (!(error instanceof Error && error.name === 'AbortError')) throw error
            console.log('\n已取消本次回答')
          } finally {
            answering = false
          }

          // 取消后跳过保存和打印，继续等待下一次提问。
          if (answer !== undefined) {
            if (saved) {
              await saveSession(sessionPath, {
                ...saved,
                messages: session.getHistory(),
              })
            }
            printAnswer(answer)
          }
        }

        if (showPrompt) rl.prompt()
      }
    } finally {
      rl.close()
    }
  } else if (prompt) {
    // 单次提问没有 readline，直接监听进程的 Ctrl+C 信号。
    const onInterrupt = () => session.cancel()
    process.on('SIGINT', onInterrupt)

    try {
      const answer = await session.send(prompt)
      printAnswer(answer)
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) throw error

      console.error('\n已取消本次回答')
      // 让程序完成下方的清理后再退出。
      process.exitCode = 130
    } finally {
      process.off('SIGINT', onInterrupt)
    }
  } else {
    console.error('用法 npm start -- [--go] [--trace] [--tools=名称,名称] [--system=规则] "你的问题" 或将问题换成 --chat [--save]')
    console.error('流式示例 npm start -- --go --stream --trace --tools=add "请调用 add 计算 2 + 3"')
    process.exitCode = 1
  }
} finally {
  // CLI 退出时，卸载插件并清理工具注册。
  ctx.dispose()
}
