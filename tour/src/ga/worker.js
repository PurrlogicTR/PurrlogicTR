import { evaluateGenome } from './worker-evaluation.js'

let workerId = -1

self.onmessage = (event) => {
  const message = event.data
  if (message.type === 'init') {
    workerId = message.workerId
    return
  }
  if (message.type !== 'eval') return

  for (const job of message.jobs) {
    let lastSnapshotAt = 0
    const result = evaluateGenome({
      genome: new Float32Array(job.genome),
      seeds: job.seeds,
      onSnapshot: job.emitSnapshots
        ? (snapshot) => {
            const now = performance.now()
            if (now - lastSnapshotAt <= 90) return
            lastSnapshotAt = now
            self.postMessage({
              type: 'snapshot',
              workerId,
              genomeIndex: job.index,
              snap: snapshot,
            })
          }
        : null,
    })
    self.postMessage({
      type: 'result',
      workerId,
      jobId: job.jobId,
      index: job.index,
      ...result,
    })
  }
}
