/**
 * Scenario description: what the master wants to do and how the slave behaves.
 * A scenario is plain data, so it is reproducible and easy to test.
 */
import type { BurstType, BusConfig, Resp } from '../protocol/types'

/** How a receiver drives READY (or how the master drives BREADY / RREADY). */
export type ReadyPattern =
  | { mode: 'always' }
  | { mode: 'never' }
  /** READY rises after VALID has been waiting for `cycles` cycles (0 = always ready). */
  | { mode: 'delay'; cycles: number }
  /** High for `on` cycles out of every `period` cycles. */
  | { mode: 'periodic'; period: number; on: number }
  /** High with probability `p` each cycle, from the scenario seed (reproducible). */
  | { mode: 'random'; p: number }
  /** Explicit bit string, repeated, e.g. "0011". */
  | { mode: 'pattern'; bits: string }

export interface WriteReq {
  id: number
  addr: number
  len: number
  size: number
  burst: BurstType
  /** Earliest cycle the master presents AWVALID. */
  issueAt: number
  /** Cycles after AW is first presented before the first W beat (default 0). */
  wDelay?: number
  /** Start the W burst before AW is even presented (legal in AXI4). */
  wBeforeAw?: boolean
  /** Idle cycles between W beats (default 0). */
  wGap?: number
}

export interface ReadReq {
  id: number
  addr: number
  len: number
  size: number
  burst: BurstType
  issueAt: number
}

/** Optional illegal behaviour, used only by the error-injection scenario. */
export interface Inject {
  /** Master changes AWADDR of write #k while it is stalled. */
  awPayloadChange?: number
  /** Master drops AWVALID of write #k while it is stalled. */
  awValidDrop?: number
  /** Master asserts WLAST one beat early on write #k. */
  earlyWlast?: number
  /** Slave forgets RLAST on the final beat of read #k. */
  missingRlast?: number
}

export interface SlaveConfig {
  awready: ReadyPattern
  wready: ReadyPattern
  arready: ReadyPattern
  /** Cycles between write completion (AW + last W accepted) and BVALID. Number or per-write list. */
  bLatency: number | number[]
  /** Cycles between AR acceptance and the first R beat. Number or per-read list. */
  rLatency: number | number[]
  /** Idle cycles between R beats. */
  rGap?: number
  /**
   * Which ready response goes first when several are allowed:
   * 'oldest' = oldest accepted request first; 'random' = seeded choice (shows reordering across IDs).
   * Same-ID ordering is always preserved.
   */
  respOrder: 'oldest' | 'random'
  /** Address ranges [lo, hi) answered with DECERR. */
  decodeErrors?: [number, number][]
}

export interface MasterConfig {
  writes: WriteReq[]
  reads: ReadReq[]
  bready: ReadyPattern
  rready: ReadyPattern
  maxOutstandingWrites: number
  maxOutstandingReads: number
}

export interface Scenario {
  key: string
  title: string
  description: string
  bus: BusConfig
  cycles: number
  resetCycles: number
  seed: number
  master: MasterConfig
  slave: SlaveConfig
  inject?: Inject
}

export const RESP_FOR = (addr: number, slave: SlaveConfig): Resp =>
  slave.decodeErrors?.some(([lo, hi]) => addr >= lo && addr < hi) ? 'DECERR' : 'OKAY'
