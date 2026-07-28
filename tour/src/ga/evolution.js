import { crossoverTeams, mutateTeam, randomTeamGenome } from '../sim/brain.js'
import {
  DEFAULT_DEPTH_CONFIG,
  applyValidationResult,
  buildFinalReport,
  compareValidation,
  createProtocolState,
  createStatefulRng,
  parseDepthConfig,
  stopReason,
  summarizeRuns,
  testSeeds,
  trainingSeedsForGeneration,
  validationSeeds,
} from './depth-protocol.js'
import TowerWorker from './worker.js?worker&inline'

const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '')
const readInteger = (name, fallback, min, max) => {
  const value = Number.parseInt(params.get(name) ?? '', 10)
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

export const POP_SIZE = readInteger('pop', 32, 8, 512)
const FRESH_RATIO = 0.0625
const ELITE_RATIO = 0.125
const ARCHIVE_LIMIT = 400
const RECORD_LIMIT = 60
export const AUTOSAVE_EVERY = 10
export const WORKER_COUNT = readInteger(
  'workers',
  Math.min(11, Math.max(2, (navigator.hardwareConcurrency || 4) - 1)),
  1,
  32
)
export const DEPTH_CONFIG = Object.freeze({
  ...parseDepthConfig(params),
  seedsPerEval: readInteger('seeds', DEFAULT_DEPTH_CONFIG.seedsPerEval, 1, 16),
})

function randomUint32() {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    return crypto.getRandomValues(new Uint32Array(1))[0]
  }
  return (Math.random() * 2 ** 32) >>> 0
}

function representativeRun(summary) {
  return [...summary.runs].sort((left, right) => {
    const leftDistance = Math.abs(left.floors - summary.medianFloors)
    const rightDistance = Math.abs(right.floors - summary.medianFloors)
    return leftDistance - rightDistance || right.fitness - left.fitness || left.seed - right.seed
  })[0]
}

export class Evolution {
  constructor({
    onSnapshot,
    onGeneration,
    onNewBest,
    onValidation,
    onProtocolStatus,
    onAutosave,
    onStopped,
    resumeFrom = null,
  }) {
    this.onSnapshot = onSnapshot
    this.onGeneration = onGeneration
    this.onNewBest = onNewBest
    this.onValidation = onValidation
    this.onProtocolStatus = onProtocolStatus
    this.onAutosave = onAutosave
    this.onStopped = onStopped

    this.generation = resumeFrom?.generation ?? 0
    this.protocol =
      resumeFrom?.protocol ??
      createProtocolState({
        config: DEPTH_CONFIG,
        rngSeed: randomUint32(),
      })
    if (resumeFrom?.migratedFromV7) {
      this.protocol = {
        ...this.protocol,
        config: DEPTH_CONFIG,
      }
    }
    this.rng = createStatefulRng(this.protocol.rngState)
    this.population =
      resumeFrom?.population ?? Array.from({ length: POP_SIZE }, () => randomTeamGenome(this.rng))
    this.history = resumeFrom?.history ?? []
    this.records = resumeFrom?.records ?? []
    this.bestEver = resumeFrom?.bestEver ?? this.protocol.validationBest ?? null
    this.lineage = resumeFrom?.lineage ?? null
    this.resumed = Boolean(resumeFrom)
    this.archive = new Map(this.records.map((record) => [record.generation, record]))

    this.running = false
    this.paused = false
    this.workers = Array.from({ length: WORKER_COUNT }, (_, workerId) => {
      const worker = new TowerWorker()
      worker.postMessage({ type: 'init', workerId })
      worker.onmessage = (event) => this.handleMessage(event.data)
      return worker
    })
  }

  get workerCount() {
    return this.workers.length
  }

  snapshotState() {
    return {
      generation: this.generation,
      population: this.population,
      history: this.history,
      records: this.records,
      bestEver: this.bestEver,
      lineage: this.lineage,
      protocol: {
        ...this.protocol,
        rngState: this.rng.getState(),
      },
    }
  }

  handleMessage(message) {
    if (message.type === 'snapshot') {
      this.onSnapshot?.(message.workerId, message.genomeIndex, message.snap)
      return
    }
    if (message.type !== 'result' || !this.pendingResults) return
    this.pendingResults.set(message.jobId, message)
    this.checkJobsDone?.()
  }

  evaluateJobs(jobs) {
    if (!jobs.length) return Promise.resolve(new Map())
    return new Promise((resolve) => {
      this.pendingResults = new Map()
      this.checkJobsDone = () => {
        if (this.pendingResults.size < jobs.length) return
        const completed = this.pendingResults
        this.pendingResults = null
        this.checkJobsDone = null
        resolve(completed)
      }
      const batches = this.workers.map(() => [])
      jobs.forEach((job, index) => batches[index % batches.length].push(job))
      this.workers.forEach((worker, index) => {
        if (batches[index].length) worker.postMessage({ type: 'eval', jobs: batches[index] })
      })
    })
  }

  async evaluatePopulation(seeds) {
    const jobs = this.population.map((genome, index) => ({
      jobId: `train:${this.generation}:${index}`,
      index,
      genome: Array.from(genome),
      seeds,
      emitSnapshots: true,
    }))
    return this.evaluateJobs(jobs)
  }

  async evaluateCandidates(candidates, seeds, prefix) {
    const jobs = candidates.flatMap((candidate, candidateIndex) =>
      seeds.map((seed, seedIndex) => ({
        jobId: `${prefix}:${candidateIndex}:${seedIndex}`,
        index: candidateIndex,
        genome: Array.from(candidate.genome),
        seeds: [seed],
        emitSnapshots: false,
      }))
    )
    const results = await this.evaluateJobs(jobs)
    return candidates.map((candidate, candidateIndex) => {
      const runs = seeds.map(
        (_, seedIndex) => results.get(`${prefix}:${candidateIndex}:${seedIndex}`).runs[0]
      )
      const validation = summarizeRuns(runs)
      const representative = representativeRun(validation)
      return {
        generation: this.generation,
        genome: candidate.genome.slice(),
        seed: representative.seed,
        fitness: validation.meanFitness,
        floors: validation.medianFloors,
        validation,
      }
    })
  }

  tournament(scored) {
    let best = null
    for (let index = 0; index < 3; index++) {
      const candidate = scored[Math.floor(this.rng() * scored.length)]
      if (!best || candidate.fitness > best.fitness) best = candidate
    }
    return best.genome
  }

  trimArchive() {
    if (this.archive.size <= ARCHIVE_LIMIT) return
    const recordGenerations = new Set(this.records.map((record) => record.generation))
    const generations = [...this.archive.keys()].sort((left, right) => left - right)
    for (const generation of generations) {
      if (this.archive.size <= ARCHIVE_LIMIT) break
      if (!recordGenerations.has(generation)) this.archive.delete(generation)
    }
  }

  async validate(scored) {
    const candidateCount = Math.min(this.protocol.config.validationCandidateCount, scored.length)
    const candidates = scored.slice(0, candidateCount)
    const evaluated = await this.evaluateCandidates(
      candidates,
      validationSeeds(this.protocol.config),
      `validation:${this.generation}`
    )
    evaluated.sort((left, right) => compareValidation(right.validation, left.validation))
    const champion = evaluated[0]
    const update = applyValidationResult(this.protocol, champion)
    const previous = this.bestEver
    this.protocol = update.protocol
    this.archive.set(this.generation, champion)

    if (update.isImprovement) {
      this.bestEver = champion
      this.records = [champion, ...this.records].slice(0, RECORD_LIMIT)
      this.onNewBest?.(champion, previous)
    }
    this.onValidation?.(champion, this.protocol, update.isImprovement)
  }

  buildNextPopulation(scored) {
    const size = this.population.length
    const eliteCount = Math.max(2, Math.round(size * ELITE_RATIO))
    const freshCount = Math.max(1, Math.round(size * FRESH_RATIO))
    const next = scored.slice(0, eliteCount).map((candidate) => candidate.genome.slice())
    for (let index = 0; index < freshCount; index++) next.push(randomTeamGenome(this.rng))
    while (next.length < size) {
      const child = crossoverTeams(this.rng, this.tournament(scored), this.tournament(scored))
      next.push(mutateTeam(this.rng, child))
    }
    return next
  }

  async runGeneration() {
    const startedAt = performance.now()
    const seeds = trainingSeedsForGeneration(this.generation, this.protocol.config)
    const results = await this.evaluatePopulation(seeds)
    const scored = this.population
      .map((genome, index) => {
        const result = results.get(`train:${this.generation}:${index}`)
        return { genome, fitness: result.fitness, floors: result.floors }
      })
      .sort((left, right) => right.fitness - left.fitness)

    const best = scored[0]
    const meanFitness = scored.reduce((sum, candidate) => sum + candidate.fitness, 0) / scored.length
    this.history = [
      ...this.history,
      {
        gen: this.generation,
        best: best.fitness,
        mean: meanFitness,
        floors: best.floors,
        block: Math.floor(this.generation / this.protocol.config.blockGenerations),
      },
    ]
    this.archive.set(this.generation, {
      generation: this.generation,
      genome: best.genome.slice(),
      seed: seeds[0],
      fitness: best.fitness,
      floors: best.floors,
    })

    const validationDue =
      this.protocol.validationHistory.length === 0 ||
      (this.generation + 1) % this.protocol.config.blockGenerations === 0
    if (validationDue) await this.validate(scored)

    this.onGeneration?.(this.generation, best.fitness, meanFitness, this.bestEver)
    this.population = this.buildNextPopulation(scored)
    this.generation += 1
    this.protocol = {
      ...this.protocol,
      activeTrainingMs: this.protocol.activeTrainingMs + (performance.now() - startedAt),
      rngState: this.rng.getState(),
    }
    this.trimArchive()
    this.onProtocolStatus?.(this.protocol, this.generation)

    const reason = stopReason(this.protocol)
    if (this.generation % AUTOSAVE_EVERY === 0 || reason) await this.onAutosave?.()
    return reason
  }

  async finalize(reason) {
    if (!this.protocol.validationBest || !this.protocol.baselineGenome) return
    this.protocol = { ...this.protocol, status: 'finalizing', stopReason: reason }
    this.onProtocolStatus?.(this.protocol, this.generation)
    const seeds = testSeeds(this.protocol.config)
    const [baselineEntry] = await this.evaluateCandidates(
      [{ genome: this.protocol.baselineGenome }],
      seeds,
      'final:baseline'
    )
    const [candidateEntry] = await this.evaluateCandidates(
      [{ genome: this.protocol.validationBest.genome }],
      seeds,
      'final:candidate'
    )
    const report = buildFinalReport({
      generation: this.generation,
      stopReason: reason,
      lineage: this.lineage,
      protocol: this.protocol,
      baseline: baselineEntry.validation,
      candidate: candidateEntry.validation,
    })
    this.protocol = {
      ...this.protocol,
      status: 'stopped',
      finalTest: report,
    }
    await this.onAutosave?.()
    this.onProtocolStatus?.(this.protocol, this.generation)
    this.onStopped?.(report)
  }

  championOf(generation) {
    return this.archive.get(generation) ?? null
  }

  archivedGenerations() {
    return [...this.archive.keys()].sort((left, right) => right - left)
  }

  async start() {
    if (this.running || this.protocol.status === 'stopped') return
    this.running = true
    this.protocol = { ...this.protocol, status: 'running' }
    while (this.running) {
      if (this.paused) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        continue
      }
      const reason = await this.runGeneration()
      if (reason) {
        await this.finalize(reason)
        this.running = false
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  }

  stop() {
    this.running = false
    for (const worker of this.workers) worker.terminate()
  }
}
