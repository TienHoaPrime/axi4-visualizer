/**
 * Plain-language narration of one cycle for Learn mode.
 *
 * Built only from the sampled signals and the monitor result (like the 3D scene),
 * so it can never disagree with the waveform or the checker.
 */
import type { MonitorResult, Txn } from '../monitor/monitor'
import { txnPhase } from '../monitor/monitor'
import type { AddrPayload, BPayload, Channel, CycleSample, Resp, RPayload, WPayload } from '../protocol/types'
import { CHANNEL_SOURCE, CHANNELS, hex, hexBytes } from '../protocol/types'
import { handshakeState, stallLength } from './common'

export type LineKind = 'error' | 'xfer' | 'stall' | 'done' | 'info'
export interface Line { kind: LineKind; ch?: Channel; text: string }

const ORDER: Record<LineKind, number> = { error: 0, xfer: 1, stall: 2, done: 3, info: 4 }

const HELD: Record<Channel, string> = {
  AW: 'địa chỉ ghi', W: 'dữ liệu ghi', B: 'phản hồi ghi', AR: 'địa chỉ đọc', R: 'dữ liệu đọc',
}

const RESP_TEXT: Record<Resp, string> = {
  OKAY: 'thành công (OKAY)',
  EXOKAY: 'thành công, truy cập độc quyền (EXOKAY)',
  SLVERR: 'Slave báo lỗi (SLVERR)',
  DECERR: 'không có thiết bị nào ở địa chỉ này (DECERR)',
}

const who = (ch: Channel) => (CHANNEL_SOURCE[ch] === 'M' ? 'Master' : 'Slave')

function beatOf(t: Txn | undefined, c: number) {
  const i = t ? t.beats.findIndex((b) => b.cycle === c) : -1
  return i < 0 || !t ? undefined : { k: i + 1, n: t.len + 1 }
}

function transferLine(ch: Channel, s: CycleSample, t: Txn | undefined, c: number): string {
  switch (ch) {
    case 'AW':
    case 'AR': {
      const p = (ch === 'AW' ? s.aw.payload : s.ar.payload) as AddrPayload
      const kind = ch === 'AW' ? 'ghi' : 'đọc'
      return `Slave nhận địa chỉ ${kind} ${hex(p.addr)}: ID ${p.id}, ${p.len + 1} beat × ${2 ** p.size} byte, kiểu ${p.burst}.`
        + (t ? ` Monitor đặt tên giao dịch này là ${t.handle}.` : '')
    }
    case 'W': {
      const p = s.w.payload as WPayload
      const b = beatOf(t, c)
      const data = hexBytes(p.bytes, p.strb)
      const text = b && t
        ? `Beat ${b.k}/${b.n} của ${t.handle} được ghi (dữ liệu ${data}).`
        : `Beat dữ liệu ${data} được ghi trước khi Slave nhận AW. Slave phải giữ nó lại cho tới khi biết địa chỉ.`
      return text + (p.last ? ' Đây là beat cuối nên WLAST = 1.' : '')
    }
    case 'B': {
      const p = s.b.payload as BPayload
      return `Slave báo kết quả ghi${t ? ` của ${t.handle}` : ''}: ${RESP_TEXT[p.resp]}.`
    }
    case 'R': {
      const p = s.r.payload as RPayload
      const b = beatOf(t, c)
      const head = b && t ? `Beat ${b.k}/${b.n} của ${t.handle} về tới Master` : 'Một beat dữ liệu đọc về tới Master'
      return `${head} (dữ liệu ${hexBytes(p.bytes)}, ${p.resp}).` + (p.last ? ' RLAST = 1 báo đây là beat cuối.' : '')
    }
  }
}

function waitingFor(t: Txn, c: number): string {
  const ph = txnPhase(t, c)
  if (ph === 'addr') return `${t.handle} chờ Slave nhận địa chỉ`
  if (ph === 'data') return t.kind === 'write' ? `${t.handle} chờ beat W` : `${t.handle} chờ Slave trả dữ liệu`
  return `${t.handle} chờ phản hồi B`
}

export function narrate(samples: CycleSample[], mon: MonitorResult, c: number): Line[] {
  const s = samples[c]
  if (!s) return []
  if (!s.aresetn) {
    return [{ kind: 'info', text: 'ARESETn = 0: hệ thống đang reset. Theo đặc tả, mọi tín hiệu VALID phải giữ ở 0.' }]
  }

  const lines: Line[] = []
  const released = c > 0 && !samples[c - 1].aresetn
  for (const e of mon.errors) {
    if (e.cycle === c) lines.push({ kind: 'error', ch: e.channel, text: `Checker bắt lỗi ${e.code}: ${e.message}` })
  }
  for (const ch of CHANNELS) {
    const st = handshakeState(s, ch)
    const t = mon.txns.find((x) => x.handle === mon.carrier[ch][c])
    if (st === 'transfer') lines.push({ kind: 'xfer', ch, text: transferLine(ch, s, t, c) })
    if (st === 'stall') {
      const n = stallLength(samples, ch, c)
      lines.push({
        kind: 'stall', ch,
        text: `${ch}VALID = 1 nhưng ${ch}READY = 0, đã chờ ${n} chu kỳ. ${who(ch)} phải giữ nguyên ${HELD[ch]} cho tới khi được nhận.`,
      })
    }
  }
  for (const e of mon.eventsByCycle[c] ?? []) {
    if (e.type === 'TXN_COMPLETED') lines.push({ kind: 'done', ch: e.channel, text: `${e.text}.` })
  }

  if (!lines.length) {
    const waiting = mon.txns.filter((t) => {
      const ph = txnPhase(t, c)
      return ph !== 'future' && ph !== 'done'
    })
    if (waiting.length) {
      lines.push({ kind: 'info', text: `Không có handshake nào ở chu kỳ này. Đang chờ: ${waiting.map((t) => waitingFor(t, c)).join(', ')}.` })
    } else if (mon.txns.some((t) => txnPhase(t, c) === 'future')) {
      lines.push({ kind: 'info', text: 'Bus đang rảnh: chưa có yêu cầu mới từ Master.' })
    } else {
      lines.push({ kind: 'info', text: mon.txns.length ? 'Mọi giao dịch đã hoàn tất, bus rảnh.' : 'Bus đang rảnh.' })
    }
  }
  lines.sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
  if (released) lines.unshift({ kind: 'info', text: 'Reset vừa được nhả (ARESETn = 1). Từ chu kỳ này hai bên mới được bật VALID.' })
  return lines
}
