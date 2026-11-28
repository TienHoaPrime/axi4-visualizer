/**
 * AXI4 Full signal and transaction types.
 *
 * This module is the vocabulary shared by the simulator, the passive monitor and the UI.
 * It has no dependency on React or Three.js.
 */

export type Channel = 'AW' | 'W' | 'B' | 'AR' | 'R'
export const CHANNELS: Channel[] = ['AW', 'W', 'B', 'AR', 'R']

/** Direction of each channel: who drives VALID (source) and who drives READY (sink). */
export const CHANNEL_SOURCE: Record<Channel, 'M' | 'S'> = {
  AW: 'M', W: 'M', B: 'S', AR: 'M', R: 'S',
}

export type BurstType = 'FIXED' | 'INCR' | 'WRAP'
export type Resp = 'OKAY' | 'EXOKAY' | 'SLVERR' | 'DECERR'

/** Bus parameters (simulation configuration, not protocol limits). */
export interface BusConfig {
  /** Data bus width in bits: 32, 64, 128... (power of two, 8..1024). */
  dataBits: number
  addrBits: number
  idBits: number
}

export const DEFAULT_BUS: BusConfig = { dataBits: 32, addrBits: 32, idBits: 4 }

/** Address-channel payload (AW or AR). Only the core attributes are modelled. */
export interface AddrPayload {
  addr: number
  id: number
  /** AxLEN: number of beats minus one. */
  len: number
  /** AxSIZE: log2(bytes per beat). */
  size: number
  burst: BurstType
}

/** One bus beat of data. `bytes[lane]` is the byte on byte lane `lane` (lane 0 = bits 7:0). */
export interface WPayload {
  bytes: number[]
  /** WSTRB as a bit mask, bit i = lane i. */
  strb: number
  last: boolean
}

export interface BPayload {
  id: number
  resp: Resp
}

export interface RPayload {
  id: number
  bytes: number[]
  resp: Resp
  last: boolean
}

/** Signals of one channel during one clock cycle. Payload is null while VALID is low. */
export interface ChannelSample<P> {
  valid: boolean
  ready: boolean
  payload: P | null
}

/**
 * Everything visible on the interface during cycle `cycle`.
 * A transfer on a channel happens at the rising edge that ENDS this cycle when valid && ready.
 */
export interface CycleSample {
  cycle: number
  aresetn: boolean
  aw: ChannelSample<AddrPayload>
  w: ChannelSample<WPayload>
  b: ChannelSample<BPayload>
  ar: ChannelSample<AddrPayload>
  r: ChannelSample<RPayload>
}

export function channelSample(s: CycleSample, ch: Channel): ChannelSample<unknown> {
  switch (ch) {
    case 'AW': return s.aw
    case 'W': return s.w
    case 'B': return s.b
    case 'AR': return s.ar
    case 'R': return s.r
  }
}

/** A transfer happens when VALID and READY are both high at the clock edge (and reset is released). */
export function isHandshake(s: CycleSample, ch: Channel): boolean {
  const c = channelSample(s, ch)
  return s.aresetn && c.valid && c.ready
}

export const busBytes = (bus: BusConfig) => bus.dataBits / 8

/** Format bytes as a hex word, most significant lane first. Lanes without strobe show as "--". */
export function hexBytes(bytes: number[], strb?: number): string {
  let out = ''
  for (let lane = bytes.length - 1; lane >= 0; lane--) {
    const on = strb === undefined || ((strb >> lane) & 1) === 1
    out += on ? bytes[lane].toString(16).padStart(2, '0').toUpperCase() : '--'
  }
  return out
}

export const hex = (n: number, digits = 4) => '0x' + n.toString(16).toUpperCase().padStart(digits, '0')
