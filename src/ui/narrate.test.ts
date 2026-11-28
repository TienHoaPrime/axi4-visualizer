import { describe, expect, it } from 'vitest'
import { monitor } from '../monitor/monitor'
import { SCENARIOS } from '../scenarios'
import { defaultByte, simulate } from '../sim/engine'
import { WATCH } from './lessons'
import { narrate } from './narrate'

const run = (key: string) => {
  const sc = SCENARIOS.find((s) => s.key === key)!
  const sim = simulate(sc)
  const mon = monitor(sim.samples, sc.bus, defaultByte)
  const all = sim.samples.map((_, c) => narrate(sim.samples, mon, c))
  return { sim, mon, all }
}
const find = (all: ReturnType<typeof narrate>[], re: RegExp) => all.findIndex((ls) => ls.some((l) => re.test(l.text)))

describe('narrate', () => {
  it('explains reset, the address handshake and the last write beat', () => {
    const { all } = run('basic-write')
    expect(all[0][0].text).toMatch(/ARESETn = 0/)
    const aw = find(all, /nhận địa chỉ ghi 0x1000/)
    expect(aw).toBeGreaterThan(0)
    expect(all[aw].find((l) => l.ch === 'AW')!.text).toMatch(/T0/)
    const last = find(all, /Beat 4\/4 của T0.*WLAST = 1/)
    expect(last).toBeGreaterThan(aw)
    expect(find(all, /kết quả ghi của T0: thành công/)).toBeGreaterThan(last)
  })

  it('describes stalls with the waiting time', () => {
    const { all } = run('backpressure')
    expect(find(all, /AWVALID = 1 nhưng AWREADY = 0, đã chờ 2 chu kỳ/)).toBeGreaterThan(0)
  })

  it('puts checker errors first on the cycle they are flagged', () => {
    const { mon, all } = run('errors')
    for (const e of mon.errors) {
      const first = all[e.cycle].findIndex((l) => l.kind === 'error')
      expect(first).toBe(0)
      expect(all[e.cycle].some((l) => l.text.includes(e.code))).toBe(true)
    }
  })

  it('never leaves a cycle without a line', () => {
    for (const sc of SCENARIOS) {
      const { all } = run(sc.key)
      all.forEach((ls) => expect(ls.length).toBeGreaterThan(0))
    }
  })

  it('has a lesson hint for every scenario', () => {
    for (const sc of SCENARIOS) expect(WATCH[sc.key]).toBeTruthy()
  })
})
