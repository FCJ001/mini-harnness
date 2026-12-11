import type { Disposer } from './fiber.ts'

export type ToolResultEvent = { name: string; result: string }
export type Listener = (event: ToolResultEvent) => void

export type ToolExecution = { name: string; input: unknown }
export type ToolNext = () => string

type EventHandlers = {
    'tools/result': Listener
    'tools/execute': (event: ToolExecution, next: ToolNext) => string
}

export type EventName = keyof EventHandlers
export type EventListener<Name extends EventName> = EventHandlers[Name]

export class Events {
    #listeners: { [Name in EventName]: Set<{ listener: EventListener<Name> }> } = {
        'tools/result': new Set(),
        'tools/execute': new Set(),
    }

    on<Name extends EventName>(name: Name, listener: EventListener<Name>): Disposer {
        const listeners = this.#listeners[name]
        const entry = { listener }
        listeners.add(entry)

        return () => {
            listeners.delete(entry)
        }
    }

    emit(name: 'tools/result', event: ToolResultEvent): void {
        for (const { listener } of [...this.#listeners[name]]) {
            listener(event)
        }
    }

    waterfall(name: 'tools/execute', event: ToolExecution, run: ToolNext): string {
        const listeners = [...this.#listeners[name]]

        const dispatch = (index: number): string => {
            const entry = listeners[index]
            if (!entry) return run()

            let called = false
            const next = () => {
                if (called) throw new Error('next() 只能调用一次')
                called = true
                return dispatch(index + 1)
            }

            return entry.listener(event, next)
        }

        return dispatch(0)
    }
}
