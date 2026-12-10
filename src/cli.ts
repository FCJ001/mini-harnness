import { createInterface } from 'node:readline'
import { createSession, runAgent } from './core/agent.ts'
import { loadSession, saveSession } from './core/session-file.ts'
import { calculatorModel } from './models/calculator.ts'
import { createOpenCodeGoModel } from './models/opencode-go.ts'
import { addTool } from './tools/add.ts'
import { countCharsTool } from './tools/count-chars.ts'

const args = process.argv.slice(2)
const useOpenCodeGo = args[0] === '--go'
const prompt = (useOpenCodeGo ? args.slice(1) : args).join(' ').trim()
const sessionPath = '.mini-harness-session.json'
const saveHistory = prompt === '--chat --save'
const saved = saveHistory ? await loadSession(sessionPath) : undefined

// 用同一份工具定义生成模型的参数说明和本地执行表。
const toolDefinitions = [addTool, countCharsTool]
const model = useOpenCodeGo ? createOpenCodeGoModel(toolDefinitions, saved?.id) : calculatorModel
const tools = new Map(toolDefinitions.map(tool => [tool.name, tool.execute]))

if (prompt === '--chat' || saveHistory) {
  // 整个输入循环共用一个会话，后续问题才能读到前面的历史。
  const session = createSession(model, tools, saved?.messages)
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: '你> ',
  })
  // 等待模型期间，输入流可能结束。readline 关闭后调用 rl.prompt() 会报错。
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
          await saveSession(sessionPath, { ...saved, messages: session.getHistory() })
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
