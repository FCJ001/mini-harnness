import { createInterface } from 'node:readline'
import { Context } from './cordis/context.ts'
import { createSession, runAgent } from './core/agent.ts'
import { loadSession, saveSession } from './core/session-file.ts'
import { toolsPlugin } from './core/tools.ts'
import { calculatorModel } from './models/calculator.ts'
import { createOpenCodeGoModel } from './models/opencode-go.ts'
import { addPlugin } from './tools/add.ts'
import { countCharsTool } from './tools/count-chars.ts'

const args = process.argv.slice(2)
const useOpenCodeGo = args[0] === '--go'
const prompt = (useOpenCodeGo ? args.slice(1) : args).join(' ').trim()
const sessionPath = '.mini-harness-session.json'
const saveHistory = prompt === '--chat --save'
const saved = saveHistory ? await loadSession(sessionPath) : undefined

const ctx = new Context()

try {
  // 先提供工具表，再加载需要它的 add 插件。
  ctx.plugin(toolsPlugin)
  const tools = ctx.tools
  ctx.plugin(addPlugin)
  ctx.effect(() => tools.register(countCharsTool))

  const model = useOpenCodeGo
      ? createOpenCodeGoModel(() => tools.list(), saved?.id)
      : calculatorModel

  if (prompt === '--chat' || saveHistory) {
    const session = createSession(model, tools, saved?.messages)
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
    console.log(await runAgent(prompt, model, tools))
  } else {
    console.error('用法 npm start -- [--go] "你的问题" 或 npm start -- [--go] --chat [--save]')
    process.exitCode = 1
  }
} finally {
  // CLI 退出时，卸载插件并清理工具注册。
  ctx.dispose()
}
