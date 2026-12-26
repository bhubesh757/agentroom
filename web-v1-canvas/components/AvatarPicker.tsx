'use client';
import { AVATARS, type AvatarStyle } from '../lib/office/painter';

export function AvatarSwatch({ a, size = 32 }: { a: AvatarStyle; size?: number }) {
  // Same pixel character as the canvas, as inline SVG.
  return (
    <svg width={size} height={size} viewBox="0 0 24 30" aria-hidden="true" shapeRendering="crispEdges">
      <rect x="6" y="0" width="12" height="4" fill={a.hair} />
      <rect x="6" y="2" width="12" height="11" fill={a.skin} />
      <rect x="6" y="2" width="12" height="3" fill={a.hair} />
      <rect x="9" y="7" width="2" height="2" fill="#1b1b1b" />
      <rect x="14" y="7" width="2" height="2" fill="#1b1b1b" />
      <rect x="4" y="13" width="16" height="11" fill={a.body} />
      <rect x="6" y="24" width="5" height="6" fill="#2d3240" />
      <rect x="13" y="24" width="5" height="6" fill="#2d3240" />
    </svg>
  );
}

export default function AvatarPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <fieldset className="avatar-picker">
      <legend>Avatar</legend>
      <div className="avatar-grid">
        {AVATARS.map((a) => (
          <label key={a.id} className={value === a.id ? 'avatar-opt selected' : 'avatar-opt'}>
            <input type="radio" name="avatar" value={a.id} checked={value === a.id} onChange={() => onChange(a.id)} />
            <AvatarSwatch a={a} />
            <span className="small">{a.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
