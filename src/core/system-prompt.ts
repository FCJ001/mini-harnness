import type { Context } from '../cordis/context.ts'
import type { Disposer } from '../cordis/fiber.ts'

type PromptSection = {
    name: string
    order: number
    text: string
}

export class SystemPrompt {
    #sections = new Map<string, PromptSection>()

    section(section: PromptSection): Disposer {
        const { name } = section
        if (this.#sections.has(name)) throw new Error(`提示词片段已注册：${name}`)

        const entry = { ...section, text: section.text.trim() }
        this.#sections.set(name, entry)

        return () => {
            if (this.#sections.get(name) === entry) this.#sections.delete(name)
        }
    }

    assemble(): string {
        return [...this.#sections.values()]
            .sort((a, b) => a.order - b.order)
            .map(section => section.text)
            .filter(Boolean)
            .join('\n\n')
    }
}

export function systemPromptPlugin(ctx: Context): undefined {
    ctx.provide('systemPrompt', new SystemPrompt())
}