import assert from 'node:assert/strict'

import { crossoverTeams, mutateTeam, randomTeamGenome } from '../src/sim/brain.js'
import { mulberry32, runTower } from '../src/sim/engine.js'
import {
  DEFAULT_DEPTH_CONFIG,
  compareValidation,
  summarizeRuns,
  testSeeds,
  trainingSeedsForGeneration,
  validationSeeds,
} from '../src/ga/depth-protocol.js'

const fast = process.argv.includes('--rapide')
const populationSize = fast ? 8 : 32
const generations = fast ? 4 : 20
const trials = fast ? 1 : 3
const config = {
  ...DEFAULT_DEPTH_CONFIG,
  blockGenerations: fast ? 2 : 10,
  validationSeedCount: fast ? 6 : 16,
  finalTestSeedCount: fast ? 8 : 25,
  validationCandidateCount: fast ? 2 : 4,
}

function evaluate(genome, seeds, counter) {
  const runs = seeds.map((seed) => {
    counter.count += 1
    const result = runTower(genome, seed)
    return { seed, fitness: result.fitness, floors: result.floors }
  })
  return summarizeRuns(runs)
}

function tournament(scored, rng) {
  let winner = null
  for (let index = 0; index < 3; index++) {
    const candidate = scored[Math.floor(rng() * scored.length)]
    if (!winner || candidate.fitness > winner.fitness) winner = candidate
  }
  return winner.genome
}

function train({ selection, rngSeed }) {
  const rng = mulberry32(rngSeed)
  const counter = { count: 0 }
  let population = Array.from({ length: populationSize }, () => randomTeamGenome(rng))
  let validationBest = null

  for (let generation = 0; generation < generations; generation++) {
    const trainSeeds = trainingSeedsForGeneration(generation, config)
    const scored = population
      .map((genome) => {
        const summary = evaluate(genome, trainSeeds, counter)
        return { genome, fitness: summary.meanFitness }
      })
      .sort((left, right) => right.fitness - left.fitness)

    if (generation === 0 || (generation + 1) % config.blockGenerations === 0) {
      const candidates = scored.slice(0, config.validationCandidateCount).map((candidate) => ({
        genome: candidate.genome,
        validation: evaluate(candidate.genome, validationSeeds(config), counter),
      }))
      candidates.sort((left, right) => compareValidation(right.validation, left.validation))
      if (!validationBest || compareValidation(candidates[0].validation, validationBest.validation) > 0) {
        validationBest = {
          genome: candidates[0].genome.slice(),
          validation: candidates[0].validation,
        }
      }
    }

    if (selection) {
      const next = [scored[0].genome.slice()]
      while (next.length < populationSize) {
        next.push(mutateTeam(rng, crossoverTeams(rng, tournament(scored, rng), tournament(scored, rng))))
      }
      population = next
    } else {
      population = Array.from({ length: populationSize }, () => randomTeamGenome(rng))
    }
  }

  return {
    evaluations: counter.count,
    validationBest,
    final: evaluate(validationBest.genome, testSeeds(config), counter),
    totalEvaluations: counter.count,
  }
}

const trainSeedSet = new Set(
  Array.from({ length: generations }, (_, generation) =>
    trainingSeedsForGeneration(generation, config)
  ).flat()
)
const validation = validationSeeds(config)
const final = testSeeds(config)
assert.equal(validation.some((seed) => trainSeedSet.has(seed)), false)
assert.equal(final.some((seed) => trainSeedSet.has(seed) || validation.includes(seed)), false)
assert.deepEqual(trainingSeedsForGeneration(0, config), trainingSeedsForGeneration(1, config))
assert.notDeepEqual(trainingSeedsForGeneration(1, config), trainingSeedsForGeneration(2, config))

console.log(
  `AUDIT PROFONDEUR ${fast ? 'RAPIDE' : 'COMPLET'} · pop ${populationSize} · ${generations} générations`
)
for (let trial = 0; trial < trials; trial++) {
  const selected = train({ selection: true, rngSeed: 1000 + trial * 97 })
  const random = train({ selection: false, rngSeed: 1000 + trial * 97 })
  assert.equal(selected.totalEvaluations, random.totalEvaluations)
  console.log(
    `essai ${trial + 1}: budget ${selected.totalEvaluations} runs chacun · ` +
      `sélection médiane ${selected.final.medianFloors}, p25 ${selected.final.p25Floors} · ` +
      `contrôle aléatoire médiane ${random.final.medianFloors}, p25 ${random.final.p25Floors}`
  )
}
console.log('OK · rotation, séparation des banques et budget égal vérifiés')
