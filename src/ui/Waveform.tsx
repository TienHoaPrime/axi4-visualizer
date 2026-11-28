/**
 * Waveform viewer drawn on a canvas (one draw for all cycles, no React node per sample).
 * Uses the same CycleSample timeline as the 3D view.
 * Column c = the interval between rising edge c and c+1; a handshake is sampled at its right edge.
 */
import { useEffect, useMemo, useRef } from 'react'
import type { ProtocolError } from '../monitor/monitor'
import type { Channel, CycleSample } from '../protocol/types'
import { busBytes, channelSample, hex, hexBytes } from '../protocol/types'
import type { BusConfig } from '../protocol/types'
import { CH_COLOR } from './common'

type Value = boolean | string | null
interface Row { label: string; ch?: Channel; kind: 'clk' | 'bit' | 'bus'; get: (s: CycleSample) => Value }

function buildRows(bus: BusConfig): Row[] {
  const nb = busBytes(bus)
  const v = (ch: Channel): Row => ({ label: `${ch}VALID`, ch, kind: 'bit', get: (s) => s.aresetn && channelSample(s, ch).valid })
  const r = (ch: Channel): Row => ({ label: `${ch}READY`, ch, kind: 'bit', get: (s) => s.aresetn && channelSample(s, ch).ready })
  return [
    { label: 'ACLK', kind: 'clk', get: () => true },
    { label: 'ARESETn', kind: 'bit', get: (s) => s.aresetn },
    v('AW'), r('AW'),
    { label: 'AWADDR', ch: 'AW', kind: 'bus', get: (s) => (s.aw.payload ? hex(s.aw.payload.addr) : null) },
    { label: 'AWID', ch: 'AW', kind: 'bus', get: (s) => (s.aw.payload ? String(s.aw.payload.id) : null) },
    { label: 'AWLEN', ch: 'AW', kind: 'bus', get: (s) => (s.aw.payload ? String(s.aw.payload.len) : null) },
    { label: 'AWBURST', ch: 'AW', kind: 'bus', get: (s) => s.aw.payload?.burst ?? null },
    v('W'), r('W'),
    { label: 'WDATA', ch: 'W', kind: 'bus', get: (s) => (s.w.payload ? hexBytes(s.w.payload.bytes, s.w.payload.strb) : null) },
    { label: 'WSTRB', ch: 'W', kind: 'bus', get: (s) => (s.w.payload ? s.w.payload.strb.toString(2).padStart(nb, '0') : null) },
    { label: 'WLAST', ch: 'W', kind: 'bit', get: (s) => (s.w.payload ? s.w.payload.last : null) },
    v('B'), r('B'),
    { label: 'BID', ch: 'B', kind: 'bus', get: (s) => (s.b.payload ? String(s.b.payload.id) : null) },
    { label: 'BRESP', ch: 'B', kind: 'bus', get: (s) => s.b.payload?.resp ?? null },
    v('AR'), r('AR'),
    { label: 'ARADDR', ch: 'AR', kind: 'bus', get: (s) => (s.ar.payload ? hex(s.ar.payload.addr) : null) },
    { label: 'ARID', ch: 'AR', kind: 'bus', get: (s) => (s.ar.payload ? String(s.ar.payload.id) : null) },
    { label: 'ARLEN', ch: 'AR', kind: 'bus', get: (s) => (s.ar.payload ? String(s.ar.payload.len) : null) },
    { label: 'ARBURST', ch: 'AR', kind: 'bus', get: (s) => s.ar.payload?.burst ?? null },
    v('R'), r('R'),
    { label: 'RDATA', ch: 'R', kind: 'bus', get: (s) => (s.r.payload ? hexBytes(s.r.payload.bytes) : null) },
    { label: 'RID', ch: 'R', kind: 'bus', get: (s) => (s.r.payload ? String(s.r.payload.id) : null) },
    { label: 'RRESP', ch: 'R', kind: 'bus', get: (s) => s.r.payload?.resp ?? null },
    { label: 'RLAST', ch: 'R', kind: 'bit', get: (s) => (s.r.payload ? s.r.payload.last : null) },
  ]
}

const H = 20

interface Props {
  samples: CycleSample[]
  bus: BusConfig
  cycle: number
  pxPerCycle: number
  errors: ProtocolError[]
  carrier: Record<Channel, (string | undefined)[]>
  selectedTxn?: string
  selectedCh?: Channel
  onSeek: (c: number) => void
}

export function Waveform({ samples, bus, cycle, pxPerCycle: P, errors, carrier, selectedTxn, selectedCh, onSeek }: Props) {
  const rows = useMemo(() => buildRows(bus), [bus])
  const canvas = useRef<HTMLCanvasElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const W = samples.length * P
  const HT = rows.length * H

  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    const dpr = window.devicePixelRatio || 1
    cv.width = W * dpr
    cv.height = HT * dpr
    cv.style.width = `${W}px`
    cv.style.height = `${HT}px`
    const g = cv.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, W, HT)
    g.font = '11px ui-monospace, Menlo, monospace'
    g.textBaseline = 'middle'

    // row backgrounds
    rows.forEach((row, i) => {
      g.fillStyle = i % 2 ? '#0c1224' : '#0a0f1f'
      if (row.ch && row.ch === selectedCh) g.fillStyle = '#121b36'
      g.fillRect(0, i * H, W, H)
    })

    // handshake columns + selected transaction columns
    samples.forEach((s, c) => {
      rows.forEach((row, i) => {
        if (!row.ch) return
        const x = channelSample(s, row.ch)
        if (s.aresetn && x.valid && x.ready) {
          g.fillStyle = CH_COLOR[row.ch] + '26'
          g.fillRect(c * P, i * H, P, H)
        }
        if (selectedTxn && carrier[row.ch][c] === selectedTxn && x.valid) {
          g.fillStyle = '#ffffff1a'
          g.fillRect(c * P, i * H, P, H)
        }
      })
    })

    // current cycle
    g.fillStyle = '#ffffff14'
    g.fillRect(cycle * P, 0, P, HT)

    // grid lines at rising edges
    g.strokeStyle = '#1b2440'
    g.lineWidth = 1
    for (let c = 0; c <= samples.length; c++) {
      g.beginPath()
      g.moveTo(c * P + 0.5, 0)
      g.lineTo(c * P + 0.5, HT)
      g.stroke()
    }

    rows.forEach((row, i) => {
      const top = i * H + 4
      const bot = (i + 1) * H - 4
      const mid = (top + bot) / 2
      const color = row.ch ? CH_COLOR[row.ch] : row.kind === 'clk' ? '#FFD23F' : '#E8ECF4'
      g.strokeStyle = color
      g.fillStyle = color
      g.lineWidth = 1.5

      if (row.kind === 'clk') {
        g.beginPath()
        for (let c = 0; c < samples.length; c++) {
          const x0 = c * P
          g.moveTo(x0, bot); g.lineTo(x0, top); g.lineTo(x0 + P / 2, top); g.lineTo(x0 + P / 2, bot); g.lineTo(x0 + P, bot)
        }
        g.stroke()
        return
      }

      if (row.kind === 'bit') {
        let prevY: number | null = null
        for (let c = 0; c < samples.length; c++) {
          const v = row.get(samples[c])
          const x0 = c * P
          if (v === null) {
            g.save(); g.strokeStyle = '#3a4566'; g.setLineDash([3, 3])
            g.beginPath(); g.moveTo(x0, mid); g.lineTo(x0 + P, mid); g.stroke(); g.restore()
            prevY = null
            continue
          }
          const y = v ? top : bot
          g.beginPath()
          if (prevY !== null && prevY !== y) { g.moveTo(x0, prevY); g.lineTo(x0, y) } else g.moveTo(x0, y)
          g.lineTo(x0 + P, y)
          g.stroke()
          prevY = y
        }
        // handshake marker on VALID rows: triangle at the sampling edge
        if (row.label.endsWith('VALID') && row.ch) {
          for (let c = 0; c < samples.length; c++) {
            const x = channelSample(samples[c], row.ch)
            if (samples[c].aresetn && x.valid && x.ready) {
              const xe = (c + 1) * P
              g.beginPath(); g.moveTo(xe - 5, top - 2); g.lineTo(xe, top + 3); g.lineTo(xe + 5, top - 2); g.closePath(); g.fill()
            }
          }
        }
        return
      }

      // bus: hexagon segments over runs of equal value
      let c = 0
      while (c < samples.length) {
        const v = row.get(samples[c])
        let e = c + 1
        while (e < samples.length && row.get(samples[e]) === v) e++
        const x0 = c * P
        const x1 = e * P
        if (v === null) {
          g.save(); g.strokeStyle = '#3a4566'; g.setLineDash([3, 3])
          g.beginPath(); g.moveTo(x0, mid); g.lineTo(x1, mid); g.stroke(); g.restore()
        } else {
          const k = Math.min(3, (x1 - x0) / 4)
          g.beginPath()
          g.moveTo(x0, mid); g.lineTo(x0 + k, top); g.lineTo(x1 - k, top); g.lineTo(x1, mid); g.lineTo(x1 - k, bot); g.lineTo(x0 + k, bot); g.closePath()
          g.save(); g.globalAlpha = 0.14; g.fill(); g.restore()
          g.stroke()
          const txt = String(v)
          const room = x1 - x0 - 8
          if (room > 10) {
            g.save()
            g.beginPath(); g.rect(x0 + 4, top, room, bot - top); g.clip()
            g.fillStyle = '#E8ECF4'
            const tw = g.measureText(txt).width
            g.fillText(tw > room ? txt.slice(0, Math.max(1, Math.floor(txt.length * room / tw) - 1)) + '…' : txt, x0 + 5, mid + 0.5)
            g.restore()
          }
        }
        c = e
      }
    })

    // protocol errors: red ticks on the ACLK row
    g.fillStyle = '#FF5C8A'
    for (const e of errors) g.fillRect(e.cycle * P + 2, 0, P - 4, 4)
  }, [samples, rows, P, W, HT, cycle, errors, carrier, selectedTxn, selectedCh])

  // keep the cursor visible
  useEffect(() => {
    const sc = scroller.current
    if (!sc) return
    const labelW = 86
    const x = cycle * P
    const viewL = sc.scrollLeft
    const viewR = viewL + sc.clientWidth - labelW
    if (x < viewL + P * 2 || x + P > viewR - P * 2) sc.scrollLeft = Math.max(0, x - (sc.clientWidth - labelW) * 0.35)
  }, [cycle, P])

  return (
    <div className="wave-scroll" ref={scroller}>
      <div className="wave-inner">
        <div className="wave-labels">
          {rows.map((r) => (
            <div key={r.label} className="wave-label" style={{ color: r.ch ? CH_COLOR[r.ch] : r.kind === 'clk' ? '#FFD23F' : '#E8ECF4', height: H }}>
              {r.label}
            </div>
          ))}
        </div>
        <canvas ref={canvas} className="wave-canvas"
          onClick={(e) => onSeek(Math.floor(e.nativeEvent.offsetX / P))} />
      </div>
    </div>
  )
}
