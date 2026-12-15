import type { AgentLoop, Model } from '../core/agent.ts'
import type { SystemPrompt } from '../core/system-prompt.ts'
import type { ToolRegistry } from '../core/tools.ts'
import { Fiber, type Disposer } from './fiber.ts'
import {
    Events,
    type EventListener,
    type EventName,
    type ToolExecution,
    type ToolNext,
    type ToolResultEvent,
} from './events.ts'

type Services = {
    tools: ToolRegistry
    llm: Model
    systemPrompt: SystemPrompt
    agentLoop: AgentLoop
}

type Apply = (ctx: Context) => undefined

type Plugin = {
    inject: readonly (keyof Services)[]
    apply: Apply
}

type ContextState = {
    services: Partial<Services>
    waiting: Set<() => void>
    events: Events
}

export class Context {
    #fiber: Fiber
    #state: ContextState

    constructor(
        fiber = new Fiber(),
        state: ContextState = { services: {}, waiting: new Set(), events: new Events() },
    ) {
        this.#fiber = fiber
        this.#state = state
    }

    get tools(): ToolRegistry {
        const tools = this.#state.services.tools
        if (!tools) throw new Error('服务尚未注册：tools')
        return tools
    }

    get llm(): Model {
        const llm = this.#state.services.llm
        if (!llm) throw new Error('服务尚未注册：llm')
        return llm
    }

    get systemPrompt(): SystemPrompt {
        const prompt = this.#state.services.systemPrompt
        if (!prompt) throw new Error('服务尚未注册：systemPrompt')
        return prompt
    }

    get agentLoop(): AgentLoop {
        const loop = this.#state.services.agentLoop
        if (!loop) throw new Error('服务尚未注册：agentLoop')
        return loop
    }

    provide<K extends keyof Services>(name: K, service: Services[K]): Disposer {
        const unregister = this.effect(() => {
            if (this.#state.services[name] !== undefined) {
                throw new Error(`服务已注册：${name}`)
            }

            this.#state.services[name] = service
            return () => {
                delete this.#state.services[name]
            }
        })

        // 服务放进去后，让等待中的插件重新检查依赖。
        for (const resume of [...this.#state.waiting]) {
            try {
                resume()
            } catch (error) {
                console.error('等待服务的插件启动失败', error)
            }
        }

        return unregister
    }

    plugin(plugin: Apply | Plugin): Fiber {
        const { apply, inject } = typeof plugin === 'function'
            ? { apply: plugin, inject: [] }
            : plugin

        const fiber = new Fiber(this.#fiber)
        const child = new Context(fiber, this.#state)

        const start = () => {
            try {
                apply(child)
            } catch (error) {
                try {
                    fiber.dispose()
                } catch (cleanupError) {
                    throw new AggregateError([error, cleanupError], '插件加载失败且清理出错')
                }
                throw error
            }
        }

        const ready = () => inject.every(name => this.#state.services[name] !== undefined)

        if (ready()) {
            start()
            return fiber
        }

        const resume = () => {
            // 依赖齐了就从等待清单移除，然后启动。
            if (ready() && this.#state.waiting.delete(resume)) start()
        }

        child.effect(() => {
            this.#state.waiting.add(resume)
            return () => {
                this.#state.waiting.delete(resume)
            }
        })

        return fiber
    }

    on<Name extends EventName>(name: Name, listener: EventListener<Name>): Disposer {
        return this.effect(() => this.#state.events.on(name, listener))
    }

    emit(name: 'tools/result', event: ToolResultEvent): void {
        this.#state.events.emit(name, event)
    }

    waterfall(name: 'tools/execute', event: ToolExecution, run: ToolNext): string {
        return this.#state.events.waterfall(name, event, run)
    }

    effect(start: () => Disposer): Disposer {
        return this.#fiber.effect(start)
    }

    dispose(): void {
        this.#fiber.dispose()
    }
}