'use client';

import { useSyncExternalStore } from 'react';
import { Pause, Play, Radio, RotateCcw } from 'lucide-react';
import { SPEEDS } from '@/lib/replay.js';

export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

const noop = () => () => {};

/** Play/pause, 1x/4x/16x, scrubber and Live for a replay controller (lib/replay.js). */
export function ReplayControls({ controller, onLive, demo }) {
  const r = useSyncExternalStore(controller ? controller.subscribe : noop, controller ? controller.getState : () => null, controller ? controller.getState : () => null);
  if (!r) return null;
  return (
    <div className="replay-bar" aria-label="Replay controls">
      <button className="scene-tool selected" aria-label={r.playing ? 'Pause' : 'Play'} onClick={() => controller.toggle()}>{r.playing ? <Pause size={14} /> : <Play size={14} />}</button>
      <div className="speed-group" role="group" aria-label="Speed">{SPEEDS.map((s) => <button key={s} className={`filter-chip ${r.speed === s ? 'on' : ''}`} aria-pressed={r.speed === s} onClick={() => controller.setSpeed(s)}>{s}x</button>)}</div>
      <span className="mono replay-time">{fmtClock(r.t)}</span>
      <input className="scrubber" type="range" min={0} max={Math.max(1, Math.round(r.duration))} step={50} value={Math.round(r.t)} aria-label="Scrub replay" onChange={(e) => controller.seek(Number(e.target.value))} />
      <span className="mono replay-time">{fmtClock(r.duration)}</span>
      <span className="mono replay-count">{r.index + 1}/{r.events.length} events</span>
      {demo ? <button className="mini-button" onClick={() => { controller.seek(0); controller.play(); }}><RotateCcw size={11} /> Restart</button> : <button className="mini-button good" onClick={onLive}><Radio size={11} /> Live</button>}
    </div>
  );
}

