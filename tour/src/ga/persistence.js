import { DEFAULT_DEPTH_CONFIG, forkLegacyState } from './depth-protocol.js'

const DB_NAME = 'tour-training'
const STORE = 'sessions'
const KEY = 'current'
export const SAVE_FORMAT = 8

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transaction(db, mode, operation) {
  return new Promise((resolve, reject) => {
    const current = db.transaction(STORE, mode)
    const request = operation(current.objectStore(STORE))
    current.oncomplete = () => resolve(request?.result)
    current.onerror = () => reject(current.error)
  })
}

function packGenome(genome) {
  return genome.buffer.slice(genome.byteOffset, genome.byteOffset + genome.byteLength)
}

function unpackGenome(buffer) {
  return new Float32Array(buffer)
}

function mapRecordGenome(record, mapper) {
  return { ...record, genome: mapper(record.genome) }
}

function mapProtocolGenomes(protocol, mapper) {
  if (!protocol) return null
  return {
    ...protocol,
    config: { ...protocol.config },
    baselineGenome: protocol.baselineGenome ? mapper(protocol.baselineGenome) : null,
    validationBest: protocol.validationBest
      ? mapRecordGenome(protocol.validationBest, mapper)
      : null,
  }
}

function legacyRngSeed(generation) {
  return (0x54_4f_55_52 ^ (generation ?? 0)) >>> 0
}

function migrateLegacy(legacy) {
  return forkLegacyState(legacy, {
    config: DEFAULT_DEPTH_CONFIG,
    rngSeed: legacyRngSeed(legacy.generation),
  })
}

function packState(state, savedAt = new Date().toISOString()) {
  return {
    format: SAVE_FORMAT,
    savedAt,
    generation: state.generation,
    population: state.population.map(packGenome),
    history: state.history,
    records: state.records.map((record) => mapRecordGenome(record, packGenome)),
    bestEver: state.bestEver ? mapRecordGenome(state.bestEver, packGenome) : null,
    lineage: state.lineage ?? null,
    protocol: mapProtocolGenomes(state.protocol, packGenome),
  }
}

function unpackStoredV8(payload) {
  return {
    generation: payload.generation,
    population: payload.population.map(unpackGenome),
    history: payload.history ?? [],
    records: (payload.records ?? []).map((record) => mapRecordGenome(record, unpackGenome)),
    bestEver: payload.bestEver ? mapRecordGenome(payload.bestEver, unpackGenome) : null,
    lineage: payload.lineage ?? null,
    protocol: mapProtocolGenomes(payload.protocol, unpackGenome),
    savedAt: payload.savedAt,
  }
}

function unpackStoredV7(payload) {
  return migrateLegacy({
    format: 7,
    savedAt: payload.savedAt,
    generation: payload.generation,
    population: payload.population.map(unpackGenome),
    history: payload.history ?? [],
    records: (payload.records ?? []).map((record) => mapRecordGenome(record, unpackGenome)),
    bestEver: payload.bestEver ? mapRecordGenome(payload.bestEver, unpackGenome) : null,
  })
}

export async function saveSession(state) {
  const payload = packState(state)
  const db = await openDb()
  await transaction(db, 'readwrite', (store) => store.put(payload, KEY))
  db.close()
  return payload.savedAt
}

export async function loadSession() {
  let db
  try {
    db = await openDb()
  } catch {
    return null
  }
  const payload = await transaction(db, 'readonly', (store) => store.get(KEY))
  db.close()
  if (!payload) return null
  if (payload.format === 7) return unpackStoredV7(payload)
  if (payload.format !== SAVE_FORMAT) {
    return { incompatible: true, savedAt: payload.savedAt, format: payload.format }
  }
  return unpackStoredV8(payload)
}

export async function clearSession() {
  const db = await openDb()
  await transaction(db, 'readwrite', (store) => store.delete(KEY))
  db.close()
}

function genomeToBase64(genome) {
  const bytes = new Uint8Array(genome.buffer, genome.byteOffset, genome.byteLength)
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

function base64ToGenome(encoded) {
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return new Float32Array(bytes.buffer)
}

export function exportSession(state) {
  return {
    format: SAVE_FORMAT,
    encoding: 'base64-float32',
    exportedAt: new Date().toISOString(),
    generation: state.generation,
    history: state.history,
    population: state.population.map(genomeToBase64),
    records: state.records.map((record) => mapRecordGenome(record, genomeToBase64)),
    bestEver: state.bestEver ? mapRecordGenome(state.bestEver, genomeToBase64) : null,
    lineage: state.lineage ?? null,
    protocol: mapProtocolGenomes(state.protocol, genomeToBase64),
  }
}

export function importSession(json) {
  if (!json || ![7, SAVE_FORMAT].includes(json.format)) {
    throw new Error(
      `Fichier incompatible (format ${json?.format ?? '?'}, attendus 7 ou ${SAVE_FORMAT}).`
    )
  }
  const decode = (genome) =>
    typeof genome === 'string' ? base64ToGenome(genome) : Float32Array.from(genome)
  const decoded = {
    format: json.format,
    savedAt: json.savedAt ?? json.exportedAt,
    generation: json.generation ?? 0,
    population: json.population.map(decode),
    history: json.history ?? [],
    records: (json.records ?? []).map((record) => mapRecordGenome(record, decode)),
    bestEver: json.bestEver ? mapRecordGenome(json.bestEver, decode) : null,
    lineage: json.lineage ?? null,
    protocol: mapProtocolGenomes(json.protocol, decode),
  }
  return json.format === 7 ? migrateLegacy(decoded) : decoded
}

export function downloadJson(data, filename) {
  const content = typeof data === 'string' ? data : JSON.stringify(data, null, data?.population ? 0 : 2)
  const blob = new Blob([content], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}
