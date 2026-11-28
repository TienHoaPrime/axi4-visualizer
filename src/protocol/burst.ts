/**
 * AXI4 burst address generation and legality rules (AMBA AXI4, burst addressing section).
 */
import type { AddrPayload, BusConfig } from './types'
import { busBytes } from './types'

export const beatCount = (len: number) => len + 1
export const bytesPerBeat = (size: number) => 2 ** size

/**
 * Address of every beat of a burst.
 *  - FIXED: same address for every beat.
 *  - INCR : first beat may be unaligned, following beats are aligned to the transfer size.
 *  - WRAP : increments, wrapping at a boundary of (beats x bytesPerBeat). Start must be aligned.
 */
export function beatAddresses(p: AddrPayload): number[] {
  const n = beatCount(p.len)
  const sz = bytesPerBeat(p.size)
  const aligned = Math.floor(p.addr / sz) * sz
  const out: number[] = []
  if (p.burst === 'FIXED') {
    for (let i = 0; i < n; i++) out.push(p.addr)
  } else if (p.burst === 'INCR') {
    out.push(p.addr)
    for (let i = 1; i < n; i++) out.push(aligned + i * sz)
  } else {
    const span = n * sz
    const lower = Math.floor(p.addr / span) * span
    let a = p.addr
    for (let i = 0; i < n; i++) {
      out.push(a)
      a += sz
      if (a >= lower + span) a = lower
    }
  }
  return out
}

/**
 * Byte lanes used by a beat at `addr` with transfer size `size` (narrow and unaligned transfers).
 * Returns [lowerLane, upperLane] inclusive.
 */
export function activeLanes(addr: number, size: number, bus: BusConfig): [number, number] {
  const nb = busBytes(bus)
  const sz = bytesPerBeat(size)
  const base = Math.floor(addr / nb) * nb
  const aligned = Math.floor(addr / sz) * sz
  return [addr - base, aligned + sz - 1 - base]
}

export function laneMask(addr: number, size: number, bus: BusConfig): number {
  const [lo, hi] = activeLanes(addr, size, bus)
  let m = 0
  for (let l = lo; l <= hi; l++) m |= 1 << l
  return m
}

export interface BurstIssue {
  code: 'WRAP_LEN' | 'WRAP_ALIGN' | 'FIXED_LEN' | 'LEN_RANGE' | 'SIZE_TOO_BIG' | 'CROSS_4KB'
  message: string
}

/** Check one address-channel request against the AXI4 burst rules. */
export function burstIssues(p: AddrPayload, bus: BusConfig): BurstIssue[] {
  const out: BurstIssue[] = []
  const n = beatCount(p.len)
  const sz = bytesPerBeat(p.size)
  if (p.len < 0 || p.len > 255) out.push({ code: 'LEN_RANGE', message: `AxLEN=${p.len} nằm ngoài 0..255` })
  if (sz > busBytes(bus)) {
    out.push({ code: 'SIZE_TOO_BIG', message: `AxSIZE=${p.size} (${sz} byte) lớn hơn độ rộng bus ${busBytes(bus)} byte` })
  }
  if (p.burst === 'WRAP') {
    if (![2, 4, 8, 16].includes(n)) out.push({ code: 'WRAP_LEN', message: `WRAP chỉ cho phép 2, 4, 8 hoặc 16 beat (đang là ${n})` })
    if (p.addr % sz !== 0) out.push({ code: 'WRAP_ALIGN', message: 'WRAP phải bắt đầu ở địa chỉ thẳng hàng với kích thước beat' })
  }
  if (p.burst === 'FIXED' && n > 16) out.push({ code: 'FIXED_LEN', message: `FIXED tối đa 16 beat (đang là ${n})` })
  if (p.burst === 'INCR' || p.burst === 'FIXED') {
    const addrs = beatAddresses(p)
    const first = addrs[0]
    const lastByte = Math.max(...addrs.map((a) => Math.floor(a / sz) * sz + sz - 1))
    if (Math.floor(first / 4096) !== Math.floor(lastByte / 4096)) {
      out.push({ code: 'CROSS_4KB', message: 'Burst vượt qua biên 4KB' })
    }
  }
  return out
}
