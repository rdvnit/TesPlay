import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import { endLabel, endModes, time } from './seeker-time';

export default function Seeker({ start, end, position, buffered, total, rate, disabled, onSeek, onSkip, onHold }: {
  start: number; end: number; position: number; buffered: number; total: number; rate: number; disabled: boolean;
  onSeek: (seconds: number) => void; onSkip: (seconds: number) => void; onHold: (held: boolean) => void;
}) {
  const [held, setHeld] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [mode, setMode] = useState(0);
  const [, tick] = useState(0);
  const target = useRef<number | null>(null);
  const hold = useRef(onHold);
  hold.current = onHold;
  useEffect(() => () => hold.current(false), []);
  useEffect(() => {
    if (endModes[mode] !== 'ends') return;
    const id = window.setInterval(() => tick(n => n + 1), 10000);
    return () => window.clearInterval(id);
  }, [mode]);
  const shown = drag ?? position;
  const share = (seconds: number) => end > start ? Math.max(0, Math.min(1, (seconds - start) / (end - start))) : 0;
  const grab = (on: boolean) => { target.current = null; setHeld(on); setDrag(null); hold.current(on); };
  const release = () => { const goal = target.current; if (!held) return; grab(false); if (goal !== null) onSeek(goal); };
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect(), inset = 12 * box.width / event.currentTarget.offsetWidth;
    target.current = start + Math.max(0, Math.min(1, (event.clientX - box.left - inset) / (box.width - inset * 2))) * (end - start);
    setDrag(target.current);
  };
  return <div className="pl-seeker">
    <span className="pl-now-time" style={{ minWidth: `${time(total).length}ch` }}>{time(shown)}</span>
    <div className={`pl-hit ${held ? 'is-held' : ''}`} style={{ '--at': share(shown), '--buf': share(buffered) } as CSSProperties} data-disabled={disabled || undefined}
      onPointerDown={event => { if (disabled || held || event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); grab(true); follow(event); }}
      onPointerMove={event => { if (held) follow(event); }} onPointerUp={release} onPointerCancel={() => grab(false)}>
      {held && <div className="pl-bubble" aria-hidden="true">{time(shown)}</div>}
      <div className="tp-scrub" aria-hidden="true"><div className="knob" /></div>
      <input aria-label="Seek playback" aria-valuetext={`${time(shown)} of ${time(total)}`} type="range" min={start} max={Math.max(start, end)} step="0.1" value={Math.min(end, shown)} disabled={disabled}
        onChange={event => onSeek(Number(event.target.value))}
        onKeyDown={event => { const step = ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -10 : ['ArrowRight', 'ArrowUp'].includes(event.key) ? 10 : 0; if (step) { event.preventDefault(); onSkip(step); } }} />
    </div>
    <button type="button" className="pl-end-time" title="Change time display" aria-label={`${endLabel(endModes[mode], shown, total, rate, Date.now())}. Change time display`} onClick={() => setMode(value => (value + 1) % endModes.length)}>{endLabel(endModes[mode], shown, total, rate, Date.now())}</button>
  </div>;
}
