/**
 * Passive AXI4 monitor + protocol checker + scoreboard.
 *
 * It looks ONLY at the sampled signals (CycleSample[]), never at simulator internals,
 * exactly like a UVM monitor on a real interface. The same code can therefore analyse a
 * trace imported from an RTL simulation.
 *
 * Responsibilities:
 *   - rebuild transactions from handshakes (unique handle T0, T1..., never the AXI ID alone)
 *   - associate W bursts with AW in AW-acceptance order (AXI4 has no WID)
 *   - associate B and R with the oldest outstanding request of the same ID
 *   - check protocol rules and report the exact cycle / channel / transaction
 *   - publish immutable events for the UI
 */
import { activeLanes, beatAddresses, burstIssues, laneMask } from '../protocol/burst'
import type { AddrPayload, BusConfig, Channel, CycleSample, Resp } from '../protocol/types'
import { busBytes, channelSample, CHANNELS, hex, hexBytes } from '../protocol/types'

export type EventType =
  | 'RESET_ASSERTED' | 'RESET_RELEASED' | 'VALID' | 'HANDSHAKE'
  | 'TXN_CREATED' | 'TXN_COMPLETED' | 'PROTOCOL_ERROR'

export interface SimEvent {
  id: number
  cycle: number
  type: EventType
  channel?: Channel
  txn?: string
  axiId?: number
  text: string
}

export interface Beat {
  index: number
  addr: number
  cycle: number
  bytes: number[]
  strb?: number
  last: boolean
  resp?: Resp
}

export interface Txn {
  handle: string
  kind: 'write' | 'read'
  id: number
  addr: number
  len: number
  size: number
  burst: AddrPayload['burst']
  /** First cycle AxVALID was high for this request. */
  addrValidCycle: number
  /** Cycle of the AW/AR handshake. */
  addrCycle: number
  beats: Beat[]
  firstDataCycle?: number
  lastDataCycle?: number
  respCycle?: number
  resp?: Resp
  completedCycle?: number
  hasError: boolean
}

export type ErrorCode =
  | 'VALID_IN_RESET' | 'VALID_DROPPED' | 'PAYLOAD_CHANGED'
  | 'WLAST_MISMATCH' | 'RLAST_MISMATCH' | 'WSTRB_LANES'
  | 'B_BEFORE_WRITE_DONE' | 'UNEXPECTED_B' | 'UNEXPECTED_R'
  | 'DATA_MISMATCH' | 'WRAP_LEN' | 'WRAP_ALIGN' | 'FIXED_LEN' | 'LEN_RANGE' | 'SIZE_TOO_BIG' | 'CROSS_4KB'

export interface ProtocolError {
  code: ErrorCode
  cycle: number
  channel: Channel
  txn?: string
  message: string
}

export interface MonitorResult {
  txns: Txn[]
  events: SimEvent[]
  errors: ProtocolError[]
  eventsByCycle: SimEvent[][]
  /** Transaction (if any) carried by each channel's handshake/valid at each cycle, for highlighting. */
  carrier: Record<Channel, (string | undefined)[]>
}

const samePayload = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function monitor(samples: CycleSample[], bus: BusConfig, defaultByte: (a: number) => number): MonitorResult {
  const nb = busBytes(bus)
  const txns: Txn[] = []
  const events: SimEvent[] = []
  const errors: ProtocolError[] = []
  const carrier = Object.fromEntries(CHANNELS.map((c) => [c, [] as (string | undefined)[]])) as MonitorResult['carrier']
  const refMem = new Map<number, number>()

  const writeOrder: Txn[] = [] // AW-acceptance order
  const wBursts: Beat[][] = [] // W bursts in arrival order
  let wk = 0
  const validStart: Partial<Record<Channel, number>> = {}

  const emit = (e: Omit<SimEvent, 'id'>) => events.push({ ...e, id: events.length })
  const fail = (code: ErrorCode, cycle: number, channel: Channel, message: string, t?: Txn) => {
    if (t) t.hasError = true
    errors.push({ code, cycle, channel, txn: t?.handle, message })
    emit({ cycle, type: 'PROTOCOL_ERROR', channel, txn: t?.handle, text: `${code}: ${message}` })
  }
  const newTxn = (kind: Txn['kind'], p: AddrPayload, c: number, ch: Channel): Txn => {
    const t: Txn = {
      handle: `T${txns.length}`, kind, ...p, addrValidCycle: validStart[ch] ?? c, addrCycle: c, beats: [], hasError: false,
    }
    txns.push(t)
    for (const i of burstIssues(p, bus)) fail(i.code, c, ch, i.message, t)
    emit({ cycle: c, type: 'TXN_CREATED', channel: ch, txn: t.handle, axiId: p.id,
      text: `${t.handle} ${kind === 'write' ? 'ghi' : 'đọc'} ID=${p.id} ${hex(p.addr)} ${p.len + 1} beat ${p.burst}` })
    return t
  }

  /** Attach a W beat to its write transaction and check WLAST / WSTRB. */
  const attachWBeat = (t: Txn, b: Beat) => {
    const addrs = beatAddresses(t)
    b.addr = addrs[Math.min(b.index, addrs.length - 1)]
    t.beats.push(b)
    t.firstDataCycle ??= b.cycle
    const expectLast = b.index === t.len
    if (b.last !== expectLast) {
      fail('WLAST_MISMATCH', b.cycle, 'W', `${t.handle}: beat ${b.index} có WLAST=${b.last ? 1 : 0}, đúng ra phải là ${expectLast ? 1 : 0} (AWLEN=${t.len})`, t)
    }
    const allowed = laneMask(b.addr, t.size, bus)
    if (b.strb !== undefined && (b.strb & ~allowed) !== 0) {
      fail('WSTRB_LANES', b.cycle, 'W', `${t.handle}: WSTRB bật byte lane nằm ngoài vùng của beat`, t)
    }
    if (b.last) t.lastDataCycle = b.cycle
  }

  for (let c = 0; c < samples.length; c++) {
    const s = samples[c]
    const p = c > 0 ? samples[c - 1] : undefined

    if (c === 0 && !s.aresetn) emit({ cycle: c, type: 'RESET_ASSERTED', text: 'ARESETn = 0' })
    if (p && p.aresetn !== s.aresetn) {
      emit({ cycle: c, type: s.aresetn ? 'RESET_RELEASED' : 'RESET_ASSERTED', text: s.aresetn ? 'ARESETn = 1, hết reset' : 'ARESETn = 0' })
    }
    if (!s.aresetn) {
      for (const ch of CHANNELS) if (channelSample(s, ch).valid) fail('VALID_IN_RESET', c, ch, `${ch}VALID phải bằng 0 khi đang reset`)
      continue
    }

    // ---- VALID / payload stability while stalled ----
    for (const ch of CHANNELS) {
      const cur = channelSample(s, ch)
      const prev = p && p.aresetn ? channelSample(p, ch) : undefined
      const stalledBefore = prev && prev.valid && !prev.ready
      if (stalledBefore && !cur.valid) {
        fail('VALID_DROPPED', c, ch, `${ch}VALID bị hạ xuống trước khi có handshake`)
      } else if (stalledBefore && !samePayload(prev.payload, cur.payload)) {
        fail('PAYLOAD_CHANGED', c, ch, `Dữ liệu kênh ${ch} thay đổi trong lúc đang chờ READY`)
      }
      const newTransfer = cur.valid && (!prev || !prev.valid || prev.ready)
      if (newTransfer) {
        validStart[ch] = c
        emit({ cycle: c, type: 'VALID', channel: ch, text: `${ch}VALID = 1` })
      }
      if (!cur.valid) delete validStart[ch]
    }

    // ---- handshakes (AW before W so a W in the same cycle can find its address) ----
    if (s.aw.valid && s.aw.ready) {
      const pl = s.aw.payload!
      const t = newTxn('write', pl, c, 'AW')
      writeOrder.push(t)
      carrier.AW[c] = t.handle
      emit({ cycle: c, type: 'HANDSHAKE', channel: 'AW', txn: t.handle, axiId: pl.id, text: `AW handshake: AWADDR=${hex(pl.addr)} AWID=${pl.id}` })
      const early = wBursts[writeOrder.length - 1]
      if (early) early.forEach((b) => attachWBeat(t, b))
    } else if (s.aw.valid) {
      carrier.AW[c] = undefined
    }

    if (s.w.valid && s.w.ready) {
      const pl = s.w.payload!
      const burst = (wBursts[wk] ??= [])
      const b: Beat = { index: burst.length, addr: 0, cycle: c, bytes: pl.bytes, strb: pl.strb, last: pl.last }
      burst.push(b)
      const t = writeOrder[wk]
      if (t) attachWBeat(t, b)
      carrier.W[c] = t?.handle
      emit({ cycle: c, type: 'HANDSHAKE', channel: 'W', txn: t?.handle,
        text: `W beat ${b.index}${pl.last ? ' (WLAST)' : ''}: ${hexBytes(pl.bytes, pl.strb)}${t ? '' : ' (chưa có AW)'}` })
      if (pl.last) wk++
    } else if (s.w.valid) {
      carrier.W[c] = writeOrder[wk]?.handle
    }

    if (s.b.valid) {
      const id = s.b.payload!.id
      const t = writeOrder.find((x) => x.id === id && x.respCycle === undefined)
      carrier.B[c] = t?.handle
      if (s.b.ready) {
        if (!t) {
          fail('UNEXPECTED_B', c, 'B', `BID=${id} không khớp với lần ghi nào đang chờ phản hồi`)
        } else {
          const start = validStart.B ?? c
          if (t.lastDataCycle === undefined || start <= t.lastDataCycle || start <= t.addrCycle) {
            fail('B_BEFORE_WRITE_DONE', c, 'B', `${t.handle}: BVALID lên trước khi nhận đủ địa chỉ và dữ liệu`, t)
          }
          t.respCycle = c
          t.resp = s.b.payload!.resp
          t.completedCycle = c
          if (t.resp === 'OKAY') {
            for (const b of t.beats) {
              const base = Math.floor(b.addr / nb) * nb
              for (let l = 0; l < nb; l++) if (((b.strb ?? 0) >> l) & 1) refMem.set(base + l, b.bytes[l])
            }
          }
          emit({ cycle: c, type: 'HANDSHAKE', channel: 'B', txn: t.handle, axiId: id, text: `B handshake: BID=${id} BRESP=${t.resp}` })
          emit({ cycle: c, type: 'TXN_COMPLETED', channel: 'B', txn: t.handle, axiId: id,
            text: `${t.handle} ghi xong sau ${c - t.addrValidCycle + 1} chu kỳ` })
        }
      }
    }

    if (s.ar.valid && s.ar.ready) {
      const pl = s.ar.payload!
      const t = newTxn('read', pl, c, 'AR')
      carrier.AR[c] = t.handle
      emit({ cycle: c, type: 'HANDSHAKE', channel: 'AR', txn: t.handle, axiId: pl.id, text: `AR handshake: ARADDR=${hex(pl.addr)} ARID=${pl.id}` })
    }

    if (s.r.valid) {
      const pl = s.r.payload!
      const t = txns.find((x) => x.kind === 'read' && x.id === pl.id && x.completedCycle === undefined)
      carrier.R[c] = t?.handle
      if (s.r.ready) {
        if (!t) {
          fail('UNEXPECTED_R', c, 'R', `RID=${pl.id} không khớp với lần đọc nào đang chờ`)
        } else {
          const index = t.beats.length
          const addrs = beatAddresses(t)
          const b: Beat = { index, addr: addrs[Math.min(index, addrs.length - 1)], cycle: c, bytes: pl.bytes, last: pl.last, resp: pl.resp }
          t.beats.push(b)
          t.firstDataCycle ??= c
          const expectLast = index === t.len
          if (pl.last !== expectLast) {
            fail('RLAST_MISMATCH', c, 'R', `${t.handle}: beat ${index} có RLAST=${pl.last ? 1 : 0}, đúng ra phải là ${expectLast ? 1 : 0} (ARLEN=${t.len})`, t)
          }
          if (pl.resp === 'OKAY') {
            const [lo, hi] = activeLanes(b.addr, t.size, bus)
            const base = Math.floor(b.addr / nb) * nb
            for (let l = lo; l <= hi; l++) {
              const want = refMem.get(base + l) ?? defaultByte(base + l)
              if (pl.bytes[l] !== want) {
                fail('DATA_MISMATCH', c, 'R', `${t.handle}: byte ${hex(base + l)} đọc ra ${pl.bytes[l].toString(16)}, mong đợi ${want.toString(16)}`, t)
                break
              }
            }
          }
          emit({ cycle: c, type: 'HANDSHAKE', channel: 'R', txn: t.handle, axiId: pl.id,
            text: `R beat ${index}${pl.last ? ' (RLAST)' : ''}: ${hexBytes(pl.bytes)} RID=${pl.id}` })
          if (index === t.len) {
            t.lastDataCycle = c
            t.respCycle = c
            t.resp = pl.resp
            t.completedCycle = c
            emit({ cycle: c, type: 'TXN_COMPLETED', channel: 'R', txn: t.handle, axiId: pl.id,
              text: `${t.handle} đọc xong sau ${c - t.addrValidCycle + 1} chu kỳ` })
          }
        }
      }
    }

    // carrier for AR while waiting (not yet a txn)
    if (s.ar.valid && !s.ar.ready) carrier.AR[c] = undefined
  }

  const eventsByCycle: SimEvent[][] = samples.map(() => [])
  for (const e of events) eventsByCycle[e.cycle]?.push(e)
  return { txns, events, errors, eventsByCycle, carrier }
}

export type TxnPhase = 'future' | 'addr' | 'data' | 'resp' | 'done'

/** Where a transaction is at cycle `c`, for colouring the UI. */
export function txnPhase(t: Txn, c: number): TxnPhase {
  const start = Math.min(t.addrValidCycle, t.firstDataCycle ?? Infinity)
  if (c < start) return 'future'
  if (t.completedCycle !== undefined && c > t.completedCycle) return 'done'
  if (c <= t.addrCycle) return 'addr'
  if (t.lastDataCycle === undefined || c <= t.lastDataCycle) return 'data'
  return 'resp'
}
