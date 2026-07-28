import { runTower } from '../sim/engine.js'

export function evaluateGenome({ genome, seeds, onSnapshot = null }) {
  const runs = seeds.map((seed) => {
    const result = runTower(genome, seed, onSnapshot, 40, { emitEvents: false })
    return {
      seed,
      fitness: result.fitness,
      floors: result.floors,
      time: result.time,
      reason: result.reason,
    }
  })
  return {
    runs,
    fitness: runs.reduce((sum, run) => sum + run.fitness, 0) / runs.length,
    floors: Math.max(...runs.map((run) => run.floors)),
  }
}
