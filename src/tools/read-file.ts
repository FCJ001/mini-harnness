import {
    closeSync,
    constants,
    fstatSync,
    openSync,
    readFileSync,
} from 'node:fs'
import type { Context } from '../cordis/context.ts'
import type { ToolDefinition } from '../core/tools.ts'

// 定位到项目根目录的 README.md
const readme = new URL('../../README.md', import.meta.url)

// 限制文件最大为 64 KiB
const maxBytes = 64 * 1024

export function readFile(input: unknown): string {

    // 1. 检查传入的参数
    if (
        typeof input !== 'object' ||
        input === null ||
        !('path' in input)
    ) {
        throw new Error('read_file 需要 path 参数')
    }

    // 2. 目前只允许读取 README.md
    if (input.path !== 'README.md') {
        throw new Error('只允许读取 README.md')
    }

    // 3. 以只读方式打开文件，拒绝符号链接
    const fd = openSync(
        readme,
        constants.O_RDONLY | constants.O_NOFOLLOW
    )

    try {

        // 4. 获取文件信息
        const info = fstatSync(fd)

        // 检查是否为普通文件
        if (!info.isFile()) {
            throw new Error('需要普通文件')
        }

        // 检查文件大小
        if (info.size > maxBytes) {
            throw new Error('文件超过 64 KiB')
        }

        // 5. 读取并返回文件内容
        return readFileSync(fd, 'utf8')

    } finally {

        // 6. 无论成功还是失败，都关闭文件
        closeSync(fd)
    }
}

// 名称、描述和参数说明会发送给模型，执行函数留在本地。
export const readFileTool: ToolDefinition = {
    name: 'read_file',
    description: '读取当前项目根目录的 README.md，返回完整正文',
    parameters: {
        type: 'object',
        properties: {
            path: {
                type: 'string',
                enum: ['README.md'],
                description: '要读取的文件名',
            },
        },
        required: ['path'],
    },
    // 等 Agent 请求调用工具时，再执行 readFile。
    execute: readFile,
}

export function readFilePlugin(ctx: Context): undefined {
    ctx.effect(() => {
        // 加载插件时注册工具，卸载时由 Fiber 调用注销函数。
        const unregister = ctx.tools.register(readFileTool)
        return unregister
    })

    // 只统计 read_file 的返回内容。卸载插件时，ctx.on 会自动移除监听。
    ctx.on('tools/result', event => {
        if (event.name !== readFileTool.name) return

        const count = [...event.result].length
        console.error(`[read_file] 返回 ${count} 个字符`)
    })
}
