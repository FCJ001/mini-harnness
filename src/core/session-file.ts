import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { Message } from './agent.ts'

export type SavedSession = {
  version: 1
  id: string
  messages: readonly Message[]
}

function isMessage(value: unknown): value is Message {
  if (typeof value !== 'object' || value === null || !('role' in value) ||
      !('content' in value) || typeof value.content !== 'string') return false

  if (value.role === 'user') return true
  if (value.role === 'tool') return 'toolCallId' in value && typeof value.toolCallId === 'string'
  if (value.role !== 'assistant') return false
  if (!('toolCall' in value)) return true

  const call = value.toolCall
  return typeof call === 'object' && call !== null &&
    'id' in call && typeof call.id === 'string' &&
    'name' in call && typeof call.name === 'string' && 'input' in call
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
