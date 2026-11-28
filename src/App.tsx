import { useCallback, useEffect, useMemo, useState } from 'react'
import { monitor } from './monitor/monitor'
import { AxiScene } from './scene/AxiScene'
import { SCENARIOS } from './scenarios'
import { defaultByte, simulate } from './sim/engine'
import type { Selection } from './ui/common'
import { EventLog, Explorer, Inspector } from './ui/Panels'
import { usePlayback } from './ui/usePlayback'
import { Waveform } from './ui/Waveform'

const SPEEDS = [0.5, 1, 2, 4, 8]

export default function App() {
  const [key, setKey] = useState(SCENARIOS[0].key)
  const sc = SCENARIOS.find((s) => s.key === key)!
  // The whole simulation is computed once per scenario; the UI is only a player.
  const sim = useMemo(() => simulate(sc), [sc])
  const mon = useMemo(() => monitor(sim.samples, sc.bus, defaultByte), [sim, sc])
  const pb = usePlayback(sim.samples.length)
  const [selection, setSelection] = useState<Selection>({ kind: 'channel', ch: 'AW' })
  const [zoom, setZoom] = useState(44)
  const [tab, setTab] = useState<'events' | 'errors'>('events')

  const changeScenario = (k: string) => {
    setKey(k)
    pb.setPlaying(false)
    pb.seek(0)
    setSelection({ kind: 'channel', ch: 'AW' })
    setTab(k === 'errors' ? 'errors' : 'events')
  }

  const seek = useCallback((c: number) => { pb.setPlaying(false); pb.seek(c) }, [pb])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'SELECT') return
      if (e.code === 'Space') { e.preventDefault(); pb.toggle() }
      if (e.code === 'ArrowRight') seek(pb.cycle + 1)
      if (e.code === 'ArrowLeft') seek(pb.cycle - 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pb, seek])

  const sample = sim.samples[pb.cycle]
  const last = sim.samples.length - 1

  return (
    <div className="app">
      <header>
        <div className="brand"><b>AXI4</b> Protocol Visualizer <span className="muted">· 1 master · 1 slave · 5 kênh</span></div>
        <select value={key} onChange={(e) => { changeScenario(e.target.value); e.target.blur() }} aria-label="Kịch bản">
          {SCENARIOS.map((s) => <option key={s.key} value={s.key}>{s.title}</option>)}
        </select>
        <div className="controls">
          <button onClick={() => seek(0)} title="Về đầu">⏮</button>
          <button onClick={() => seek(pb.cycle - 1)} title="Lùi 1 chu kỳ (←)">◀</button>
          <button className="play" onClick={pb.toggle} title="Chạy / dừng (Space)">{pb.playing ? '⏸' : '▶'}</button>
          <button onClick={() => seek(pb.cycle + 1)} title="Tiến 1 chu kỳ (→)">▶|</button>
          <button onClick={() => seek(last)} title="Về cuối">⏭</button>
          <select value={pb.speed} onChange={(e) => { pb.setSpeed(Number(e.target.value)); e.target.blur() }} aria-label="Tốc độ">
            {SPEEDS.map((v) => <option key={v} value={v}>{v} chu kỳ/s</option>)}
          </select>
          <input type="range" min={0} max={last} value={pb.cycle} onChange={(e) => seek(Number(e.target.value))} aria-label="Chu kỳ" />
          <span className="mono cyc">c{pb.cycle}/{last}</span>
        </div>
      </header>
      <div className="desc">{sc.description}</div>

      <main>
        <aside className="left">
          <Explorer sample={sample} mon={mon} cycle={pb.cycle} selection={selection} onSelect={setSelection} />
        </aside>
        <section className="view">
          <AxiScene samples={sim.samples} cycle={pb.cycle} txns={mon.txns} errors={mon.errors} carrier={mon.carrier}
            tRef={pb.tRef} playing={pb.playing} selection={selection} onSelect={setSelection} />
          <div className="legend">
            <span><i className="lamp on" /> đèn sáng = tín hiệu bằng 1</span>
            <span>khối đứng chờ = VALID mà chưa READY, đỏ dần khi chờ lâu</span>
            <span>khối bay = handshake</span>
            <span>toa trên W/R = beat của burst, toa vàng = LAST</span>
            <span>vòng đỏ = lỗi giao thức</span>
            <span>ô trong Slave = giao dịch đang chờ</span>
          </div>
        </section>
        <aside className="right">
          <Inspector selection={selection} samples={sim.samples} mon={mon} cycle={pb.cycle} sc={sc} onSeek={seek} />
        </aside>
      </main>

      <footer>
        <div className="wave-wrap">
          <div className="wave-head">
            <b>Waveform</b>
            <span className="muted small">▼ = handshake ở cạnh lên · nền màu = có truyền · vạch đỏ = lỗi · bấm để nhảy tới chu kỳ</span>
            <span className="zoom">
              <button onClick={() => setZoom((z) => Math.max(12, z - 6))}>−</button>
              <button onClick={() => setZoom((z) => Math.min(90, z + 6))}>+</button>
            </span>
          </div>
          <Waveform samples={sim.samples} bus={sc.bus} cycle={pb.cycle} pxPerCycle={zoom} errors={mon.errors}
            carrier={mon.carrier} selectedTxn={selection.kind === 'txn' ? selection.handle : undefined}
            selectedCh={selection.kind === 'channel' ? selection.ch : undefined} onSeek={seek} />
        </div>
        <EventLog events={mon.events} errors={mon.errors} cycle={pb.cycle} onSeek={seek} tab={tab} setTab={setTab} />
      </footer>
    </div>
  )
}
