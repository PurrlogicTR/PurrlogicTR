import test from 'node:test'
import assert from 'node:assert/strict'

import { randomTeamGenome } from '../src/sim/brain.js'
import { mulberry32, runTower } from '../src/sim/engine.js'
import { evaluateGenome } from '../src/ga/worker-evaluation.js'

test('worker evaluation returns each seed result and exact aggregates', () => {
  const genome = randomTeamGenome(mulberry32(42))
  const seeds = [11, 22]
  const expected = seeds.map((seed) => runTower(genome, seed))
  const result = evaluateGenome({ genome, seeds })

  assert.deepEqual(
    result.runs.map(({ seed, fitness, floors }) => ({ seed, fitness, floors })),
    expected.map((run, index) => ({
      seed: seeds[index],
      fitness: run.fitness,
      floors: run.floors,
    }))
  )
  assert.equal(result.fitness, expected.reduce((sum, run) => sum + run.fitness, 0) / 2)
  assert.equal(result.floors, Math.max(...expected.map((run) => run.floors)))
})
