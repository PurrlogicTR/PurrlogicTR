const UINT30_MASK = 0x3fffffff
const VALIDATION_NAMESPACE = 0x40000000
const TEST_NAMESPACE = 0x80000000

export const DEFAULT_DEPTH_CONFIG = Object.freeze({
  protocolSeed: 0x54_4f_55_52,
  seedsPerEval: 4,
  blockGenerations: 10,
  validationSeedCount: 16,
  finalTestSeedCount: 25,
  validationCandidateCount: 4,
  maxActiveMinutes: 60,
  plateauGenerations: 100,
  requiredMedianGain: 2,
})

function clampInteger(params, name, fallback, min, max) {
  const parsed = Number.parseInt(params.get(name) ?? '', 10)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

export function parseDepthConfig(params = new URLSearchParams()) {
  return Object.freeze({
    ...DEFAULT_DEPTH_CONFIG,
    maxActiveMinutes: clampInteger(params, 'minutes', DEFAULT_DEPTH_CONFIG.maxActiveMinutes, 1, 1440),
    blockGenerations: clampInteger(params, 'block', DEFAULT_DEPTH_CONFIG.blockGenerations, 1, 100),
    plateauGenerations: clampInteger(
      params,
      'plateau',
      DEFAULT_DEPTH_CONFIG.plateauGenerations,
      10,
      5000
    ),
  })
}

function mix32(value) {
  let mixed = value >>> 0
  mixed ^= mixed >>> 16
  mixed = Math.imul(mixed, 0x7feb352d)
  mixed ^= mixed >>> 15
  mixed = Math.imul(mixed, 0x846ca68b)
  mixed ^= mixed >>> 16
  return mixed >>> 0
}

function namespacedSeed(namespace, index, protocolSeed) {
  return (namespace | (mix32((protocolSeed + Math.imul(index + 1, 0x9e3779b1)) >>> 0) & UINT30_MASK)) >>> 0
}

export function trainingSeedsForGeneration(generation, config = DEFAULT_DEPTH_CONFIG) {
  const block = Math.floor(generation / config.blockGenerations)
  const offset = block * config.seedsPerEval
  return Array.from({ length: config.seedsPerEval }, (_, index) =>
    namespacedSeed(0, offset + index, config.protocolSeed)
  )
}

export function validationSeeds(config = DEFAULT_DEPTH_CONFIG) {
  return Array.from({ length: config.validationSeedCount }, (_, index) =>
    namespacedSeed(VALIDATION_NAMESPACE, index, config.protocolSeed)
  )
}

export function testSeeds(config = DEFAULT_DEPTH_CONFIG) {
  return Array.from({ length: config.finalTestSeedCount }, (_, index) =>
    namespacedSeed(TEST_NAMESPACE, index, config.protocolSeed)
  )
}

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

export function summarizeRuns(runs) {
  if (!runs.length) throw new Error('Cannot summarize an empty run list')
  const orderedFloors = runs.map((run) => run.floors).sort((a, b) => a - b)
  const middle = orderedFloors.length / 2
  const medianFloors =
    orderedFloors.length % 2 === 0
      ? (orderedFloors[middle - 1] + orderedFloors[middle]) / 2
      : orderedFloors[Math.floor(middle)]
  const p25Index = Math.floor((orderedFloors.length - 1) * 0.25)

  return {
    medianFloors,
    p25Floors: orderedFloors[p25Index],
    meanFloors: mean(orderedFloors),
    meanFitness: mean(runs.map((run) => run.fitness)),
    minFloors: orderedFloors[0],
    maxFloors: orderedFloors[orderedFloors.length - 1],
    runs,
  }
}

const VALIDATION_KEYS = ['medianFloors', 'p25Floors', 'meanFloors', 'meanFitness']

export function compareValidation(left, right) {
  if (!right) return 1
  for (const key of VALIDATION_KEYS) {
    const difference = left[key] - right[key]
    if (difference !== 0) return difference
  }
  return 0
}

export function createStatefulRng(seed) {
  let state = seed >>> 0
  const rng = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  rng.getState = () => state >>> 0
  return rng
}

export function createProtocolState({ config = DEFAULT_DEPTH_CONFIG, rngSeed }) {
  return {
    config: Object.freeze({ ...config }),
    rngState: rngSeed >>> 0,
    activeTrainingMs: 0,
    validationHistory: [],
    validationBest: null,
    baselineGenome: null,
    validationsWithoutImprovement: 0,
    status: 'running',
    stopReason: null,
    finalTest: null,
  }
}

export function forkLegacyState(legacy, { config = DEFAULT_DEPTH_CONFIG, rngSeed }) {
  return {
    generation: 0,
    population: legacy.population,
    history: [],
    records: [],
    bestEver: null,
    savedAt: legacy.savedAt,
    lineage: {
      sourceFormat: 7,
      sourceGeneration: legacy.generation,
      sourceSavedAt: legacy.savedAt,
    },
    protocol: createProtocolState({ config, rngSeed }),
    migratedFromV7: true,
  }
}

export function stopReason(protocol) {
  if (protocol.activeTrainingMs >= protocol.config.maxActiveMinutes * 60_000) return 'time'
  const plateauChecks = Math.ceil(protocol.config.plateauGenerations / protocol.config.blockGenerations)
  if (protocol.validationsWithoutImprovement >= plateauChecks) return 'plateau'
  return null
}

export function finalVerdict(baseline, candidate, requiredMedianGain = DEFAULT_DEPTH_CONFIG.requiredMedianGain) {
  const medianGain = candidate.medianFloors - baseline.medianFloors
  const p25Gain = candidate.p25Floors - baseline.p25Floors
  return {
    success: medianGain >= requiredMedianGain && p25Gain >= 0,
    medianGain,
    p25Gain,
    requiredMedianGain,
  }
}

export function applyValidationResult(protocol, entry) {
  const isImprovement = compareValidation(entry.validation, protocol.validationBest?.validation) > 0
  const firstValidation = protocol.validationBest == null
  const validationBest = isImprovement
    ? { ...entry, genome: entry.genome.slice() }
    : protocol.validationBest
  const historyEntry = {
    generation: entry.generation,
    seed: entry.seed,
    ...entry.validation,
  }

  return {
    isImprovement,
    protocol: {
      ...protocol,
      baselineGenome: firstValidation ? entry.genome.slice() : protocol.baselineGenome,
      validationBest,
      validationHistory: [...protocol.validationHistory, historyEntry],
      validationsWithoutImprovement:
        isImprovement ? 0 : protocol.validationsWithoutImprovement + 1,
    },
  }
}

export function buildFinalReport({
  generation,
  stopReason: reason,
  lineage,
  protocol,
  baseline,
  candidate,
}) {
  return {
    format: 1,
    kind: 'tour-depth-training-report',
    producedAt: new Date().toISOString(),
    generation,
    stopReason: reason,
    lineage: lineage ?? null,
    config: { ...protocol.config },
    activeTrainingMs: protocol.activeTrainingMs,
    validationHistory: protocol.validationHistory,
    baseline,
    candidate,
    verdict: finalVerdict(baseline, candidate, protocol.config.requiredMedianGain),
  }
}

export function formatProtocolStatus(protocol, generation) {
  if (protocol.status === 'finalizing') return 'test final sur 25 donjons inédits'
  if (protocol.status === 'stopped') {
    return `arrêt ${protocol.stopReason === 'plateau' ? 'sur plateau' : 'sur temps'}`
  }
  const block = Math.floor(generation / protocol.config.blockGenerations) + 1
  const remainingMs = Math.max(
    0,
    protocol.config.maxActiveMinutes * 60_000 - protocol.activeTrainingMs
  )
  const remainingMinutes = Math.ceil(remainingMs / 60_000)
  const plateauProgress = Math.min(
    protocol.config.plateauGenerations,
    protocol.validationsWithoutImprovement * protocol.config.blockGenerations
  )
  return `bloc ${block} · ${remainingMinutes} min restantes · plateau ${plateauProgress}/${protocol.config.plateauGenerations}`
}

export function latestTrainingMetrics(state) {
  const latest = state.history?.at(-1)
  if (!latest) return null
  return {
    generation: state.generation,
    best: latest.best,
    mean: latest.mean,
  }
}
