export const SAVE_FORMAT = 1

const DB_NAME = 'arene-training'
const DB_VERSION = 1
const STORE_NAME = 'checkpoints'
const CHECKPOINT_KEY = 'current'

function cloneGenome(value) {
  if (!(value instanceof Float32Array) && !Array.isArray(value)) return null
  const genome = new Float32Array(value)
  return genome.length > 0 ? genome : null
}

function cloneBest(value) {
  if (value === null) return null
  const genome = cloneGenome(value?.genome)
  if (
    !genome ||
    !Number.isFinite(value.fitness) ||
    !Number.isInteger(value.generation) ||
    !Number.isInteger(value.seed) ||
    !Number.isFinite(value.waves)
  ) {
    return null
  }
  return {
    genome,
    fitness: value.fitness,
    generation: value.generation,
    seed: value.seed,
    waves: value.waves,
  }
}

function cloneEvolution(value) {
  if (
    !Number.isInteger(value?.generation) ||
    value.generation < 0 ||
    !Number.isInteger(value.rngState) ||
    value.rngState < 0 ||
    !Array.isArray(value.population) ||
    value.population.length === 0 ||
    !Array.isArray(value.history)
  ) {
    return null
  }

  const population = value.population.map(cloneGenome)
  if (population.some((genome) => genome === null)) return null
  const genomeSize = population[0].length
  if (population.some((genome) => genome.length !== genomeSize)) return null

  const history = value.history.map((entry) => ({
    gen: entry?.gen,
    best: entry?.best,
    mean: entry?.mean,
  }))
  if (
    history.some(
      (entry) =>
        !Number.isInteger(entry.gen) || !Number.isFinite(entry.best) || !Number.isFinite(entry.mean)
    )
  ) {
    return null
  }

  const bestEver = cloneBest(value.bestEver)
  if (value.bestEver !== null && bestEver === null) return null

  return {
    generation: value.generation,
    rngState: value.rngState >>> 0,
    population,
    history,
    bestEver,
  }
}

function cloneRecords(value) {
  if (!Array.isArray(value)) return null
  const records = value.map((record) => {
    const genome = cloneGenome(record?.genome)
    if (
      !genome ||
      !Number.isInteger(record.id) ||
      !Number.isInteger(record.seed) ||
      !Number.isInteger(record.generation) ||
      !Number.isFinite(record.fitness) ||
      !Number.isFinite(record.waves)
    ) {
      return null
    }
    return {
      id: record.id,
      genome,
      seed: record.seed,
      generation: record.generation,
      fitness: record.fitness,
      waves: record.waves,
    }
  })
  return records.some((record) => record === null) ? null : records
}

export function restoreCheckpoint(value) {
  if (value?.format !== SAVE_FORMAT || !Number.isFinite(value.savedAt)) return null
  const evolution = cloneEvolution(value.evolution)
  const records = cloneRecords(value.records)
  if (!evolution || !records) return null
  return {
    format: SAVE_FORMAT,
    savedAt: value.savedAt,
    evolution,
    records,
  }
}

export function createCheckpoint(value, savedAt = Date.now()) {
  const checkpoint = restoreCheckpoint({
    format: SAVE_FORMAT,
    savedAt,
    evolution: value?.evolution,
    records: value?.records,
  })
  if (!checkpoint) throw new TypeError('Invalid arena checkpoint')
  return checkpoint
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function runTransaction(mode, operation) {
  return openDatabase().then(
    (database) =>
      new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, mode)
        const store = transaction.objectStore(STORE_NAME)
        const request = operation(store)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
        transaction.oncomplete = () => database.close()
        transaction.onerror = () => {
          database.close()
          reject(transaction.error)
        }
      })
  )
}

export async function loadCheckpoint() {
  const stored = await runTransaction('readonly', (store) => store.get(CHECKPOINT_KEY))
  return restoreCheckpoint(stored)
}

export async function saveCheckpoint(value) {
  const checkpoint = createCheckpoint(value)
  await runTransaction('readwrite', (store) => store.put(checkpoint, CHECKPOINT_KEY))
  return checkpoint
}

export async function clearCheckpoint() {
  await runTransaction('readwrite', (store) => store.delete(CHECKPOINT_KEY))
}
