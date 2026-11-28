/**
 * Seeded random numbers and READY generators.
 */
import type { ReadyPattern } from './scenario'

/** mulberry32: small deterministic PRNG. Same seed -> same sequence. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Registered READY generator. `value(cycle)` is computed from state at the start of the cycle,
 * then `observe(valid, handshake)` updates the state at the clock edge.
 * Because READY never depends combinationally on VALID of the same cycle, there is no loop.
 */
export class ReadyGen {
  private waited = 0
  private next: () => number

  constructor(private p: ReadyPattern, seed: number) {
    this.next = rng(seed)
  }

  value(cycle: number): boolean {
    // Draw once per cycle in every mode, so the random stream does not depend on traffic.
    const r = this.next()
    const p = this.p
    switch (p.mode) {
      case 'always': return true
      case 'never': return false
      case 'delay': return this.waited >= p.cycles
      case 'periodic': return cycle % p.period < p.on
      case 'random': return r < p.p
      case 'pattern': return p.bits.length > 0 && p.bits[cycle % p.bits.length] === '1'
    }
  }

  observe(valid: boolean, handshake: boolean) {
    if (handshake) this.waited = 0
    else if (valid) this.waited++
  }
}
