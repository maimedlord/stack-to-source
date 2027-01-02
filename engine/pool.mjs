import { Worker } from 'node:worker_threads'

// One outstanding job per worker. Parser errors and heap/time limits are
// local to a job. A failed batch is retried in smaller pieces by the caller.
export class Parser {
  constructor(memory) {
    this.memory = memory
  }
  async run(task, inputs, title, journeys) {
    if (this.closed || this.busy) throw Error('Parser unavailable')
    const w = (this.worker ??= new Worker(new URL('../dist/engine/analyzer.mjs', import.meta.url), {
      execArgv: [],
      resourceLimits: {
        maxOldGenerationSizeMb: this.memory,
        maxYoungGenerationSizeMb: Math.max(4, Math.min(16, Math.floor(this.memory / 12))),
      },
    }))
    this.busy = true
    return new Promise((resolve) => {
      const clear = () => {
        clearTimeout(timer)
        w.removeListener('message', result)
        w.removeListener('error', fail)
        w.removeListener('exit', fail)
        this.busy = false
      }
      const result = (msg) => {
        clear()
        resolve(msg.value ?? null)
      }
      const fail = () => {
        clear()
        this.worker = null
        w.on('error', () => {})
        void w.terminate()
        resolve(null)
      }
      const timer = setTimeout(fail, task === 'graph' ? 90000 : 20000)
      w.once('message', result)
      w.once('error', fail)
      w.once('exit', fail)
      w.postMessage({ task, inputs, title, journeys })
    })
  }
  release() {
    if (!this.busy && this.worker) {
      const spare = this.worker
      this.worker = undefined
      void spare.terminate()
    }
  }
  async close() {
    this.closed = true
    await this.worker?.terminate()
  }
}
