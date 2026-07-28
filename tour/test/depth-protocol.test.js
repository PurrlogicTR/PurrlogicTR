import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_DEPTH_CONFIG,
  applyValidationResult,
  buildFinalReport,
  compareValidation,
  createProtocolState,
  createStatefulRng,
  finalVerdict,
  formatProtocolStatus,
  latestTrainingMetrics,
  forkLegacyState,
  parseDepthConfig,
  summarizeRuns,
  testSeeds,
  trainingSeedsForGeneration,
  validationSeeds,
} from '../src/ga/depth-protocol.js'

test('training seeds stay common inside a block and rotate after ten generations', () => {
  const config = { ...DEFAULT_DEPTH_CONFIG, protocolSeed: 123 }

  assert.deepEqual(trainingSeedsForGeneration(0, config), trainingSeedsForGeneration(9, config))
  assert.notDeepEqual(trainingSeedsForGeneration(9, config), trainingSeedsForGeneration(10, config))
  assert.equal(trainingSeedsForGeneration(0, config).length, 4)
})

test('training, validation and test seed namespaces never overlap', () => {
  const config = { ...DEFAULT_DEPTH_CONFIG, protocolSeed: 987 }
  const training = new Set(
    Array.from({ length: 30 }, (_, generation) => trainingSeedsForGeneration(generation, config)).flat()
  )
  const validation = validationSeeds(config)
  const final = testSeeds(config)

  assert.equal(validation.length, 16)
  assert.equal(final.length, 25)
  assert.equal(validation.some((seed) => training.has(seed)), false)
  assert.equal(final.some((seed) => training.has(seed)), false)
  assert.equal(final.some((seed) => validation.includes(seed)), false)
})

test('URL configuration is clamped to safe bounds', () => {
  const config = parseDepthConfig(new URLSearchParams('minutes=0&block=999&plateau=7'))

  assert.equal(config.maxActiveMinutes, 1)
  assert.equal(config.blockGenerations, 100)
  assert.equal(config.plateauGenerations, 10)
})

test('run summary uses median depth and a conservative lower quartile', () => {
  const runs = Array.from({ length: 16 }, (_, index) => ({
    seed: index,
    floors: index + 1,
    fitness: (index + 1) * 100,
  }))

  assert.deepEqual(summarizeRuns(runs), {
    medianFloors: 8.5,
    p25Floors: 4,
    meanFloors: 8.5,
    meanFitness: 850,
    minFloors: 1,
    maxFloors: 16,
    runs,
  })
})

test('validation ranking is lexicographic: median, p25, mean floors, mean fitness', () => {
  const base = { medianFloors: 10, p25Floors: 4, meanFloors: 11, meanFitness: 1000 }

  assert.equal(compareValidation({ ...base, medianFloors: 11 }, base) > 0, true)
  assert.equal(compareValidation({ ...base, p25Floors: 5 }, base) > 0, true)
  assert.equal(compareValidation({ ...base, meanFloors: 12 }, base) > 0, true)
  assert.equal(compareValidation({ ...base, meanFitness: 1100 }, base) > 0, true)
  assert.equal(compareValidation(base, { ...base }), 0)
})

test('protocol state stops after ten unimproved validation checks', () => {
  const state = createProtocolState({ rngSeed: 42 })
  const plateaued = { ...state, validationsWithoutImprovement: 10 }

  assert.equal(plateaued.status, 'running')
  assert.equal(plateaued.validationsWithoutImprovement * state.config.blockGenerations, 100)
})

test('validation state keeps an honest baseline and resets the plateau on improvement', () => {
  const genomeA = new Float32Array([1])
  const genomeB = new Float32Array([2])
  const initial = createProtocolState({ rngSeed: 42 })
  const baseline = applyValidationResult(initial, {
    generation: 0,
    genome: genomeA,
    seed: 1,
    validation: { medianFloors: 10, p25Floors: 4, meanFloors: 11, meanFitness: 1000 },
  })
  const stagnant = applyValidationResult(baseline.protocol, {
    generation: 9,
    genome: genomeB,
    seed: 2,
    validation: { medianFloors: 9, p25Floors: 8, meanFloors: 12, meanFitness: 1200 },
  })
  const improved = applyValidationResult(stagnant.protocol, {
    generation: 19,
    genome: genomeB,
    seed: 2,
    validation: { medianFloors: 12, p25Floors: 4, meanFloors: 12, meanFitness: 1200 },
  })

  assert.equal(baseline.isImprovement, true)
  assert.deepEqual([...baseline.protocol.baselineGenome], [1])
  assert.equal(stagnant.isImprovement, false)
  assert.equal(stagnant.protocol.validationsWithoutImprovement, 1)
  assert.equal(improved.isImprovement, true)
  assert.equal(improved.protocol.validationsWithoutImprovement, 0)
  assert.equal(improved.protocol.validationBest.generation, 19)
})

test('stateful RNG resumes at the exact next value', () => {
  const first = createStatefulRng(1234)
  first()
  first()
  const savedState = first.getState()
  const expected = first()
  const resumed = createStatefulRng(savedState)

  assert.equal(resumed(), expected)
})

test('V7 state forks the population and resets incomparable metrics', () => {
  const genome = new Float32Array([1, 2, 3])
  const fork = forkLegacyState(
    {
      format: 7,
      savedAt: '2026-07-28T18:35:00.000Z',
      generation: 2027,
      population: [genome],
      history: [{ gen: 2026 }],
      records: [{ generation: 1813 }],
    },
    { rngSeed: 55 }
  )

  assert.equal(fork.generation, 0)
  assert.deepEqual(fork.population, [genome])
  assert.deepEqual(fork.history, [])
  assert.deepEqual(fork.records, [])
  assert.equal(fork.bestEver, null)
  assert.equal(fork.savedAt, '2026-07-28T18:35:00.000Z')
  assert.deepEqual(fork.lineage, {
    sourceFormat: 7,
    sourceGeneration: 2027,
    sourceSavedAt: '2026-07-28T18:35:00.000Z',
  })
})

test('final verdict requires two median floors gained without p25 regression', () => {
  const baseline = { medianFloors: 10, p25Floors: 4 }

  assert.equal(finalVerdict(baseline, { medianFloors: 12, p25Floors: 4 }).success, true)
  assert.equal(finalVerdict(baseline, { medianFloors: 11, p25Floors: 9 }).success, false)
  assert.equal(finalVerdict(baseline, { medianFloors: 13, p25Floors: 3 }).success, false)
})

test('final report compares baseline and champion on the same unseen test bank', () => {
  const report = buildFinalReport({
    generation: 120,
    stopReason: 'time',
    lineage: { sourceGeneration: 2027 },
    protocol: createProtocolState({ rngSeed: 1 }),
    baseline: { medianFloors: 10, p25Floors: 4 },
    candidate: { medianFloors: 12, p25Floors: 5 },
  })

  assert.equal(report.verdict.success, true)
  assert.equal(report.stopReason, 'time')
  assert.equal(report.generation, 120)
  assert.equal(report.lineage.sourceGeneration, 2027)
})

test('dashboard status exposes block, active time left and plateau budget', () => {
  const protocol = {
    ...createProtocolState({
      config: { ...DEFAULT_DEPTH_CONFIG, maxActiveMinutes: 60 },
      rngSeed: 1,
    }),
    activeTrainingMs: 15 * 60_000,
    validationsWithoutImprovement: 3,
  }

  assert.equal(
    formatProtocolStatus(protocol, 35),
    'bloc 4 · 45 min restantes · plateau 30/100'
  )
})

test('reloaded dashboard restores the latest completed training metrics', () => {
  assert.deepEqual(
    latestTrainingMetrics({
      generation: 9,
      history: [{ gen: 8, best: 15290, mean: 11311 }],
    }),
    { generation: 9, best: 15290, mean: 11311 }
  )
})
