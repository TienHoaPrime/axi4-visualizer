/** Shared UI constants and small helpers (no protocol logic here). */
import type { Channel, CycleSample } from '../protocol/types'
import { channelSample, hex, hexBytes } from '../protocol/types'

export const CH_COLOR: Record<Channel, string> = {
  AW: '#FF9F43', W: '#35D0FF', B: '#B388FF', AR: '#4C8DFF', R: '#4ADE80',
}

export const CH_NAME: Record<Channel, string> = {
  AW: 'Write Address', W: 'Write Data', B: 'Write Response', AR: 'Read Address', R: 'Read Data',
}

export const CH_DIR: Record<Channel, string> = {
  AW: 'Master → Slave', W: 'Master → Slave', B: 'Slave → Master', AR: 'Master → Slave', R: 'Slave → Master',
}

export type Selection =
  | { kind: 'channel'; ch: Channel }
  | { kind: 'txn'; handle: string }
  | { kind: 'block'; which: 'master' | 'slave' }

/** Short text describing the payload on a channel, for packet labels. */
export function payloadLabel(s: CycleSample, ch: Channel): string {
  switch (ch) {
    case 'AW':
    case 'AR': {
      const p = ch === 'AW' ? s.aw.payload : s.ar.payload
      return p ? `${hex(p.addr)} · ID ${p.id} · ${p.len + 1} beat` : ''
    }
    case 'W': return s.w.payload ? `${hexBytes(s.w.payload.bytes, s.w.payload.strb)}${s.w.payload.last ? ' · LAST' : ''}` : ''
    case 'B': return s.b.payload ? `ID ${s.b.payload.id} · ${s.b.payload.resp}` : ''
    case 'R': return s.r.payload ? `${hexBytes(s.r.payload.bytes)} · ID ${s.r.payload.id}${s.r.payload.last ? ' · LAST' : ''}` : ''
  }
}

export type HandshakeState = 'reset' | 'idle' | 'ready' | 'stall' | 'transfer'

export function handshakeState(s: CycleSample, ch: Channel): HandshakeState {
  if (!s.aresetn) return 'reset'
  const c = channelSample(s, ch)
  if (c.valid && c.ready) return 'transfer'
  if (c.valid) return 'stall'
  if (c.ready) return 'ready'
  return 'idle'
}

export const STATE_TEXT: Record<HandshakeState, string> = {
  reset: 'Đang reset (ARESETn = 0)',
  idle: 'Không truyền: VALID = 0, READY = 0',
  ready: 'Bên nhận đã sẵn sàng, bên gửi chưa có dữ liệu',
  stall: 'Đang chờ: VALID = 1 nhưng READY = 0 (backpressure)',
  transfer: 'Handshake: dữ liệu truyền ở cạnh lên cuối chu kỳ này',
}

/** How many cycles VALID has been waiting (stall length up to and including cycle c). */
export function stallLength(samples: CycleSample[], ch: Channel, c: number): number {
  let n = 0
  for (let k = c; k >= 0; k--) {
    const x = channelSample(samples[k], ch)
    if (!samples[k].aresetn || !x.valid) break
    if (k < c && x.ready) break
    n++
  }
  return n
}

const ID_COLORS = ['#FF9F43', '#35D0FF', '#B388FF', '#4ADE80', '#FFD23F', '#FF5C8A', '#4C8DFF', '#F472B6']
export const idColor = (id: number) => ID_COLORS[id % ID_COLORS.length]
