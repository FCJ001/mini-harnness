import type { Model } from '../core/agent.ts'

export const uppercaseModel: Model = async messages => {
    const lastMessage = messages.at(-1)
    if (!lastMessage) throw new Error('缺少消息')

    // 在这里返回大写文本
    return `测试成功
    `
}