import type { Model } from '../core/agent.ts'

export const echoModel: Model = async messages => {
  const lastMessage = messages.at(-1)
  if (!lastMessage) throw new Error('缺少消息')
  return `收到：${lastMessage.content}`
}
