/**
 * 3D view of one AXI master and one slave joined by five independent channels.
 *
 * Every visual is derived from the precomputed CycleSample of the current cycle:
 *   - lane glow      : dim = idle, bright = VALID, brightest = handshake
 *   - VALID lamp     : at the source end of the lane
 *   - READY lamp     : at the sink end of the lane
 *   - packet         : waits at the source while stalled, flies to the sink on a handshake
 * Animation never changes protocol state; it only reads it.
 */
import { Grid, Html, OrbitControls, RoundedBox } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Bloom, EffectComposer } from '@react-three/postprocessing'
import { useEffect, useMemo, useRef, type MutableRefObject } from 'react'
import type { Group, Mesh, PerspectiveCamera } from 'three'
import type { Txn } from '../monitor/monitor'
import { txnPhase } from '../monitor/monitor'
import type { Channel, CycleSample } from '../protocol/types'
import { CHANNEL_SOURCE, channelSample } from '../protocol/types'
import type { Selection } from '../ui/common'
import { CH_COLOR, CH_NAME, idColor, payloadLabel } from '../ui/common'

const LANES: { ch: Channel; y: number }[] = [
  { ch: 'AW', y: 2.5 }, { ch: 'W', y: 1.4 }, { ch: 'B', y: 0.3 }, { ch: 'AR', y: -1.2 }, { ch: 'R', y: -2.3 },
]
const BLOCK_X = 5.4
const FACE_X = 4.4
const END_X = 4.05
/** drei <Html> distanceFactor: labels shrink as the camera moves away. */
const DF = 12
const SCENE_W = 16.5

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
  sample: CycleSample
  cycle: number
  txns: Txn[]
  carrier: Record<Channel, (string | undefined)[]>
  tRef: MutableRefObject<number>
  playing: boolean
  selection: Selection
  onSelect: (s: Selection) => void
}

const ease = (f: number) => (f < 0.5 ? 2 * f * f : 1 - (-2 * f + 2) ** 2 / 2)

function Packet({ ch, sample, tRef, playing }: { ch: Channel; sample: CycleSample; tRef: Props['tRef']; playing: boolean }) {
  const group = useRef<Group>(null)
  const mesh = useRef<Mesh>(null)
  const s = channelSample(sample, ch)
  const transfer = sample.aresetn && s.valid && s.ready
  const dir = CHANNEL_SOURCE[ch] === 'M' ? 1 : -1
  const src = -dir * END_X
  const dst = dir * END_X

  const visible = sample.aresetn && s.valid

  useFrame((state) => {
    if (!group.current || !mesh.current) return
    const f = playing ? tRef.current - Math.floor(tRef.current) : (state.clock.elapsedTime * 0.6) % 1
    if (transfer) {
      group.current.position.x = src + (dst - src) * ease(f)
      mesh.current.scale.setScalar(1)
    } else {
      group.current.position.x = src + dir * 0.45
      mesh.current.scale.setScalar(1 + 0.12 * Math.sin(state.clock.elapsedTime * 8))
    }
  })

  // Always mounted (hidden when idle): mounting/unmounting drei <Html> every cycle is costly and noisy.
  return (
    <group ref={group} visible={visible}>
      <mesh ref={mesh}>
        <boxGeometry args={[0.62, 0.34, 0.34]} />
        <meshStandardMaterial color={CH_COLOR[ch]} emissive={CH_COLOR[ch]} emissiveIntensity={transfer ? 3 : 1.4} toneMapped={false} />
      </mesh>
      <Html position={[0, 0.42, 0]} center zIndexRange={[20, 0]} distanceFactor={DF}>
        <div className={`pkt-label ${transfer ? 'go' : 'wait'}`} style={{ borderColor: CH_COLOR[ch], display: visible ? undefined : 'none' }}>
          {payloadLabel(sample, ch)}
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

function Lane({ ch, y, sample, selected, highlighted, onSelect }: {
  ch: Channel; y: number; sample: CycleSample; selected: boolean; highlighted: boolean; onSelect: () => void
}) {
  const s = channelSample(sample, ch)
  const color = CH_COLOR[ch]
  const transfer = sample.aresetn && s.valid && s.ready
  const intensity = transfer ? 2.4 : s.valid ? 1.1 : selected ? 0.6 : 0.22
  const dir = CHANNEL_SOURCE[ch] === 'M' ? 1 : -1
  return (
    <group position={[0, y, 0]}>
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[selected ? 0.075 : 0.05, selected ? 0.075 : 0.05, FACE_X * 2, 16]} />
        <meshStandardMaterial color={color} emissive={highlighted ? '#ffffff' : color} emissiveIntensity={highlighted ? 1.4 : intensity} toneMapped={false} />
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
      <Lamp x={-dir * (FACE_X - 0.18)} on={sample.aresetn && s.valid} color={color} label={`${ch}VALID`} />
      <Lamp x={dir * (FACE_X - 0.18)} on={sample.aresetn && s.ready} color={color} label={`${ch}READY`} />
      <Html position={[0, -0.36, 0]} center zIndexRange={[5, 0]} distanceFactor={DF}>
        <div className={`lane-label ${selected ? 'sel' : ''}`} style={{ color }} onClick={onSelect}>
          <b>{ch}</b> · {CH_NAME[ch]}
        </div>
      </Html>
    </group>
  )
}

function Block({ side, title, sub, chips, selected, onSelect }: {
  side: -1 | 1; title: string; sub: string; chips: Txn[]; selected: boolean; onSelect: () => void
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
      {/* in-flight transactions: one chip per transaction, coloured by AXI ID */}
      {chips.slice(0, 12).map((t, i) => (
        <mesh key={t.handle} position={[(i % 3 - 1) * 0.55, 2.55 - Math.floor(i / 3) * 0.5, 1.05]}>
          <boxGeometry args={[0.42, 0.32, 0.08]} />
          <meshStandardMaterial color={idColor(t.id)} emissive={idColor(t.id)} emissiveIntensity={1.2} toneMapped={false} />
        </mesh>
      ))}
    </group>
  )
}

function Clock({ tRef, playing }: { tRef: Props['tRef']; playing: boolean }) {
  const mesh = useRef<Mesh>(null)
  useFrame((state) => {
    if (!mesh.current) return
    const f = playing ? tRef.current % 1 : (state.clock.elapsedTime * 0.6) % 1
    const high = f < 0.5
    const m = mesh.current.material as unknown as { emissiveIntensity: number }
    m.emissiveIntensity = high ? 2.5 : 0.2
  })
  return (
    <group position={[0, 3.75, 0]}>
      <mesh ref={mesh}>
        <torusGeometry args={[0.22, 0.05, 12, 32]} />
        <meshStandardMaterial color="#FFD23F" emissive="#FFD23F" toneMapped={false} />
      </mesh>
    </group>
  )
}

export function AxiScene(p: Props) {
  const { sample, cycle, txns, selection, onSelect } = p
  const inflight = useMemo(() => txns.filter((t) => {
    const ph = txnPhase(t, cycle)
    return ph !== 'future' && ph !== 'done'
  }), [txns, cycle])
  const accepted = inflight.filter((t) => t.addrCycle < cycle)
  const selTxn = selection.kind === 'txn' ? selection.handle : undefined

  return (
    <Canvas camera={{ position: [0, 1.2, 13.5], fov: 45 }} dpr={[1, 2]} onPointerMissed={() => undefined}>
      <color attach="background" args={['#060a15']} />
      <fog attach="fog" args={['#060a15', 18, 34]} />
      <ambientLight intensity={0.5} />
      <directionalLight position={[4, 8, 6]} intensity={1.1} />
      <pointLight position={[0, 0, 5]} intensity={8} color="#6aa0ff" />

      <Block side={-1} title="AXI MASTER" sub="CPU / DMA" chips={inflight}
        selected={selection.kind === 'block' && selection.which === 'master'} onSelect={() => onSelect({ kind: 'block', which: 'master' })} />
      <Block side={1} title="AXI SLAVE" sub="Memory" chips={accepted}
        selected={selection.kind === 'block' && selection.which === 'slave'} onSelect={() => onSelect({ kind: 'block', which: 'slave' })} />

      {LANES.map(({ ch, y }) => (
        <group key={ch}>
          <Lane ch={ch} y={y} sample={sample}
            selected={selection.kind === 'channel' && selection.ch === ch}
            highlighted={!!selTxn && p.carrier[ch][cycle] === selTxn}
            onSelect={() => onSelect({ kind: 'channel', ch })} />
          <group position={[0, y, 0]}>
            <Packet ch={ch} sample={sample} tRef={p.tRef} playing={p.playing} />
          </group>
        </group>
      ))}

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
