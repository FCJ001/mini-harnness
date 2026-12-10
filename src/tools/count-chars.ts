import type { ToolDefinition } from '../core/tools.ts'

export const countCharsTool: ToolDefinition = {
    name: 'count_chars',
    description: '统计文字包含的 Unicode 码点数量，空格也计入',
    parameters: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
    },
    execute(input) {
        if (typeof input !== 'object' || input === null || !('text' in input) || typeof input.text !== 'string') {
            throw new Error('count_chars 需要字符串参数 text')
        }
        // 展开字符串时按 Unicode 码点计数，例如 😀 计为一个。
        return String([...input.text].length)
    },
}
