# Mini Harness

用 TypeScript 写一个终端智能体。先让 CLI 调用独立的 `runAgent()`，再在核心里加入消息历史和工具调用。以后桌面端可以通过主进程调用同一个 `runAgent()`。

## 使用真实模型

在本地 `.env` 或终端环境中设置 `OPENCODE_GO_API_KEY`，通过 OpenCode Go 使用 DeepSeek V4.1 Flash。

```sh
npm start -- --go "请调用 add 工具计算 17 + 25，只回答结果"
```

从 `src/models/opencode-go.ts` 的 `serializeMessage()` 开始读。它把核心保存的请求和工具结果转换成 Chat Completions 的 `tool_calls` 与 `tool_call_id`。CLI 负责选择适配器，`runAgent()` 负责执行工具和继续下一轮。运行 `npm start -- "2 + 3"` 可以用本地模型观察同一套循环。

## 保存并恢复对话

先进入包含 `package.json` 的 `mini-harness` 目录，再运行以下命令。

```sh
npm start -- --go --chat --save
```

每轮回答完成后会保存到当前目录的 `.mini-harness-session.json`。输入 `/exit` 退出，再次运行同一条命令，就会载入上一次的会话 ID 和消息历史。想在内存中开一段新对话时，运行 `npm start -- --go --chat`。

## 跑通第一个版本

在这个目录使用 Node.js 24 或更新版本运行以下命令。

```sh
npm install
npm start -- "你好"
npm run check
```

CLI 应输出 `收到：你好`，类型检查应通过。直接运行 `npm start` 应显示用法，并以状态码 1 退出。

```text
src/
├── cli.ts          读取命令行参数，注入模型，打印结果
├── core/agent.ts   定义消息和模型接口，执行一次模型请求
└── models/echo.ts  本地回显模型，供开发时验证调用链
```

读代码时从 `cli.ts` 的 `runAgent(prompt, echoModel)` 开始。`echoModel` 是入口传进去的函数，`runAgent` 按 `Model` 接口调用它。测试代码和未来的桌面主进程也可以直接调用 `runAgent()`。

## 自己完成下一步

1. 新建 `src/models/uppercase.ts`。导入 `Model` 类型，写一个返回最后一条消息大写文本的 `uppercaseModel`。在 `cli.ts` 中把传给 `runAgent` 的模型换成它。验收命令 `npm start -- "hello"` 应输出 `HELLO`，`npm run check` 应通过。
2. 新建 `src/tools/add.ts`，写一个从 `unknown` 校验出两个有限数字、计算并返回结果的函数。把模型回复从一个字符串改为能表示文本和工具调用的内容块，让本地模型第一步返回 `add` 调用，第二步读取工具结果。
3. 把 `runAgent` 改成有上限的循环。每次把完整历史传给模型，保存回复。遇到工具调用就从 CLI 传入的工具表里查找并执行，把带有对应调用 ID 的结果放进下一条消息。本次回复没有工具调用时，返回文本。验收命令 `npm start -- "请用 add 算 2 + 3"` 应输出 `结果是 5`，未知工具名应报错，重复请求工具应在达到次数上限时退出。
4. 本地流程跑通后，对照 `src/models/opencode-go.ts` 学习如何实现真实模型适配器。模型适配器负责 HTTP 和消息格式转换，CLI 负责选择使用哪个模型。后续加桌面界面时，把界面请求交给主进程，再由主进程调用 `runAgent()`。
