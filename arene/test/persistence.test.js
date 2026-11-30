import assert from 'node:assert/strict'
import test from 'node:test'

import { mulberry32 } from '../src/sim/engine.js'

const persistence = await import('../src/ga/persistence.js').catch(() => null)

test('mulberry32 can resume from its exact internal state', () => {
  const original = mulberry32(123456)
  original()
  original()

  assert.equal(typeof original.getState, 'function')
  const state = original.getState()
  const expected = [original(), original(), original()]
  const resumed = mulberry32(state)

  assert.deepEqual([resumed(), resumed(), resumed()], expected)
})

test('checkpoint round-trip preserves evolution and record genomes', () => {
  assert.equal(typeof persistence?.createCheckpoint, 'function')
  assert.equal(typeof persistence?.restoreCheckpoint, 'function')

  const population = [new Float32Array([1, 2]), new Float32Array([3, 4])]
  const bestGenome = new Float32Array([5, 6])
  const recordGenome = new Float32Array([7, 8])
  const checkpoint = persistence.createCheckpoint(
    {
      evolution: {
        generation: 42,
        rngState: 987654321,
        population,
        history: [{ gen: 41, best: 900, mean: 700 }],
        bestEver: {
          genome: bestGenome,
          fitness: 900,
          generation: 41,
          seed: 11,
          waves: 4,
        },
      },
      records: [
        {
          id: 3,
          genome: recordGenome,
          seed: 11,
          generation: 41,
          fitness: 900,
          waves: 4,
        },
      ],
    },
    1234
  )

  population[0][0] = 99
  bestGenome[0] = 99
  recordGenome[0] = 99

  const restored = persistence.restoreCheckpoint(checkpoint)

  assert.equal(restored.savedAt, 1234)
  assert.equal(restored.evolution.generation, 42)
  assert.equal(restored.evolution.rngState, 987654321)
  assert.deepEqual(Array.from(restored.evolution.population[0]), [1, 2])
  assert.deepEqual(Array.from(restored.evolution.bestEver.genome), [5, 6])
  assert.deepEqual(Array.from(restored.records[0].genome), [7, 8])
})

test('checkpoint rejects an incompatible save format', () => {
  assert.equal(typeof persistence?.restoreCheckpoint, 'function')
  assert.equal(persistence.restoreCheckpoint({ format: -1 }), null)
})
