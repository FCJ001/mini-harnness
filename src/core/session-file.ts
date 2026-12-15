import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { Message } from './agent.ts'

export type SavedSession = {
  version: 1
  id: string
  messages: readonly Message[]
}

// 单工具和多工具消息共用这套检查。具体参数由对应的工具校验。
function isToolCall(call: unknown): boolean {
  return (
    typeof call === 'object' && call !== null &&
    'id' in call && typeof call.id === 'string' && call.id.trim() !== '' &&
    'name' in call && typeof call.name === 'string' && call.name.trim() !== '' &&
    'input' in call
  )
}

function isMessage(value: unknown): value is Message {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('role' in value) ||
    !('content' in value) ||
    typeof value.content !== 'string'
  ) {
    return false
  }

  if (value.role === 'user') return true
  if (value.role === 'tool') {
    return 'toolCallId' in value && typeof value.toolCallId === 'string'
  }
  if (value.role !== 'assistant') return false

  // 兼容旧快照的单个调用，同一条消息只能使用一种格式。
  if ('toolCall' in value) {
    return !('toolCalls' in value) && isToolCall(value.toolCall)
  }

  if ('toolCalls' in value) {
    const calls = value.toolCalls
    if (!Array.isArray(calls) || calls.length === 0) return false
    if (!calls.every(isToolCall)) return false

    // 同一批调用的 ID 不能重复，否则结果无法一一配对。
    const ids = calls.map(call => call.id)
    return new Set(ids).size === calls.length
  }

  // 普通助手回复没有工具调用。
  return true
}

export async function loadSession(path: string): Promise<SavedSession> {
  let json: string
  try {
    json = await readFile(path, 'utf8')
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, id: `ses_${randomUUID()}`, messages: [] }
    }
    throw error
  }

  // 文件内容来自运行时，读入后先检查格式再交给会话。
  const value: unknown = JSON.parse(json)
  if (typeof value !== 'object' || value === null ||
      !('version' in value) || value.version !== 1 ||
      !('id' in value) || typeof value.id !== 'string' || !value.id ||
      !('messages' in value) || !Array.isArray(value.messages) || !value.messages.every(isMessage)) {
    throw new Error(`无法读取会话快照：${path}`)
  }
  return { version: 1, id: value.id, messages: value.messages }
}

export async function saveSession(path: string, session: SavedSession): Promise<void> {
  const json = JSON.stringify(session, null, 2) + '\n'
  const tempPath = `${path}.${randomUUID()}.tmp`

  // 先写完整的临时文件，再替换上一次成功保存的快照。
  try {
    await writeFile(tempPath, json, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await rename(tempPath, path)
  } finally {
    await rm(tempPath, { force: true })
  }
}
