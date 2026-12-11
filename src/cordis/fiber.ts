export type Disposer = () => undefined

export class Fiber {
    #disposers = new Set<Disposer>()
    #disposed = false

    constructor(parent?: Fiber) {
        if (parent) {
            // 父插件卸载时，也卸载当前插件。
            const detach = parent.effect(() => () => this.dispose())

            // 当前插件先卸载时，撤销这条关联。
            this.effect(() => detach)
        }
    }

    effect(start: () => Disposer): Disposer {
        if (this.#disposed) {
            throw new Error('无法在已卸载的插件中注册')
        }

        // 现在执行 start，拿到以后才执行的清理函数。
        const stop = start()

        const dispose = (): undefined => {
            if (this.#disposers.delete(dispose)) {
                stop()
            }
        }

        this.#disposers.add(dispose)
        return dispose
    }

    dispose(): undefined {
        if (this.#disposed) return
        this.#disposed = true

        const errors: unknown[] = []

        // 后注册的资源可能依赖先注册的资源，所以倒序清理。
        for (const dispose of [...this.#disposers].reverse()) {
            try {
                dispose()
            } catch (error) {
                errors.push(error)
            }
        }

        if (errors.length > 0) {
            throw new AggregateError(errors, '插件卸载时清理失败')
        }
    }
}