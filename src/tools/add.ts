import type { Context } from '../cordis/context.ts'
import type { ToolDefinition } from '../core/tools.ts'

export function add(input: unknown): string {
    if (typeof input !== 'object' || input === null || !('a' in input) || !('b' in input)) {
        throw new Error('add 需要 a 和 b')
    }

    const { a, b } = input
    if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) {
        throw new Error('a 和 b 必须是有限数字')
    }

    return String(a + b)
}

export const addTool: ToolDefinition = {
    name: 'add',
    description: '计算两个数的和',
    parameters: {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
    },
    execute: add,
}

export function addPlugin(ctx: Context): undefined {
    ctx.effect(() => {
        const unregister = ctx.tools.register(addTool)
        return unregister
    })
}