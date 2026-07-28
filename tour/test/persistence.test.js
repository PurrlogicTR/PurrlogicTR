import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_DEPTH_CONFIG, createProtocolState } from '../src/ga/depth-protocol.js'
import { SAVE_FORMAT, exportSession, importSession } from '../src/ga/persistence.js'

function values(genome) {
  return [...genome]
}

test('V8 export and import preserve genomes and protocol state exactly', () => {
  const populationGenome = new Float32Array([Math.PI, -0.125, 99.5])
  const championGenome = new Float32Array([0.1, 0.2, 0.3])
  const protocol = {
    ...createProtocolState({ config: DEFAULT_DEPTH_CONFIG, rngSeed: 9988 }),
    activeTrainingMs: 123456,
    baselineGenome: populationGenome.slice(),
    validationBest: {
      generation: 10,
      genome: championGenome.slice(),
      seed: 42,
      validation: { medianFloors: 12, p25Floors: 7 },
    },
    validationHistory: [{ generation: 10, medianFloors: 12, p25Floors: 7 }],
  }
  const state = {
    generation: 11,
    population: [populationGenome],
    history: [{ gen: 10, best: 12000, mean: 9000, floors: 12 }],
    records: [{ generation: 10, genome: championGenome, seed: 42, floors: 12, fitness: 12000 }],
    bestEver: { generation: 10, genome: championGenome, seed: 42, floors: 12, fitness: 12000 },
    lineage: { sourceFormat: 7, sourceGeneration: 2027 },
    protocol,
  }

  const exported = exportSession(state)
  const imported = importSession(exported)

  assert.equal(SAVE_FORMAT, 8)
  assert.equal(exported.format, 8)
  assert.deepEqual(values(imported.population[0]), values(populationGenome))
  assert.deepEqual(values(imported.bestEver.genome), values(championGenome))
  assert.deepEqual(values(imported.protocol.baselineGenome), values(populationGenome))
  assert.deepEqual(values(imported.protocol.validationBest.genome), values(championGenome))
  assert.equal(imported.protocol.rngState, 9988)
  assert.deepEqual(imported.lineage, state.lineage)
})

test('V7 import creates a clean V8 fork instead of mixing old records', () => {
  const legacy = {
    format: 7,
    exportedAt: '2026-07-28T18:36:00.000Z',
    generation: 2027,
    population: [[1, 2, 3]],
    history: [{ gen: 2026 }],
    records: [{ generation: 1813, genome: [4, 5, 6] }],
    bestEver: { generation: 1813, genome: [4, 5, 6] },
  }

  const imported = importSession(legacy)

  assert.equal(imported.generation, 0)
  assert.deepEqual(values(imported.population[0]), [1, 2, 3])
  assert.deepEqual(imported.history, [])
  assert.deepEqual(imported.records, [])
  assert.equal(imported.bestEver, null)
  assert.equal(imported.migratedFromV7, true)
  assert.equal(imported.lineage.sourceGeneration, 2027)
})
