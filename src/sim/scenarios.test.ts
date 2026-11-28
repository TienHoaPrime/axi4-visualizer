import { describe, expect, it } from 'vitest'
import { monitor } from '../monitor/monitor'
import type { CycleSample } from '../protocol/types'
import { DEFAULT_BUS } from '../protocol/types'
import { SCENARIOS } from '../scenarios'
import { defaultByte, simulate, writeByte } from './engine'

const byKey = (k: string) => SCENARIOS.find((s) => s.key === k)!
const run = (k: string) => {
  const sim = simulate(byKey(k))
  return { sim, mon: monitor(sim.samples, sim.scenario.bus, defaultByte) }
}

describe('every compliant scenario', () => {
  for (const sc of SCENARIOS.filter((s) => s.key !== 'errors')) {
    it(`${sc.key}: no protocol error, every request completes, monitor agrees with the simulator`, () => {
      const sim = simulate(sc)
      const mon = monitor(sim.samples, sc.bus, defaultByte)
      expect(mon.errors).toEqual([])

      // every request of the master finished inside the simulated window
      for (const w of sim.writes) expect(w.bCycle, `write #${w.k}`).toBeDefined()
      for (const r of sim.reads) expect(r.rLast, `read #${r.k}`).toBeDefined()

      // the passive monitor rebuilt the same transactions (same order, ID, address, completion cycle)
      const mw = mon.txns.filter((t) => t.kind === 'write')
      const mr = mon.txns.filter((t) => t.kind === 'read')
      expect(mw.map((t) => [t.id, t.addr, t.addrCycle, t.respCycle])).toEqual(
        sim.writes.map((w) => [w.req.id, w.req.addr, w.awCycle, w.bCycle]))
      expect(mr.map((t) => [t.id, t.addr, t.addrCycle, t.completedCycle])).toEqual(
        sim.reads.map((r) => [r.req.id, r.req.addr, r.arCycle, r.rLast]))

      // every accepted transfer recorded exactly once
      const hs = (ch: 'w' | 'r') => sim.samples.filter((s) => s.aresetn && s[ch].valid && s[ch].ready).length
      expect(mw.reduce((n, t) => n + t.beats.length, 0)).toBe(hs('w'))
      expect(mr.reduce((n, t) => n + t.beats.length, 0)).toBe(hs('r'))
      for (const t of mon.txns) expect(t.beats.length).toBe(t.len + 1)
    })
  }
})

describe('specific protocol behaviour', () => {
  it('is deterministic', () => {
    for (const sc of SCENARIOS) expect(JSON.stringify(simulate(sc).samples)).toBe(JSON.stringify(simulate(sc).samples))
  })

  it('basic write: AW, 4 W beats with WLAST on the last, B after the data', () => {
    const { mon } = run('basic-write')
    const t = mon.txns[0]
    expect(t.beats.map((b) => b.addr)).toEqual([0x1000, 0x1004, 0x1008, 0x100c])
    expect(t.beats.map((b) => b.last)).toEqual([false, false, false, true])
    expect(t.respCycle!).toBeGreaterThan(t.lastDataCycle!)
  })

  it('AW and W handshake independently (both orders)', () => {
    const { mon } = run('aw-w')
    const [t0, t1] = mon.txns
    expect(t0.firstDataCycle!).toBeGreaterThan(t0.addrCycle)
    expect(t1.firstDataCycle!).toBeLessThan(t1.addrCycle)
  })

  it('backpressure: AWVALID held 3 cycles before AWREADY', () => {
    const { sim } = run('backpressure')
    const w = sim.writes[0]
    expect(w.awCycle! - w.awPresent!).toBe(3)
    // payload stayed stable while stalled
    const stalled = sim.samples.slice(w.awPresent, w.awCycle! + 1).map((s) => JSON.stringify(s.aw.payload))
    expect(new Set(stalled).size).toBe(1)
  })

  it('outstanding reads with different IDs may complete out of order', () => {
    const { mon } = run('out-reads')
    const done = [...mon.txns].sort((a, b) => a.completedCycle! - b.completedCycle!).map((t) => t.id)
    expect(done).not.toEqual([0, 1, 2, 3])
    // several requests were accepted before the first data came back
    const firstData = Math.min(...mon.txns.map((t) => t.firstDataCycle!))
    expect(mon.txns.filter((t) => t.addrCycle < firstData).length).toBeGreaterThan(1)
  })

  it('same-ID writes: 8 distinct handles, responses in AW order', () => {
    const { mon, sim } = run('same-id')
    expect(new Set(mon.txns.map((t) => t.handle)).size).toBe(8)
    expect(mon.txns.every((t) => t.id === 3)).toBe(true)
    const resp = sim.writes.map((w) => w.bCycle!)
    expect([...resp].sort((a, b) => a - b)).toEqual(resp)
    // more than one write was in flight at the same time
    const inflight = (c: number) => mon.txns.filter((t) => t.addrCycle <= c && t.respCycle! > c).length
    expect(Math.max(...sim.samples.map((s) => inflight(s.cycle)))).toBeGreaterThan(1)
  })

  it('scoreboard: data read back equals data written (INCR)', () => {
    const { mon } = run('incr')
    const rd = mon.txns.find((t) => t.kind === 'read')!
    rd.beats.forEach((b, i) => expect(b.bytes).toEqual([0, 1, 2, 3].map(() => writeByte(0, i))))
  })

  it('FIXED: reading back returns the last beat written', () => {
    const { mon } = run('fixed')
    const rd = mon.txns.find((t) => t.kind === 'read')!
    for (const b of rd.beats) expect(b.bytes[0]).toBe(writeByte(0, 3))
  })

  it('concurrent: read and write handshakes in the same cycle, DECERR region', () => {
    const { sim, mon } = run('concurrent')
    expect(sim.samples.some((s) => s.w.valid && s.w.ready && s.r.valid && s.r.ready)).toBe(true)
    expect(mon.txns.find((t) => t.addr === 0xf000)!.resp).toBe('DECERR')
  })

  it('error injection: the checker catches every injected fault', () => {
    const { mon } = run('errors')
    const codes = new Set(mon.errors.map((e) => e.code))
    for (const c of ['PAYLOAD_CHANGED', 'WLAST_MISMATCH', 'RLAST_MISMATCH', 'WRAP_LEN', 'CROSS_4KB'] as const) {
      expect(codes, c).toContain(c)
    }
    for (const e of mon.errors) expect(e.cycle).toBeGreaterThanOrEqual(0)
  })
})

describe('checker on hand-written traces', () => {
  const blank = (cycle: number, aresetn = true): CycleSample => ({
    cycle, aresetn,
    aw: { valid: false, ready: false, payload: null }, w: { valid: false, ready: false, payload: null },
    b: { valid: false, ready: false, payload: null }, ar: { valid: false, ready: false, payload: null },
    r: { valid: false, ready: false, payload: null },
  })
  const aw = { addr: 0x1000, id: 1, len: 0, size: 2, burst: 'INCR' as const }
  const wb = { bytes: [1, 2, 3, 4], strb: 0xf, last: true }

  it('VALID during reset', () => {
    const s = blank(0, false)
    s.aw = { valid: true, ready: false, payload: aw }
    expect(monitor([s], DEFAULT_BUS, defaultByte).errors[0].code).toBe('VALID_IN_RESET')
  })

  it('VALID dropped before READY', () => {
    const a = blank(0); a.ar = { valid: true, ready: false, payload: aw }
    const b = blank(1)
    expect(monitor([a, b], DEFAULT_BUS, defaultByte).errors.map((e) => e.code)).toEqual(['VALID_DROPPED'])
  })

  it('B response in the same cycle as the last W beat is illegal', () => {
    const a = blank(0); a.aw = { valid: true, ready: true, payload: aw }
    const b = blank(1); b.w = { valid: true, ready: true, payload: wb }; b.b = { valid: true, ready: true, payload: { id: 1, resp: 'OKAY' } }
    expect(monitor([a, b], DEFAULT_BUS, defaultByte).errors.map((e) => e.code)).toContain('B_BEFORE_WRITE_DONE')
  })

  it('R with an unknown ID', () => {
    const a = blank(0); a.r = { valid: true, ready: true, payload: { id: 9, bytes: [0, 0, 0, 0], resp: 'OKAY', last: true } }
    expect(monitor([a], DEFAULT_BUS, defaultByte).errors.map((e) => e.code)).toEqual(['UNEXPECTED_R'])
  })
})
