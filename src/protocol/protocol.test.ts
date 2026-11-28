import { describe, expect, it } from 'vitest'
import { activeLanes, beatAddresses, burstIssues, laneMask } from './burst'
import type { CycleSample } from './types'
import { DEFAULT_BUS, isHandshake } from './types'
import { ReadyGen } from '../sim/ready'

const idle = (cycle: number): CycleSample => ({
  cycle, aresetn: true,
  aw: { valid: false, ready: false, payload: null }, w: { valid: false, ready: false, payload: null },
  b: { valid: false, ready: false, payload: null }, ar: { valid: false, ready: false, payload: null },
  r: { valid: false, ready: false, payload: null },
})

describe('VALID/READY handshake', () => {
  it.each([
    [false, false, false],
    [false, true, false],
    [true, false, false],
    [true, true, true],
  ])('VALID=%s READY=%s -> transfer=%s', (valid, ready, want) => {
    const s = idle(0)
    s.aw = { valid, ready, payload: valid ? { addr: 0, id: 0, len: 0, size: 2, burst: 'INCR' } : null }
    expect(isHandshake(s, 'AW')).toBe(want)
  })

  it('no transfer while ARESETn is low', () => {
    const s = idle(0)
    s.aresetn = false
    s.ar = { valid: true, ready: true, payload: { addr: 0, id: 0, len: 0, size: 2, burst: 'INCR' } }
    expect(isHandshake(s, 'AR')).toBe(false)
  })
})

describe('burst address generation', () => {
  it('INCR 4 beats x 4 bytes from 0x1000', () => {
    expect(beatAddresses({ addr: 0x1000, id: 0, len: 3, size: 2, burst: 'INCR' })).toEqual([0x1000, 0x1004, 0x1008, 0x100c])
  })
  it('INCR unaligned start: following beats are aligned', () => {
    expect(beatAddresses({ addr: 0x1002, id: 0, len: 2, size: 2, burst: 'INCR' })).toEqual([0x1002, 0x1004, 0x1008])
  })
  it('FIXED keeps the same address', () => {
    expect(beatAddresses({ addr: 0x3000, id: 0, len: 3, size: 2, burst: 'FIXED' })).toEqual([0x3000, 0x3000, 0x3000, 0x3000])
  })
  it('WRAP 4 x 4 bytes from 0x1008 wraps at 16 bytes', () => {
    expect(beatAddresses({ addr: 0x1008, id: 0, len: 3, size: 2, burst: 'WRAP' })).toEqual([0x1008, 0x100c, 0x1000, 0x1004])
  })
  it('WRAP 8 x 8 bytes from 0x38 wraps at 64 bytes', () => {
    expect(beatAddresses({ addr: 0x38, id: 0, len: 7, size: 3, burst: 'WRAP' })).toEqual([0x38, 0x00, 0x08, 0x10, 0x18, 0x20, 0x28, 0x30])
  })
})

describe('burst legality', () => {
  const ok = (p: Parameters<typeof burstIssues>[0]) => burstIssues(p, DEFAULT_BUS).map((i) => i.code)
  it('legal bursts have no issue', () => {
    expect(ok({ addr: 0x1000, id: 0, len: 255, size: 2, burst: 'INCR' })).toEqual([])
    expect(ok({ addr: 0x1008, id: 0, len: 3, size: 2, burst: 'WRAP' })).toEqual([])
    expect(ok({ addr: 0x3000, id: 0, len: 15, size: 2, burst: 'FIXED' })).toEqual([])
  })
  it('WRAP must be 2/4/8/16 beats and aligned', () => {
    expect(ok({ addr: 0x1008, id: 0, len: 2, size: 2, burst: 'WRAP' })).toContain('WRAP_LEN')
    expect(ok({ addr: 0x1002, id: 0, len: 3, size: 2, burst: 'WRAP' })).toContain('WRAP_ALIGN')
  })
  it('FIXED is limited to 16 beats; size cannot exceed the bus', () => {
    expect(ok({ addr: 0x3000, id: 0, len: 16, size: 2, burst: 'FIXED' })).toContain('FIXED_LEN')
    expect(ok({ addr: 0x3000, id: 0, len: 0, size: 3, burst: 'INCR' })).toContain('SIZE_TOO_BIG')
  })
  it('INCR must not cross a 4KB boundary', () => {
    expect(ok({ addr: 0x0ff8, id: 0, len: 3, size: 2, burst: 'INCR' })).toContain('CROSS_4KB')
    expect(ok({ addr: 0x0ff0, id: 0, len: 3, size: 2, burst: 'INCR' })).toEqual([])
  })
})

describe('byte lanes', () => {
  it('narrow 1-byte transfers on a 32-bit bus walk the lanes', () => {
    expect([0x100, 0x101, 0x102, 0x103].map((a) => activeLanes(a, 0, DEFAULT_BUS))).toEqual([[0, 0], [1, 1], [2, 2], [3, 3]])
  })
  it('unaligned first beat only uses the upper lanes', () => {
    expect(laneMask(0x1002, 2, DEFAULT_BUS)).toBe(0b1100)
    expect(laneMask(0x1004, 2, DEFAULT_BUS)).toBe(0b1111)
  })
})

describe('READY generators', () => {
  it('delay: READY rises after VALID waited N cycles, then resets', () => {
    const g = new ReadyGen({ mode: 'delay', cycles: 2 }, 1)
    const seen: boolean[] = []
    for (let c = 0; c < 4; c++) {
      const r = g.value(c)
      seen.push(r)
      g.observe(true, r)
    }
    expect(seen).toEqual([false, false, true, false])
  })
  it('random with the same seed is reproducible', () => {
    const run = () => { const g = new ReadyGen({ mode: 'random', p: 0.5 }, 42); return Array.from({ length: 20 }, (_, c) => g.value(c)) }
    expect(run()).toEqual(run())
  })
  it('pattern repeats', () => {
    const g = new ReadyGen({ mode: 'pattern', bits: '01' }, 1)
    expect([0, 1, 2, 3].map((c) => g.value(c))).toEqual([false, true, false, true])
  })
})
