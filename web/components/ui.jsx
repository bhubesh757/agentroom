'use client';

// Small building blocks in Bhubesh's visual language (classes live in app/globals.css).
import { ArrowUpRight, Check, CircleAlert, ShieldAlert, X } from 'lucide-react';

export function AgentAvatar({ agent, size = 'normal' }) {
  return (
    <div className={`agent-avatar ${size}`} style={{ '--avatar': agent.avatar, '--agent-color': agent.color }}>
      <span>{agent.initials}</span>
      <i className={`avatar-status ${agent.status}`} />
    </div>
  );
}

export function Metric({ icon: Icon, label, value, change, children, accent = 'violet', changeTone = '' }) {
  return (
    <article className={`metric-card ${accent}`} aria-label={label}>
      <div className="metric-top">
        <span className="metric-label">{label}</span>
        <span className="metric-icon"><Icon size={14} strokeWidth={1.8} /></span>
      </div>
      <div className="metric-reading">
        <strong>{value}</strong>
        {change ? <span className={`metric-change ${changeTone}`}>{changeTone ? null : <ArrowUpRight size={11} />}{change}</span> : null}
      </div>
      {children}
    </article>
  );
}

export function PageHeading({ eyebrow, title, accent, text, children }) {
  return (
    <section className="page-heading">
      <div>
        <div className="overline"><span className="overline-mark">✳</span> {eyebrow}</div>
        <h1>{title} {accent ? <span>{accent}</span> : null}</h1>
        {text ? <p>{text}</p> : null}
      </div>
      {children ? <div className="heading-actions">{children}</div> : null}
    </section>
  );
}

export function Panel({ eyebrow, title, actions, children, className = '' }) {
  return (
    <section className={`panel ${className}`}>
      {(eyebrow || title || actions) && (
        <div className="side-card-head panel-head">
          <div>
            {eyebrow ? <span className="section-eyebrow">{eyebrow}</span> : null}
            {title ? <h2>{title}</h2> : null}
          </div>
          {actions ? <div className="panel-actions">{actions}</div> : null}
        </div>
      )}
      {children}
    </section>
  );
}

export function EmptyState({ icon: Icon = CircleAlert, title, text, children }) {
  return (
    <div className="empty-state" role="status">
      <div className="empty-icon"><Icon size={16} /></div>
      <b>{title}</b>
      {text ? <p>{text}</p> : null}
      {children}
    </div>
  );
}

export function Modal({ icon: Icon, eyebrow = 'AGENTROOM / WORKFLOW', title, text, onClose, children, wide = false, label }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className={`task-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={label ?? title}>
        <button className="modal-close" onClick={onClose} aria-label="Close"><X size={17} /></button>
        {Icon ? <div className="modal-mark"><Icon size={16} /></div> : null}
        <span className="section-eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
        {text ? <p>{text}</p> : null}
        {children}
      </section>
    </div>
  );
}

export function InlineError({ text }) {
  if (!text) return null;
  return <div className="inline-error" role="alert"><ShieldAlert size={12} /> {text}</div>;
}

export function StatusPill({ status, children }) {
  return <span className={`profile-state ${status}`}><i />{children ?? status}</span>;
}

export function Toasts({ items, onDismiss }) {
  return (
    <div className="toast-stack" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`toast show ${t.kind ?? ''}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          <span className="toast-check">{t.kind === 'error' || t.kind === 'approval' || t.kind === 'warn' ? <CircleAlert size={13} /> : <Check size={13} />}</span>
          <span className="toast-text">{t.text}</span>
          {t.action ? <button className="toast-action" onClick={t.action.run}>{t.action.label}</button> : null}
          <button className="toast-close" aria-label="Dismiss" onClick={() => onDismiss(t.id)}><X size={11} /></button>
        </div>
      ))}
    </div>
  );
}

export function timeAgo(ms, now) {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function shortTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
