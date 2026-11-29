/**
 * 3D view of one AXI master and one slave joined by five independent channels.
 *
 * Every visual is derived from the precomputed CycleSample[] and the monitor result:
 *   - lane glow      : dim = idle, bright = VALID, brightest = handshake
 *   - VALID lamp     : at the source end of the lane
 *   - READY lamp     : at the sink end of the lane
 *   - packet         : waits at the source while stalled, flies to the sink on a handshake
 *   - stall heat     : a waiting packet (and its lane) turns red as the stall gets longer
 *   - burst train    : one car per beat above W/R, beat 0 nearest the sink, LAST beat in gold
 *   - error burst    : red flash, shockwave and sparks where/when the checker flags a violation
 *   - slave rack     : one slot per accepted transaction, filled by data beats, pulsing while waiting for B
 * Animation never changes protocol state; it only reads it.
 */
import { Grid, Html, OrbitControls, RoundedBox } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { useEffect, useMemo, useRef, type MutableRefObject, type ReactNode } from 'react'
import { Color, type Group, type Mesh, type MeshBasicMaterial, type MeshStandardMaterial, type PerspectiveCamera } from 'three'
import type { ProtocolError, Txn } from '../monitor/monitor'
import { txnPhase } from '../monitor/monitor'
import type { Channel, CycleSample } from '../protocol/types'
import { CHANNEL_SOURCE, channelSample } from '../protocol/types'
import type { Selection } from '../ui/common'
import { CH_COLOR, CH_NAME, idColor, payloadLabel, stallLength } from '../ui/common'

const LANES: { ch: Channel; y: number }[] = [
  { ch: 'AW', y: 2.5 }, { ch: 'W', y: 1.4 }, { ch: 'B', y: 0.3 }, { ch: 'AR', y: -1.2 }, { ch: 'R', y: -2.3 },
]
const BLOCK_X = 5.4
const FACE_X = 4.4
const END_X = 4.05
/** drei <Html> distanceFactor: labels shrink as the camera moves away. */
const DF = 12
const SCENE_W = 16.5
const ERR = '#FF3B3B'
const GOLD = '#FFD23F'
/** Beats drawn as separate cars up to this burst length; longer bursts use a progress bar. */
const MAX_CARS = 16
const CAR_STEP = 0.34
const BAR_W = 3.5
const RACK_ROWS = 7

/** Pull the camera back on narrow (portrait) viewports so both blocks stay in view. */
function FitCamera() {
  const { camera, size } = useThree()
  useEffect(() => {
    const cam = camera as PerspectiveCamera
    const aspect = size.width / Math.max(size.height, 1)
    const half = (cam.fov * Math.PI) / 360
    const need = SCENE_W / 2 / Math.tan(half) / aspect
    cam.position.setLength(Math.max(13.5, Math.min(need, 30)))
    cam.updateProjectionMatrix()
  }, [camera, size.width, size.height])
  return null
}

interface Props {
  samples: CycleSample[]
  cycle: number
  txns: Txn[]
  errors: ProtocolError[]
  carrier: Record<Channel, (string | undefined)[]>
  tRef: MutableRefObject<number>
  playing: boolean
  selection: Selection
  onSelect: (s: Selection) => void
}
type TRef = Props['tRef']

const ease = (f: number) => (f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2)
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
/**
 * Position inside the current cycle (0..1). Paused = a still frame: a cycle reached by seeking
 * (fraction 0) shows its handshakes mid-flight so they still read as transfers.
 */
const cycleFrac = (tRef: TRef, playing: boolean) => {
  const f = tRef.current - Math.floor(tRef.current)
  return playing || f > 0 ? f : 0.5
}

/** 0 for a fresh stall, 1 after 8 or more waiting cycles. */
const heatOf = (stall: number) => clamp01((stall - 1) / 7)
const HOT = new Color(ERR)
function heatColor(ch: Channel, stall: number): string {
  const h = heatOf(stall)
  return h === 0 ? CH_COLOR[ch] : `#${new Color(CH_COLOR[ch]).lerp(HOT, h).getHexString()}`
}

const isLast = (p: unknown) => !!(p as { last?: boolean } | undefined)?.last
const handshake = (s: CycleSample, ch: Channel) => {
  const x = channelSample(s, ch)
  return s.aresetn && x.valid && x.ready
}

interface BurstInfo { done: number; total?: number; onBus: boolean; last: boolean }

/**
 * Where the W or R channel is inside its current burst, from the signals alone
 * (beats since the previous xLAST); the total comes from the carrying transaction when known.
 */
function burstInfo(samples: CycleSample[], c: number, ch: 'W' | 'R', txns: Txn[], carrier: Props['carrier']): BurstInfo | null {
  const s = samples[c]
  const cur = channelSample(s, ch)
  let ref = -1
  if (s.aresetn && cur.valid) ref = c
  else {
    for (let k = c - 1; k >= 0 && samples[k].aresetn; k--) {
      if (handshake(samples[k], ch)) {
        if (!isLast(channelSample(samples[k], ch).payload)) ref = k
        break
      }
    }
  }
  if (ref < 0) return null
  const t = txns.find((x) => x.handle === carrier[ch][ref])
  // a burst whose xLAST never came (checker error) must not hang on screen after its transaction ended
  if (t?.completedCycle !== undefined && t.completedCycle < c) return null
  let done = 0
  if (t) done = t.beats.filter((b) => b.cycle < c).length
  else {
    for (let k = c - 1; k >= 0 && samples[k].aresetn; k--) {
      if (!handshake(samples[k], ch)) continue
      if (isLast(channelSample(samples[k], ch).payload)) break
      done++
    }
  }
  return { done, total: t ? t.len + 1 : undefined, onBus: ref === c, last: ref === c && isLast(cur.payload) }
}

function Packet({ ch, sample, tRef, playing, stall, last, beat }: {
  ch: Channel; sample: CycleSample; tRef: TRef; playing: boolean; stall: number; last: boolean; beat?: string
}) {
  const group = useRef<Group>(null)
  const mesh = useRef<Mesh>(null)
  const ring = useRef<Mesh>(null)
  const s = channelSample(sample, ch)
  const transfer = sample.aresetn && s.valid && s.ready
  const dir = CHANNEL_SOURCE[ch] === 'M' ? 1 : -1
  const src = -dir * END_X
  const dst = dir * END_X
  const visible = sample.aresetn && s.valid
  const color = transfer ? CH_COLOR[ch] : heatColor(ch, stall)
  const heat = transfer ? 0 : heatOf(stall)

  useFrame((state) => {
    if (!group.current || !mesh.current) return
    const t = state.clock.elapsedTime
    const f = cycleFrac(tRef, playing)
    if (transfer) {
      group.current.position.x = src + (dst - src) * ease(f)
      mesh.current.scale.setScalar(1)
    } else {
      // the longer the wait, the faster and harder the packet "pushes" against the closed READY
      group.current.position.x = src + dir * 0.45
      mesh.current.scale.setScalar(playing ? 1 + (0.12 + 0.1 * heat) * Math.sin(t * (8 + 10 * heat)) : 1)
    }
    if (ring.current && playing) ring.current.rotation.z = t * 4
  })

  // Always mounted (hidden when idle): mounting/unmounting drei <Html> every cycle is costly and noisy.
  return (
    <group ref={group} visible={visible}>
      <mesh ref={mesh}>
        <boxGeometry args={[0.62, 0.34, 0.34]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={transfer ? 3 : 1.4 + heat} toneMapped={false} />
      </mesh>
      {/* gold ring = this beat carries xLAST */}
      <group rotation={[0, Math.PI / 2, 0]}>
        <mesh ref={ring} visible={last}>
          <torusGeometry args={[0.34, 0.03, 8, 40, Math.PI * 1.6]} />
          <meshBasicMaterial color={GOLD} toneMapped={false} />
        </mesh>
      </group>
      <Html position={[0, 0.42, 0]} center zIndexRange={[20, 0]} distanceFactor={DF}>
        <div className={`pkt-label ${transfer ? 'go' : 'wait'}`} style={{ borderColor: color, display: visible ? undefined : 'none' }}>
          {beat && <span className="beat">{beat} · </span>}
          {payloadLabel(sample, ch)}
          {!transfer && stall >= 2 && <span className="stall" style={{ color }}> · chờ {stall} chu kỳ</span>}
        </div>
      </Html>
    </group>
  )
}

function Lamp({ x, on, color, label }: { x: number; on: boolean; color: string; label: string }) {
  return (
    <group position={[x, 0, 0]}>
      <mesh>
        <sphereGeometry args={[0.13, 20, 20]} />
        <meshStandardMaterial color={on ? color : '#1a2138'} emissive={on ? color : '#000000'} emissiveIntensity={on ? 3.2 : 0} toneMapped={false} />
      </mesh>
      <Html position={[0, -0.32, 0]} center zIndexRange={[10, 0]} distanceFactor={DF}>
        <div className={`lamp-label ${on ? 'on' : ''}`}>{label}</div>
      </Html>
    </group>
  )
}

/** One car per beat, beat 0 nearest the sink (the front of the train); the LAST beat is gold. */
function BurstRail({ ch, info }: { ch: Channel; info: BurstInfo }) {
  const dir = CHANNEL_SOURCE[ch] === 'M' ? 1 : -1
  const n = info.total ?? info.done + 1
  const color = CH_COLOR[ch]
  const lastIdx = info.total !== undefined ? n - 1 : -1
  if (n > MAX_CARS) {
    const w = (BAR_W * info.done) / n
    return (
      <group position={[0, 0.3, 0]}>
        <mesh>
          <boxGeometry args={[BAR_W, 0.08, 0.08]} />
          <meshStandardMaterial color="#26304f" />
        </mesh>
        {w > 0 && (
          <mesh position={[dir * (BAR_W / 2 - w / 2), 0, 0.01]}>
            <boxGeometry args={[w, 0.1, 0.1]} />
            <meshStandardMaterial color={color} emissive={color} emissiveIntensity={1.6} toneMapped={false} />
          </mesh>
        )}
        <mesh position={[-dir * BAR_W / 2, 0, 0.01]}>
          <boxGeometry args={[0.08, 0.16, 0.12]} />
          <meshStandardMaterial color={GOLD} emissive={GOLD} emissiveIntensity={info.last ? 3 : 0.6} toneMapped={false} />
        </mesh>
      </group>
    )
  }
  return (
    <group position={[0, 0.3, 0]}>
      {Array.from({ length: n }, (_, i) => {
        const sent = i < info.done
        const cur = i === info.done && info.onBus
        const gold = i === lastIdx
        const c = cur ? '#ffffff' : gold ? GOLD : sent ? color : '#26304f'
        const glow = cur ? 3 : sent ? (gold ? 2.4 : 1.6) : gold ? 0.5 : 0
        return (
          <mesh key={i} position={[dir * ((n - 1) / 2 - i) * CAR_STEP, 0, 0]} scale={cur ? 1.3 : 1}>
            <boxGeometry args={[0.26, 0.14, 0.14]} />
            <meshStandardMaterial color={c} emissive={c} emissiveIntensity={glow} toneMapped={false} />
          </mesh>
        )
      })}
    </group>
  )
}

const SPARKS = 12

/** Shockwave ring and sparks, spread over the two cycles after the violation. */
function ErrorBurst({ x, cycle, tRef }: { x: number; cycle: number; tRef: TRef }) {
  const ring = useRef<Mesh>(null)
  const sparks = useRef<Group>(null)
  useFrame(() => {
    // driven by playback time only, so a paused scene shows a still frame of the burst
    const f = clamp01((tRef.current - cycle) / 2)
    if (ring.current) {
      ring.current.scale.setScalar(1 + f * 9)
      ;(ring.current.material as MeshBasicMaterial).opacity = 1 - f
    }
    sparks.current?.children.forEach((m, i) => {
      const a = (i / SPARKS) * Math.PI * 2 + 0.3
      const r = 0.2 + ease(f) * 1.5
      m.position.set(Math.cos(a) * r, Math.sin(a) * r, 0)
      m.scale.setScalar(Math.max(0.001, 1 - f))
    })
  })
  return (
    <group position={[x, 0, 0.05]}>
      <mesh ref={ring}>
        <ringGeometry args={[0.12, 0.17, 48]} />
        <meshBasicMaterial color={ERR} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      <group ref={sparks}>
        {Array.from({ length: SPARKS }, (_, i) => (
          <mesh key={i}>
            <boxGeometry args={[0.07, 0.07, 0.07]} />
            <meshBasicMaterial color={i % 2 ? '#FFB020' : ERR} toneMapped={false} />
          </mesh>
        ))}
      </group>
    </group>
  )
}

interface LaneFx {
  stall: number
  burst: BurstInfo | null
  /** Violations on this lane flagged at this cycle or the one before. */
  errors: ProtocolError[]
  errX: number
}

function Lane({ ch, y, sample, selected, highlighted, fx, tRef, playing, onSelect }: {
  ch: Channel; y: number; sample: CycleSample; selected: boolean; highlighted: boolean
  fx: LaneFx; tRef: TRef; playing: boolean; onSelect: () => void
}) {
  const mat = useRef<MeshStandardMaterial>(null)
  const s = channelSample(sample, ch)
  const transfer = sample.aresetn && s.valid && s.ready
  const err = fx.errors.length > 0
  const color = err ? ERR : transfer ? CH_COLOR[ch] : heatColor(ch, fx.stall)
  const intensity = transfer ? 2.4 : s.valid ? 1.1 + heatOf(fx.stall) : selected ? 0.6 : 0.22
  const dir = CHANNEL_SOURCE[ch] === 'M' ? 1 : -1

  useFrame((state) => {
    if (!mat.current) return
    mat.current.emissiveIntensity = err
      ? (playing ? 1.6 + 1.4 * Math.abs(Math.sin(state.clock.elapsedTime * 14)) : 2.6)
      : highlighted ? 1.4 : intensity
  })

  return (
    <group position={[0, y, 0]}>
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[selected || err ? 0.075 : 0.05, selected || err ? 0.075 : 0.05, FACE_X * 2, 16]} />
        <meshStandardMaterial ref={mat} color={color} emissive={highlighted && !err ? '#ffffff' : color} toneMapped={false} />
      </mesh>
      {/* larger invisible hit area for clicking */}
      <mesh rotation={[0, 0, Math.PI / 2]} onClick={(e) => { e.stopPropagation(); onSelect() }}
        onPointerOver={() => (document.body.style.cursor = 'pointer')} onPointerOut={() => (document.body.style.cursor = '')}>
        <cylinderGeometry args={[0.32, 0.32, FACE_X * 2, 8]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {[-2.2, 0, 2.2].map((x) => (
        <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, -dir * Math.PI / 2]}>
          <coneGeometry args={[0.1, 0.26, 12]} />
          <meshStandardMaterial color={color} emissive={color} emissiveIntensity={intensity * 0.8} toneMapped={false} />
        </mesh>
      ))}
      <Lamp x={-dir * (FACE_X - 0.18)} on={sample.aresetn && s.valid} color={CH_COLOR[ch]} label={`${ch}VALID`} />
      <Lamp x={dir * (FACE_X - 0.18)} on={sample.aresetn && s.ready} color={CH_COLOR[ch]} label={`${ch}READY`} />
      {fx.burst && <BurstRail ch={ch} info={fx.burst} />}
      {err && <ErrorBurst key={fx.errors[0].cycle} x={fx.errX} cycle={fx.errors[0].cycle} tRef={tRef} />}

      {/* labels stay mounted and are hidden with CSS (see Packet) */}
      <Html position={[0, -0.36, 0]} center zIndexRange={[5, 0]} distanceFactor={DF}>
        <div className={`lane-label ${selected ? 'sel' : ''}`} style={{ color: CH_COLOR[ch] }} onClick={onSelect}>
          <b>{ch}</b> · {CH_NAME[ch]}
        </div>
      </Html>
      <Html position={[fx.errX, 0.78, 0]} center zIndexRange={[30, 0]} distanceFactor={DF}>
        <div className="err-label" style={{ display: err ? undefined : 'none' }}>
          ⚠ {fx.errors[0]?.code}{fx.errors.length > 1 ? ` +${fx.errors.length - 1}` : ''}
        </div>
      </Html>
    </group>
  )
}

/** Progress of an accepted transaction inside the slave: data beats received/sent out of AxLEN+1. */
function RackSlot({ t, cycle, x, y, selected, playing, onSelect }: {
  t: Txn; cycle: number; x: number; y: number; selected: boolean; playing: boolean; onSelect: () => void
}) {
  const fill = useRef<MeshStandardMaterial>(null)
  const n = t.len + 1
  const p = t.beats.filter((b) => b.cycle < cycle).length / n
  const waitB = t.kind === 'write' && t.lastDataCycle !== undefined && t.lastDataCycle < cycle
  const c = idColor(t.id)
  useFrame((state) => {
    if (fill.current) fill.current.emissiveIntensity = waitB ? (playing ? 1.4 + Math.sin(state.clock.elapsedTime * 6) : 2) : 1.2
  })
  const w = Math.max(0.06, 0.72 * p)
  return (
    <group position={[x, y, 1.06]}>
      <mesh onClick={(e) => { e.stopPropagation(); onSelect() }}
        onPointerOver={() => (document.body.style.cursor = 'pointer')} onPointerOut={() => (document.body.style.cursor = '')}>
        <boxGeometry args={[0.8, 0.3, 0.05]} />
        <meshStandardMaterial color={selected ? '#e8eeff' : '#0d1430'} emissive={selected ? '#ffffff' : '#000000'} emissiveIntensity={selected ? 0.8 : 0} />
      </mesh>
      <mesh position={[-0.36 + w / 2, 0, 0.03]}>
        <boxGeometry args={[w, 0.22, 0.04]} />
        <meshStandardMaterial ref={fill} color={c} emissive={c} toneMapped={false} />
      </mesh>
    </group>
  )
}

function SlaveRack({ txns, cycle, selTxn, playing, onSelect }: {
  txns: Txn[]; cycle: number; selTxn?: string; playing: boolean; onSelect: (s: Selection) => void
}) {
  const cols = [txns.filter((t) => t.kind === 'write'), txns.filter((t) => t.kind === 'read')]
  return (
    <>
      <Html position={[0, 2.78, 1.06]} center zIndexRange={[5, 0]} distanceFactor={DF}>
        <div className="rack-head">
          <span>GHI {cols[0].length}</span><span>ĐỌC {cols[1].length}</span>
        </div>
      </Html>
      {cols.map((col, ci) => col.slice(0, RACK_ROWS).map((t, i) => (
        <RackSlot key={t.handle} t={t} cycle={cycle} x={ci === 0 ? -0.45 : 0.45} y={2.4 - i * 0.42}
          selected={selTxn === t.handle} playing={playing} onSelect={() => onSelect({ kind: 'txn', handle: t.handle })} />
      )))}
    </>
  )
}

function Block({ side, title, sub, selected, onSelect, children }: {
  side: -1 | 1; title: string; sub: string; selected: boolean; onSelect: () => void; children?: ReactNode
}) {
  return (
    <group position={[side * BLOCK_X, 0.1, 0]}>
      <RoundedBox args={[2, 6.6, 2]} radius={0.16} smoothness={4}
        onClick={(e) => { e.stopPropagation(); onSelect() }}
        onPointerOver={() => (document.body.style.cursor = 'pointer')} onPointerOut={() => (document.body.style.cursor = '')}>
        <meshStandardMaterial color={selected ? '#1d2a52' : '#121a33'} metalness={0.35} roughness={0.45}
          emissive={selected ? '#2b3f7a' : '#0b1020'} emissiveIntensity={0.6} />
      </RoundedBox>
      <Html position={[0, 3.75, 0]} center zIndexRange={[5, 0]} distanceFactor={DF}>
        <div className="block-label" onClick={onSelect}><b>{title}</b><span>{sub}</span></div>
      </Html>
      {children}
    </group>
  )
}

/** In-flight transactions on the master: one chip per transaction, coloured by AXI ID. */
function MasterChips({ chips }: { chips: Txn[] }) {
  return (
    <>
      {chips.slice(0, 12).map((t, i) => (
        <mesh key={t.handle} position={[(i % 3 - 1) * 0.55, 2.55 - Math.floor(i / 3) * 0.5, 1.05]}>
          <boxGeometry args={[0.42, 0.32, 0.08]} />
          <meshStandardMaterial color={idColor(t.id)} emissive={idColor(t.id)} emissiveIntensity={1.2} toneMapped={false} />
        </mesh>
      ))}
    </>
  )
}

function Clock({ tRef, playing }: { tRef: TRef; playing: boolean }) {
  const mesh = useRef<Mesh>(null)
  useFrame(() => {
    if (!mesh.current) return
    // paused: hold the clock high (the rising edge where this cycle's transfers are sampled)
    const f = playing ? tRef.current % 1 : 0
    const high = f < 0.5
    const m = mesh.current.material as unknown as { emissiveIntensity: number }
    m.emissiveIntensity = high ? 2.5 : 0.2
  })
  return (
    <group position={[0, 3.75, 0]}>
      <mesh ref={mesh}>
        <torusGeometry args={[0.22, 0.05, 12, 32]} />
        <meshStandardMaterial color={GOLD} emissive={GOLD} toneMapped={false} />
      </mesh>
    </group>
  )
}

export function AxiScene(p: Props) {
  const { samples, cycle, txns, errors, carrier, selection, onSelect } = p
  const sample = samples[cycle]
  const inflight = useMemo(() => txns.filter((t) => {
    const ph = txnPhase(t, cycle)
    return ph !== 'future' && ph !== 'done'
  }), [txns, cycle])
  const accepted = inflight.filter((t) => t.addrCycle < cycle)
  const selTxn = selection.kind === 'txn' ? selection.handle : undefined

  const fx = useMemo(() => {
    const out = {} as Record<Channel, LaneFx>
    for (const { ch } of LANES) {
      const dir = CHANNEL_SOURCE[ch] === 'M' ? 1 : -1
      const errs = errors.filter((e) => e.channel === ch && cycle >= e.cycle && cycle <= e.cycle + 1)
      // a violation found on a handshake bursts at the sink; one found while waiting bursts at the source
      const errX = errs.length && handshake(samples[errs[0].cycle], ch) ? dir * (END_X - 0.3) : -dir * (END_X - 0.45)
      const v = sample.aresetn && channelSample(sample, ch).valid
      out[ch] = {
        stall: v ? stallLength(samples, ch, cycle) : 0,
        burst: ch === 'W' || ch === 'R' ? burstInfo(samples, cycle, ch, txns, carrier) : null,
        errors: errs,
        errX,
      }
    }
    return out
  }, [samples, sample, cycle, txns, errors, carrier])

  return (
    <Canvas camera={{ position: [0, 1.2, 13.5], fov: 45 }} dpr={[1, 2]} onPointerMissed={() => undefined}>
      <color attach="background" args={['#060a15']} />
      <fog attach="fog" args={['#060a15', 18, 34]} />
      <ambientLight intensity={0.5} />
      <directionalLight position={[4, 8, 6]} intensity={1.1} />
      <pointLight position={[0, 0, 5]} intensity={8} color="#6aa0ff" />

      <Block side={-1} title="AXI MASTER" sub="CPU / DMA"
        selected={selection.kind === 'block' && selection.which === 'master'} onSelect={() => onSelect({ kind: 'block', which: 'master' })}>
        <MasterChips chips={inflight} />
      </Block>
      <Block side={1} title="AXI SLAVE" sub="Memory"
        selected={selection.kind === 'block' && selection.which === 'slave'} onSelect={() => onSelect({ kind: 'block', which: 'slave' })}>
        <SlaveRack txns={accepted} cycle={cycle} selTxn={selTxn} playing={p.playing} onSelect={onSelect} />
      </Block>

      {LANES.map(({ ch, y }) => {
        const b = fx[ch].burst
        const s = channelSample(sample, ch)
        return (
          <group key={ch}>
            <Lane ch={ch} y={y} sample={sample} fx={fx[ch]} tRef={p.tRef} playing={p.playing}
              selected={selection.kind === 'channel' && selection.ch === ch}
              highlighted={!!selTxn && carrier[ch][cycle] === selTxn}
              onSelect={() => onSelect({ kind: 'channel', ch })} />
            <group position={[0, y, 0]}>
              <Packet ch={ch} sample={sample} tRef={p.tRef} playing={p.playing} stall={fx[ch].stall}
                last={(ch === 'W' || ch === 'R') && sample.aresetn && s.valid && (b?.last ?? isLast(s.payload))}
                beat={b?.onBus ? `beat ${b.done + 1}/${b.total ?? '?'}` : undefined} />
            </group>
          </group>
        )
      })}

      <Clock tRef={p.tRef} playing={p.playing} />
      <FitCamera />
      <Html position={[0, 4.4, 0]} center zIndexRange={[5, 0]} distanceFactor={DF}>
        <div className="cycle-badge">ACLK · chu kỳ <b>{cycle}</b>{!sample.aresetn && <span className="rst"> · RESET</span>}</div>
      </Html>

      <Grid position={[0, -3.6, 0]} args={[40, 40]} cellColor="#16203d" sectionColor="#22305c" cellSize={0.5}
        sectionSize={2.5} fadeDistance={32} infiniteGrid />
      <OrbitControls makeDefault enablePan minDistance={6} maxDistance={24} maxPolarAngle={Math.PI * 0.62} target={[0, 0.3, 0]} />
      <EffectComposer>
        <Bloom intensity={1.05} luminanceThreshold={0.35} luminanceSmoothing={0.2} mipmapBlur />
      </EffectComposer>
    </Canvas>
  )
}
