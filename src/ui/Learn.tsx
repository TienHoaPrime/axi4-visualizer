/** Learn mode: lesson cards to pick a scenario, and a caption that narrates the current cycle. */
import type { Scenario } from '../sim/scenario'
import { CH_COLOR } from './common'
import { WATCH } from './lessons'
import type { Line } from './narrate'

export function Lessons({ scenarios, current, onPick }: {
  scenarios: Scenario[]; current: string; onPick: (key: string) => void
}) {
  return (
    <div className="lessons">
      <h3>Bài học</h3>
      {scenarios.map((s) => {
        const on = s.key === current
        return (
          <button key={s.key} className={`lesson ${on ? 'on' : ''}`} onClick={() => onPick(s.key)}>
            <b>{s.title}</b>
            {on && <span className="lesson-desc">{s.description}</span>}
            {on && WATCH[s.key] && <span className="lesson-watch"><i>Để ý:</i> {WATCH[s.key]}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function Caption({ cycle, lines }: { cycle: number; lines: Line[] }) {
  return (
    <div className="caption" aria-live="polite">
      <span className="cap-cyc mono">c{cycle}</span>
      <div className="cap-lines">
        {lines.map((l, i) => (
          <p key={i} className={`cap cap-${l.kind}`}>
            {l.ch && <b className="cap-ch" style={{ color: l.kind === 'error' ? undefined : CH_COLOR[l.ch] }}>{l.ch}</b>}
            {l.text}
          </p>
        ))}
      </div>
    </div>
  )
}
