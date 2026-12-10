import type { Model } from '../core/agent.ts'

// 用固定规则模拟模型请求加法工具，供本地练习时运行整个循环。
export const calculatorModel: Model = async messages => {
    const last = messages.at(-1)
    if (!last) throw new Error('缺少消息')
    if (last.role === 'tool') return `结果是 ${last.content}`

    const match = /^(?:请用 add 算\s*)?(-?\d+)\s*\+\s*(-?\d+)$/.exec(last.content.trim())
    if (!match) return '请输入 2 + 3 这样的整数加法'

    return {
        id: 'add-1',
        name: 'add',
        input: { a: Number(match[1]), b: Number(match[2]) },
    }
}
