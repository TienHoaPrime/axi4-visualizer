/**
 * Playback clock for the UI. It only chooses WHICH precomputed cycle to show;
 * the protocol result never depends on it.
 *
 * tRef holds a fractional time (e.g. 12.4 = 40% through cycle 12) read by the 3D scene every frame.
 * React state `cycle` changes only when the integer cycle changes.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export function usePlayback(cycleCount: number) {
  const tRef = useRef(0)
  const [cycle, setCycle] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(2)
  const speedRef = useRef(speed)
  speedRef.current = speed
  const end = Math.max(cycleCount - 0.001, 0)

  useEffect(() => {
    if (!playing) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      // The first rAF timestamp can be earlier than the performance.now() taken above; a negative dt
      // would push t below 0 and select cycle -1.
      const dt = Math.max(0, Math.min((now - last) / 1000, 0.1))
      last = now
      let t = tRef.current + dt * speedRef.current
      if (t >= end) {
        t = end
        setPlaying(false)
      }
      tRef.current = t
      const c = Math.floor(t)
      setCycle((p) => (p === c ? p : c))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, end])

  const seek = useCallback((c: number) => {
    const v = Math.max(0, Math.min(cycleCount - 1, Math.round(c)))
    tRef.current = v
    setCycle(v)
  }, [cycleCount])

  const toggle = useCallback(() => {
    setPlaying((p) => {
      if (!p && tRef.current >= end) {
        tRef.current = 0
        setCycle(0)
      }
      return !p
    })
  }, [end])

  return { tRef, cycle, playing, setPlaying, toggle, speed, setSpeed, seek }
}
