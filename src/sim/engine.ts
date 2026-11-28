/**
 * Discrete-cycle AXI4 simulator: one master, one slave, five independent channels.
 *
 * Each cycle has three phases:
 *   1. Drive  - master and slave compute their outputs from the state at the START of the cycle
 *               (registered outputs, so VALID never depends on READY of the same cycle).
 *   2. Sample - a channel transfers at the rising edge ending the cycle iff VALID && READY.
 *   3. Update - every accepted transfer is applied exactly once to master and slave state.
 *
 * The result is an immutable list of CycleSample. Playback, waveform and 3D only read it.
 * The browser frame rate never acts as the protocol clock.
 */
import { beatAddresses, laneMask } from '../protocol/burst'
import type { AddrPayload, BPayload, CycleSample, RPayload, Resp, WPayload } from '../protocol/types'
import { busBytes } from '../protocol/types'
import { ReadyGen, rng } from './ready'
import type { ReadReq, Scenario, WriteReq } from './scenario'
import { RESP_FOR } from './scenario'

/** Reference memory content before anything is written: byte at address a is (a & 0xFF). */
export const defaultByte = (addr: number) => addr & 0xff
/** Data byte the master writes on beat `beat` of write #k: 0xA0, 0xA1... then 0xB0... */
export const writeByte = (k: number, beat: number) => (((0xa + (k % 6)) << 4) | (beat & 0xf)) & 0xff

/** What the master knows about one of its writes (ground truth for tests). */
export interface WriteTruth {
  k: number
  req: WriteReq
  awPresent?: number
  awCycle?: number
  wFirst?: number
  wLast?: number
  bCycle?: number
  resp?: Resp
}

export interface ReadTruth {
  k: number
  req: ReadReq
  arCycle?: number
  rFirst?: number
  rLast?: number
  beats: number
  data: number[][]
}

export interface SimResult {
  scenario: Scenario
  samples: CycleSample[]
  writes: WriteTruth[]
  reads: ReadTruth[]
}

const pickLatency = (v: number | number[], k: number) => (Array.isArray(v) ? v[k % v.length] : v)
const toPayload = (r: WriteReq | ReadReq): AddrPayload => ({ addr: r.addr, id: r.id, len: r.len, size: r.size, burst: r.burst })

interface SlaveWrite extends AddrPayload { awCycle: number; readyAt?: number; bSent: boolean; resp: Resp }
interface SlaveWBurst { bytes: number[][]; strbs: number[]; lastCycle?: number }
interface SlaveRead extends AddrPayload { arCycle: number; readyAt: number; started: boolean; done: boolean }

export function simulate(sc: Scenario): SimResult {
  const { bus, master: mc, slave: scfg, seed } = sc
  const nb = busBytes(bus)
  const inj = sc.inject ?? {}

  // ---------------- master state ----------------
  const writes: WriteTruth[] = mc.writes.map((req, k) => ({ k, req }))
  const reads: ReadTruth[] = mc.reads.map((req, k) => ({ k, req, beats: 0, data: [] }))
  let awNext = 0
  let awCur: number | null = null
  let awAddrOverride: number | null = null
  let awStalledPrev = false
  let awInjected = false
  let awDroppedNow = false
  let wIdx = 0
  let wBeat = 0
  let wNextCycle = 0
  let arNext = 0
  let arCur: number | null = null

  // ---------------- slave state ----------------
  const mem = new Map<number, number>()
  const sWrites: SlaveWrite[] = []
  const sWBursts: SlaveWBurst[] = []
  let sWk = 0
  let bCur: number | null = null
  const sReads: SlaveRead[] = []
  let rCur: number | null = null
  let rBeat = 0
  let rNextCycle = 0
  const pickB = rng(seed + 99)
  const pickR = rng(seed + 98)

  const gen = {
    awready: new ReadyGen(scfg.awready, seed + 1),
    wready: new ReadyGen(scfg.wready, seed + 2),
    arready: new ReadyGen(scfg.arready, seed + 3),
    bready: new ReadyGen(mc.bready, seed + 4),
    rready: new ReadyGen(mc.rready, seed + 5),
  }

  const choose = (cands: number[], r: () => number) =>
    scfg.respOrder === 'random' ? cands[Math.floor(r() * cands.length)] : cands[0]

  const samples: CycleSample[] = []

  for (let c = 0; c < sc.cycles; c++) {
    const ready = {
      aw: gen.awready.value(c), w: gen.wready.value(c), ar: gen.arready.value(c),
      b: gen.bready.value(c), r: gen.rready.value(c),
    }

    if (c < sc.resetCycles) {
      samples.push({
        cycle: c, aresetn: false,
        aw: { valid: false, ready: false, payload: null }, w: { valid: false, ready: false, payload: null },
        b: { valid: false, ready: false, payload: null }, ar: { valid: false, ready: false, payload: null },
        r: { valid: false, ready: false, payload: null },
      })
      continue
    }

    // ================= 1. DRIVE =================
    // ---- AW (master) ----
    const outstandingW = writes.filter((w) => w.awCycle !== undefined && w.bCycle === undefined).length
    if (awCur === null && awNext < writes.length) {
      const w = writes[awNext]
      if (c >= w.req.issueAt && outstandingW < mc.maxOutstandingWrites) {
        awCur = awNext++
        w.awPresent = c
        awAddrOverride = null
        awInjected = false
      }
    }
    let awOut: AddrPayload | null = null
    awDroppedNow = false
    if (awCur !== null) {
      const req = writes[awCur].req
      if (awStalledPrev && !awInjected && inj.awPayloadChange === awCur) {
        awAddrOverride = req.addr + 0x40
        awInjected = true
      }
      if (awStalledPrev && !awInjected && inj.awValidDrop === awCur) {
        awDroppedNow = true
        awInjected = true
      }
      if (!awDroppedNow) awOut = { ...toPayload(req), addr: awAddrOverride ?? req.addr }
    }

    // ---- W (master): bursts follow AW order, AXI4 has no WID ----
    let wOut: WPayload | null = null
    if (wIdx < writes.length && c >= wNextCycle) {
      const w = writes[wIdx]
      const start = w.req.wBeforeAw ? w.req.issueAt : w.awPresent !== undefined ? w.awPresent + (w.req.wDelay ?? 0) : Infinity
      if (c >= start) {
        const p = toPayload(w.req)
        const addrs = beatAddresses(p)
        const a = addrs[Math.min(wBeat, addrs.length - 1)]
        const strb = laneMask(a, p.size, bus)
        const bytes = Array.from({ length: nb }, (_, l) => ((strb >> l) & 1 ? writeByte(w.k, wBeat) : 0))
        const last = wBeat === p.len || (inj.earlyWlast === w.k && wBeat === p.len - 1)
        wOut = { bytes, strb, last }
      }
    }

    // ---- AR (master) ----
    const outstandingR = reads.filter((r) => r.arCycle !== undefined && r.rLast === undefined).length
    if (arCur === null && arNext < reads.length) {
      const r = reads[arNext]
      if (c >= r.req.issueAt && outstandingR < mc.maxOutstandingReads) arCur = arNext++
    }
    const arOut: AddrPayload | null = arCur !== null ? toPayload(reads[arCur].req) : null

    // ---- B (slave): same-ID responses stay in order ----
    if (bCur === null) {
      const cands = sWrites
        .map((s, k) => ({ s, k }))
        .filter(({ s, k }) => s.readyAt !== undefined && s.readyAt <= c && !s.bSent &&
          !sWrites.slice(0, k).some((e) => e.id === s.id && !e.bSent))
        .map(({ k }) => k)
      if (cands.length) bCur = choose(cands, pickB)
    }
    const bOut: BPayload | null = bCur !== null ? { id: sWrites[bCur].id, resp: sWrites[bCur].resp } : null

    // ---- R (slave): one burst at a time, same-ID in order ----
    if (rCur === null && c >= rNextCycle) {
      const cands = sReads
        .map((s, k) => ({ s, k }))
        .filter(({ s, k }) => !s.started && s.readyAt <= c &&
          !sReads.slice(0, k).some((e) => e.id === s.id && !e.done))
        .map(({ k }) => k)
      if (cands.length) {
        rCur = choose(cands, pickR)
        sReads[rCur].started = true
        rBeat = 0
      }
    }
    let rOut: RPayload | null = null
    if (rCur !== null && c >= rNextCycle) {
      const s = sReads[rCur]
      const addrs = beatAddresses(s)
      const a = addrs[rBeat]
      const strb = laneMask(a, s.size, bus)
      const base = Math.floor(a / nb) * nb
      const bytes = Array.from({ length: nb }, (_, l) =>
        (strb >> l) & 1 ? (mem.get(base + l) ?? defaultByte(base + l)) : 0)
      const last = rBeat === s.len && inj.missingRlast !== rCur
      rOut = { id: s.id, bytes, resp: RESP_FOR(s.addr, scfg), last }
    }

    // ================= 2. SAMPLE =================
    const sample: CycleSample = {
      cycle: c, aresetn: true,
      aw: { valid: awOut !== null, ready: ready.aw, payload: awOut },
      w: { valid: wOut !== null, ready: ready.w, payload: wOut },
      b: { valid: bOut !== null, ready: ready.b, payload: bOut },
      ar: { valid: arOut !== null, ready: ready.ar, payload: arOut },
      r: { valid: rOut !== null, ready: ready.r, payload: rOut },
    }
    samples.push(sample)
    const hs = {
      aw: sample.aw.valid && sample.aw.ready, w: sample.w.valid && sample.w.ready,
      b: sample.b.valid && sample.b.ready, ar: sample.ar.valid && sample.ar.ready,
      r: sample.r.valid && sample.r.ready,
    }

    // ================= 3. UPDATE (each transfer applied exactly once) =================
    awStalledPrev = (sample.aw.valid && !hs.aw) || (awDroppedNow && awCur !== null)
    if (hs.aw && awCur !== null) {
      writes[awCur].awCycle = c
      sWrites.push({ ...awOut!, awCycle: c, bSent: false, resp: RESP_FOR(awOut!.addr, scfg) })
      awCur = null
      awStalledPrev = false
    }

    if (hs.w) {
      const w = writes[wIdx]
      if (wBeat === 0) w.wFirst = c
      wBeat++
      if (wBeat > w.req.len) {
        w.wLast = c
        wIdx++
        wBeat = 0
      }
      wNextCycle = c + 1 + (w.req.wGap ?? 0)
      const sb = (sWBursts[sWk] ??= { bytes: [], strbs: [] })
      sb.bytes.push(wOut!.bytes)
      sb.strbs.push(wOut!.strb)
      if (wOut!.last) {
        sb.lastCycle = c
        sWk++
      }
    }

    if (hs.b && bCur !== null) {
      sWrites[bCur].bSent = true
      const id = sWrites[bCur].id
      const resp = sWrites[bCur].resp
      bCur = null
      const m = writes.find((w) => w.awCycle !== undefined && w.bCycle === undefined && w.req.id === id)
      if (m) { m.bCycle = c; m.resp = resp }
    }

    if (hs.ar && arCur !== null) {
      reads[arCur].arCycle = c
      sReads.push({ ...arOut!, arCycle: c, readyAt: c + 1 + pickLatency(scfg.rLatency, sReads.length), started: false, done: false })
      arCur = null
    }

    if (hs.r && rCur !== null) {
      const s = sReads[rCur]
      rBeat++
      if (rBeat > s.len) {
        s.done = true
        rCur = null
      }
      rNextCycle = c + 1 + (scfg.rGap ?? 0)
      const m = reads.find((r) => r.arCycle !== undefined && r.rLast === undefined && r.req.id === rOut!.id)
      if (m) {
        if (m.beats === 0) m.rFirst = c
        m.beats++
        m.data.push(rOut!.bytes)
        if (m.beats === m.req.len + 1) m.rLast = c
      }
    }

    // Slave: a write is complete once its AW and its last W beat have both been accepted.
    sWrites.forEach((s, k) => {
      const wb = sWBursts[k]
      if (s.readyAt === undefined && wb?.lastCycle !== undefined) {
        s.readyAt = Math.max(s.awCycle, wb.lastCycle) + 1 + pickLatency(scfg.bLatency, k)
        const addrs = beatAddresses(s)
        wb.bytes.forEach((bytes, i) => {
          const a = addrs[Math.min(i, addrs.length - 1)]
          const base = Math.floor(a / nb) * nb
          for (let l = 0; l < nb; l++) if ((wb.strbs[i] >> l) & 1) mem.set(base + l, bytes[l])
        })
      }
    })

    gen.awready.observe(sample.aw.valid, hs.aw)
    gen.wready.observe(sample.w.valid, hs.w)
    gen.arready.observe(sample.ar.valid, hs.ar)
    gen.bready.observe(sample.b.valid, hs.b)
    gen.rready.observe(sample.r.valid, hs.r)
  }

  return { scenario: sc, samples, writes, reads }
}
