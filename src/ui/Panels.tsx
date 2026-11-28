/**
 * Side panels: component explorer, transaction list, inspector and event log.
 * They only read the simulation result; user actions become selection / seek commands.
 */
import type { MonitorResult, ProtocolError, SimEvent, Txn } from '../monitor/monitor'
import { txnPhase } from '../monitor/monitor'
import type { Channel, CycleSample } from '../protocol/types'
import { busBytes, CHANNELS, channelSample, hex, hexBytes } from '../protocol/types'
import type { Scenario } from '../sim/scenario'
import type { Selection } from './common'
import { CH_COLOR, CH_DIR, CH_NAME, handshakeState, idColor, STATE_TEXT, stallLength } from './common'

const PHASE_TEXT = { future: 'chưa bắt đầu', addr: 'chờ nhận địa chỉ', data: 'đang truyền dữ liệu', resp: 'chờ phản hồi', done: 'hoàn tất' }

export function Explorer({ sample, mon, cycle, selection, onSelect }: {
  sample: CycleSample; mon: MonitorResult; cycle: number; selection: Selection; onSelect: (s: Selection) => void
}) {
  return (
    <div className="panel-body">
      <h3>Thành phần</h3>
      <div className="explorer">
        {(['master', 'slave'] as const).map((b) => (
          <button key={b} className={`row ${selection.kind === 'block' && selection.which === b ? 'sel' : ''}`}
            onClick={() => onSelect({ kind: 'block', which: b })}>
            <span className="dot" style={{ background: '#8A94A8' }} />AXI {b === 'master' ? 'Master' : 'Slave'}
          </button>
        ))}
        {CHANNELS.map((ch) => {
          const st = handshakeState(sample, ch)
          return (
            <button key={ch} className={`row ${selection.kind === 'channel' && selection.ch === ch ? 'sel' : ''}`}
              onClick={() => onSelect({ kind: 'channel', ch })}>
              <span className="dot" style={{ background: CH_COLOR[ch] }} />
              <b style={{ color: CH_COLOR[ch] }}>{ch}</b>&nbsp;<span className="muted">{CH_NAME[ch]}</span>
              <span className={`st st-${st}`}>{st === 'transfer' ? 'XFER' : st === 'stall' ? 'WAIT' : st === 'ready' ? 'RDY' : st === 'reset' ? 'RST' : ''}</span>
            </button>
          )
        })}
      </div>
      <h3>Giao dịch <span className="muted">({mon.txns.length})</span></h3>
      <div className="txn-list">
        {mon.txns.length === 0 && <div className="muted small">Chưa có giao dịch nào được nhận.</div>}
        {mon.txns.map((t) => {
          const ph = txnPhase(t, cycle)
          return (
            <button key={t.handle} className={`txn ph-${ph} ${selection.kind === 'txn' && selection.handle === t.handle ? 'sel' : ''}`}
              onClick={() => onSelect({ kind: 'txn', handle: t.handle })}>
              <span className="chip" style={{ background: idColor(t.id) }}>{t.handle}</span>
              <span>{t.kind === 'write' ? 'W' : 'R'} · ID {t.id} · {hex(t.addr)}</span>
              <span className="muted small">{PHASE_TEXT[ph]}{t.hasError ? ' ⚠' : ''}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ChannelInspector({ ch, samples, mon, cycle, onSeek }: {
  ch: Channel; samples: CycleSample[]; mon: MonitorResult; cycle: number; onSeek: (c: number) => void
}) {
  const s = samples[cycle]
  const x = channelSample(s, ch)
  const st = handshakeState(s, ch)
  const stall = st === 'stall' ? stallLength(samples, ch, cycle) : 0
  const fields: [string, string][] = [[`${ch}VALID`, x.valid ? '1' : '0'], [`${ch}READY`, x.ready ? '1' : '0']]
  if (ch === 'AW' || ch === 'AR') {
    const p = (ch === 'AW' ? s.aw : s.ar).payload
    fields.push([`${ch}ADDR`, p ? hex(p.addr) : '–'], [`${ch}ID`, p ? String(p.id) : '–'],
      [`${ch}LEN`, p ? `${p.len} (${p.len + 1} beat)` : '–'], [`${ch}SIZE`, p ? `${p.size} (${2 ** p.size} byte/beat)` : '–'],
      [`${ch}BURST`, p ? p.burst : '–'])
  } else if (ch === 'W') {
    const p = s.w.payload
    fields.push(['WDATA', p ? hexBytes(p.bytes, p.strb) : '–'], ['WSTRB', p ? p.strb.toString(2).padStart(p.bytes.length, '0') : '–'], ['WLAST', p ? (p.last ? '1' : '0') : '–'])
  } else if (ch === 'B') {
    const p = s.b.payload
    fields.push(['BID', p ? String(p.id) : '–'], ['BRESP', p ? p.resp : '–'])
  } else {
    const p = s.r.payload
    fields.push(['RDATA', p ? hexBytes(p.bytes) : '–'], ['RID', p ? String(p.id) : '–'], ['RRESP', p ? p.resp : '–'], ['RLAST', p ? (p.last ? '1' : '0') : '–'])
  }
  const history = samples.map((q, c) => ({ c, hs: q.aresetn && channelSample(q, ch).valid && channelSample(q, ch).ready }))
    .filter((h) => h.hs)
  const stallCycles = samples.filter((q) => q.aresetn && channelSample(q, ch).valid && !channelSample(q, ch).ready).length
  return (
    <>
      <h2 style={{ color: CH_COLOR[ch] }}>{ch} · {CH_NAME[ch]}</h2>
      <div className="muted">{CH_DIR[ch]} · VALID do {ch === 'B' || ch === 'R' ? 'Slave' : 'Master'} điều khiển, READY do bên kia</div>
      <div className={`state-box st-${st}`}>{STATE_TEXT[st]}{stall > 0 && ` · đã chờ ${stall} chu kỳ`}</div>
      <table className="kv"><tbody>
        {fields.map(([k, v]) => <tr key={k}><td>{k}</td><td className="mono">{v}</td></tr>)}
      </tbody></table>
      <h3>Lịch sử handshake <span className="muted">({history.length} lần, {stallCycles} chu kỳ chờ)</span></h3>
      <div className="hist">
        {history.length === 0 && <span className="muted small">Chưa có.</span>}
        {history.map((h) => (
          <button key={h.c} className={`hist-item ${h.c === cycle ? 'cur' : ''}`} onClick={() => onSeek(h.c)}
            style={{ borderColor: CH_COLOR[ch] }}>
            c{h.c}{mon.carrier[ch][h.c] ? ` · ${mon.carrier[ch][h.c]}` : ''}
          </button>
        ))}
      </div>
    </>
  )
}

function TxnInspector({ t, mon, cycle, bus, onSeek }: { t: Txn; mon: MonitorResult; cycle: number; bus: Scenario['bus']; onSeek: (c: number) => void }) {
  const ph = txnPhase(t, cycle)
  const start = Math.min(t.addrValidCycle, t.firstDataCycle ?? Infinity)
  const lat: [string, string][] = [
    ['Chờ nhận địa chỉ', `${t.addrCycle - t.addrValidCycle} chu kỳ`],
  ]
  if (t.firstDataCycle !== undefined && t.lastDataCycle !== undefined) lat.push(['Truyền dữ liệu', `${t.lastDataCycle - t.firstDataCycle + 1} chu kỳ cho ${t.beats.length} beat`])
  if (t.kind === 'read' && t.firstDataCycle !== undefined) lat.push(['Từ AR tới beat đầu', `${t.firstDataCycle - t.addrCycle} chu kỳ`])
  if (t.kind === 'write' && t.respCycle !== undefined && t.lastDataCycle !== undefined) lat.push(['Chờ phản hồi B', `${t.respCycle - Math.max(t.lastDataCycle, t.addrCycle)} chu kỳ`])
  if (t.completedCycle !== undefined) lat.push(['Tổng', `${t.completedCycle - start + 1} chu kỳ`])
  const errs = mon.errors.filter((e) => e.txn === t.handle)
  const nb = busBytes(bus)
  return (
    <>
      <h2><span className="chip" style={{ background: idColor(t.id) }}>{t.handle}</span> {t.kind === 'write' ? 'Ghi' : 'Đọc'} · ID {t.id}</h2>
      <div className="muted">Handle {t.handle} do monitor đặt, không phải tín hiệu AXI. AXI ID có thể trùng giữa nhiều giao dịch.</div>
      <div className={`state-box ph-${ph}`}>Trạng thái ở chu kỳ {cycle}: {PHASE_TEXT[ph]}</div>
      <table className="kv"><tbody>
        <tr><td>Địa chỉ</td><td className="mono">{hex(t.addr)}</td></tr>
        <tr><td>Burst</td><td className="mono">{t.burst} · LEN {t.len} → {t.len + 1} beat · SIZE {t.size} → {2 ** t.size} byte</td></tr>
        <tr><td>Bus dữ liệu</td><td className="mono">{nb * 8} bit</td></tr>
        <tr><td>{t.kind === 'write' ? 'AWVALID' : 'ARVALID'} lên</td><td><button className="link" onClick={() => onSeek(t.addrValidCycle)}>c{t.addrValidCycle}</button></td></tr>
        <tr><td>Handshake địa chỉ</td><td><button className="link" onClick={() => onSeek(t.addrCycle)}>c{t.addrCycle}</button></td></tr>
        {t.respCycle !== undefined && <tr><td>Phản hồi</td><td><button className="link" onClick={() => onSeek(t.respCycle!)}>c{t.respCycle}</button> · {t.resp}</td></tr>}
        {lat.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
      </tbody></table>
      <h3>Beat</h3>
      <table className="beats"><thead><tr><th>#</th><th>Địa chỉ</th><th>Dữ liệu</th>{t.kind === 'write' && <th>STRB</th>}<th>LAST</th><th>Chu kỳ</th></tr></thead>
        <tbody>
          {t.beats.map((b) => (
            <tr key={b.index} className={b.cycle === cycle ? 'cur' : b.cycle > cycle ? 'later' : ''} onClick={() => onSeek(b.cycle)}>
              <td>{b.index}</td><td className="mono">{hex(b.addr)}</td><td className="mono">{hexBytes(b.bytes, b.strb)}</td>
              {t.kind === 'write' && <td className="mono">{(b.strb ?? 0).toString(2).padStart(nb, '0')}</td>}
              <td>{b.last ? '1' : '0'}</td><td>c{b.cycle}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {errs.length > 0 && <>
        <h3 className="err">Lỗi giao thức</h3>
        {errs.map((e, i) => <button key={i} className="err-item" onClick={() => onSeek(e.cycle)}>c{e.cycle} · {e.code}: {e.message}</button>)}
      </>}
    </>
  )
}

function BlockInspector({ which, sc, mon, cycle }: { which: 'master' | 'slave'; sc: Scenario; mon: MonitorResult; cycle: number }) {
  const inflight = mon.txns.filter((t) => { const p = txnPhase(t, cycle); return p !== 'future' && p !== 'done' })
  const rp = (p: { mode: string } & Record<string, unknown>) => {
    switch (p.mode) {
      case 'always': return 'luôn 1'
      case 'never': return 'luôn 0'
      case 'delay': return `lên sau khi VALID chờ ${p.cycles} chu kỳ`
      case 'periodic': return `${p.on}/${p.period} chu kỳ`
      case 'random': return `ngẫu nhiên p = ${p.p}`
      default: return `mẫu ${String(p.bits).slice(0, 16)}…`
    }
  }
  const latency = (v: number | number[]) => (Array.isArray(v) ? v.join(', ') : String(v))
  return which === 'master' ? (
    <>
      <h2>AXI Master</h2>
      <div className="muted">Bên chủ động gửi yêu cầu (CPU, DMA...). Điều khiển AWVALID, WVALID, ARVALID, BREADY, RREADY.</div>
      <table className="kv"><tbody>
        <tr><td>Yêu cầu ghi</td><td>{sc.master.writes.length}</td></tr>
        <tr><td>Yêu cầu đọc</td><td>{sc.master.reads.length}</td></tr>
        <tr><td>Outstanding ghi tối đa</td><td>{sc.master.maxOutstandingWrites}</td></tr>
        <tr><td>Outstanding đọc tối đa</td><td>{sc.master.maxOutstandingReads}</td></tr>
        <tr><td>BREADY</td><td>{rp(sc.master.bready)}</td></tr>
        <tr><td>RREADY</td><td>{rp(sc.master.rready)}</td></tr>
        <tr><td>Đang bay ở c{cycle}</td><td>{inflight.map((t) => t.handle).join(', ') || '–'}</td></tr>
      </tbody></table>
      <div className="muted small">Giới hạn outstanding là cấu hình mô phỏng, không phải giới hạn của AXI4.</div>
    </>
  ) : (
    <>
      <h2>AXI Slave</h2>
      <div className="muted">Bên phục vụ yêu cầu (bộ nhớ). Điều khiển AWREADY, WREADY, ARREADY, BVALID, RVALID.</div>
      <table className="kv"><tbody>
        <tr><td>AWREADY</td><td>{rp(sc.slave.awready)}</td></tr>
        <tr><td>WREADY</td><td>{rp(sc.slave.wready)}</td></tr>
        <tr><td>ARREADY</td><td>{rp(sc.slave.arready)}</td></tr>
        <tr><td>Độ trễ B</td><td>{latency(sc.slave.bLatency)} chu kỳ</td></tr>
        <tr><td>Độ trễ R</td><td>{latency(sc.slave.rLatency)} chu kỳ</td></tr>
        <tr><td>Thứ tự phản hồi</td><td>{sc.slave.respOrder === 'random' ? 'ngẫu nhiên giữa các ID khác nhau' : 'cũ nhất trước'} (cùng ID luôn giữ thứ tự)</td></tr>
      </tbody></table>
    </>
  )
}

export function Inspector(p: {
  selection: Selection; samples: CycleSample[]; mon: MonitorResult; cycle: number; sc: Scenario; onSeek: (c: number) => void
}) {
  const { selection } = p
  if (selection.kind === 'channel') return <div className="panel-body"><ChannelInspector ch={selection.ch} {...p} /></div>
  if (selection.kind === 'block') return <div className="panel-body"><BlockInspector which={selection.which} sc={p.sc} mon={p.mon} cycle={p.cycle} /></div>
  const t = p.mon.txns.find((x) => x.handle === selection.handle)
  return <div className="panel-body">{t ? <TxnInspector t={t} mon={p.mon} cycle={p.cycle} bus={p.sc.bus} onSeek={p.onSeek} /> : 'Không tìm thấy giao dịch'}</div>
}

export function EventLog({ events, errors, cycle, onSeek, tab, setTab }: {
  events: SimEvent[]; errors: ProtocolError[]; cycle: number; onSeek: (c: number) => void; tab: 'events' | 'errors'; setTab: (t: 'events' | 'errors') => void
}) {
  const visible = events.filter((e) => e.type !== 'VALID' && Math.abs(e.cycle - cycle) <= 6)
  return (
    <div className="log">
      <div className="tabs">
        <button className={tab === 'events' ? 'on' : ''} onClick={() => setTab('events')}>Sự kiện quanh c{cycle}</button>
        <button className={`${tab === 'errors' ? 'on' : ''} ${errors.length ? 'err' : ''}`} onClick={() => setTab('errors')}>Lỗi giao thức ({errors.length})</button>
      </div>
      <div className="log-body">
        {tab === 'events' ? (
          visible.length ? visible.map((e) => (
            <button key={e.id} className={`ev ${e.cycle === cycle ? 'cur' : ''} ev-${e.type}`} onClick={() => onSeek(e.cycle)}>
              <span className="mono">c{e.cycle}</span>
              {e.channel && <b style={{ color: CH_COLOR[e.channel] }}>{e.channel}</b>}
              <span>{e.text}</span>
            </button>
          )) : <div className="muted small">Không có sự kiện trong khoảng này.</div>
        ) : (
          errors.length ? errors.map((e, i) => (
            <button key={i} className="ev ev-PROTOCOL_ERROR" onClick={() => onSeek(e.cycle)}>
              <span className="mono">c{e.cycle}</span><b style={{ color: CH_COLOR[e.channel] }}>{e.channel}</b>
              <span>{e.txn ? `${e.txn} · ` : ''}{e.code}: {e.message}</span>
            </button>
          )) : <div className="ok small">Không có lỗi: kịch bản tuân thủ giao thức.</div>
        )}
      </div>
    </div>
  )
}
