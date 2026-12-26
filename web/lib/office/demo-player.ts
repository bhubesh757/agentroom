// Offline replay player for demo/index.html. Plain DOM, no framework, no network.
// Uses the same reducer + painter as the live /office page.
import type { AREvent } from '../types';
import { emptyWorld, formatUsd, meetingsNewestFirst, nameOf, reduce, type World } from './reducer';
import { avatarStyle, measure, NARROW_BELOW_PX, paint, sceneWidth, STATE_COLORS, STATE_LABELS } from './painter';
import { buildTimeline, normalizeEvents } from './timeline';

const END_HOLD_MS = 3500;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function $(id: string): HTMLElement {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e;
}

function clock(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(11, 19);
}

export function startDemo() {
  const raw = JSON.parse($('events').textContent || '[]');
  const events: AREvent[] = normalizeEvents(raw);
  const tl = buildTimeline(events);
  const end = tl.length ? tl[tl.length - 1] : 0;

  const canvas = $('office') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const wrap = $('canvas-wrap');
  const playBtn = $('play') as HTMLButtonElement;
  const scrub = $('scrub') as HTMLInputElement;
  const timeLabel = $('time');
  const detailsBox = $('details') as HTMLInputElement;
  scrub.max = String(events.length);

  let world: World = emptyWorld();
  let applied = 0;
  let vt = 0; // virtual timeline ms
  let playing = true;
  let speed = 1;
  let last = performance.now();
  let dirty = true;

  function applyUpTo(t: number) {
    while (applied < events.length && tl[applied] <= t) {
      world = reduce(world, events[applied], tl[applied]);
      applied++;
      dirty = true;
    }
  }

  function seek(count: number) {
    world = emptyWorld();
    applied = 0;
    // land a little after the chosen event (but before the next one) so its bubble is visible
    vt = count > 0 ? Math.min(tl[count - 1] + 1200, count < events.length ? Math.max(tl[count - 1], tl[count] - 1) : Infinity) : 0;
    applyUpTo(vt);
    dirty = true;
  }

  function setPlaying(p: boolean) {
    playing = p;
    if (p && vt >= end + END_HOLD_MS) seek(0);
    playBtn.textContent = p ? 'Pause' : vt >= end + END_HOLD_MS ? 'Replay' : 'Play';
    playBtn.setAttribute('aria-pressed', String(p));
    last = performance.now();
  }

  playBtn.addEventListener('click', () => setPlaying(!playing));
  document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) =>
    b.addEventListener('click', () => {
      speed = Number(b.dataset.speed);
      document.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    }),
  );
  scrub.addEventListener('input', () => {
    seek(Number(scrub.value));
  });
  detailsBox.addEventListener('change', () => {
    dirty = true;
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.key === ' ' && !['INPUT', 'BUTTON', 'SELECT', 'TEXTAREA'].includes(t.tagName)) {
      e.preventDefault();
      setPlaying(!playing);
    }
  });

  function renderPanels() {
    // time + scrubber
    scrub.value = String(applied);
    const ev = applied ? events[applied - 1] : null;
    timeLabel.textContent = events.length
      ? `Event ${applied} of ${events.length}${ev ? ` · ${clock(ev.ts)} UTC` : ''}`
      : 'No events in this file';

    // approvals
    const apBox = $('approvals');
    apBox.replaceChildren();
    const aps = Object.values(world.approvals).sort((a, b) => b.eventId - a.eventId);
    const pending = aps.filter((a) => a.status === 'pending').length;
    $('approvals-count').textContent = pending ? String(pending) : '';
    $('approvals-count').hidden = !pending;
    if (!aps.length) apBox.append(el('p', { class: 'muted' }, 'No approvals requested yet.'));
    for (const a of aps) {
      const li = el('div', { class: `approval ${a.status === 'pending' ? 'pending' : 'done'}` });
      const p = el('p');
      p.append(el('strong', {}, nameOf(world, a.agentId)), document.createTextNode(' wants to run '), el('code', {}, a.tool));
      if (a.argsPreview) p.append(el('span', { class: 'args' }, a.argsPreview));
      li.append(p);
      if (a.status === 'pending') {
        const row = el('div', { class: 'btn-row' });
        for (const [label, cls] of [
          ['Approve', 'btn btn-primary'],
          ['Deny', 'btn btn-danger'],
          ['Approve and remember', 'btn'],
        ]) {
          const b = el('button', { type: 'button', class: cls, disabled: '', title: 'Read-only replay' }, label);
          row.append(b);
        }
        li.append(row, el('p', { class: 'note' }, 'In the real app you approve here. This replay is read-only.'));
      } else {
        const word = a.status === 'deny' ? 'Denied' : a.status === 'approve_remember' ? 'Approved and remembered' : 'Approved';
        li.append(el('span', { class: `chip ${a.status === 'deny' ? 'chip-red' : 'chip-green'}` }, `${word}${a.by ? ` by ${a.by}` : ''}`));
      }
      apBox.append(li);
    }

    // meetings
    const mBox = $('meetings');
    mBox.replaceChildren();
    const ms = meetingsNewestFirst(world);
    if (!ms.length) mBox.append(el('p', { class: 'muted' }, 'No meetings yet.'));
    for (const m of ms) {
      const li = el('div', { class: 'meeting' });
      const h = el('p', { class: 'meeting-topic' }, m.topic + ' ');
      h.append(el('span', { class: `chip ${m.endedAt === null ? 'chip-purple' : ''}` }, m.endedAt === null ? 'in progress' : 'ended'));
      li.append(h, el('p', { class: 'muted small' }, `With ${m.attendees.map((x) => nameOf(world, x)).join(', ') || 'nobody'}`));
      if (m.summary) li.append(el('p', { class: 'summary' }, m.summary));
      else for (const msg of m.messages.slice(-3)) li.append(el('p', { class: 'small' }, `${nameOf(world, msg.agentId)}: “${msg.text}”`));
      mBox.append(li);
    }

    // cost per agent
    const tbody = $('costs');
    tbody.replaceChildren();
    for (const id of world.order) {
      const a = world.agents[id];
      const tr = el('tr', a.state === 'fired' ? { class: 'row-fired' } : {});
      const nameTd = el('td');
      const sw = el('span', { class: 'swatch', 'aria-hidden': 'true' });
      sw.style.background = avatarStyle(a.avatar, a.id).body;
      nameTd.append(sw, el('strong', {}, a.name), el('span', { class: 'muted small' }, a.role ? ` · ${a.role}` : ''));
      const stTd = el('td');
      const dot = el('span', { class: 'dot', 'aria-hidden': 'true' });
      dot.style.background = STATE_COLORS[a.state];
      stTd.append(dot, document.createTextNode(STATE_LABELS[a.state]));
      tr.append(
        nameTd,
        stTd,
        el('td', { class: 'small' }, a.llm.provider ? `${a.llm.provider}/${a.llm.model}` : '—'),
        el('td', { class: 'num' }, String(a.llmCalls)),
        el('td', { class: 'num' }, formatUsd(a.costUsd)),
      );
      tbody.append(tr);
    }
    $('total').textContent = formatUsd(world.totalCostUsd);

    // feed (newest first)
    const feed = $('feed');
    feed.replaceChildren();
    const showDetails = detailsBox.checked;
    const items = world.feed.filter((f) => showDetails || !f.detail).slice(-150).reverse();
    if (!items.length) feed.append(el('li', { class: 'muted' }, 'Press Play to start the replay.'));
    for (const f of items) {
      const li = el('li', { class: `feed-item tone-${f.tone}` });
      li.append(el('time', { datetime: f.ts }, clock(f.ts)), el('span', {}, f.text));
      feed.append(li);
    }
  }

  function frame(nowMs: number) {
    const dt = nowMs - last;
    last = nowMs;
    if (playing) {
      vt += Math.min(dt, 250) * speed;
      applyUpTo(vt);
      if (vt >= end + END_HOLD_MS) {
        vt = end + END_HOLD_MS;
        setPlaying(false);
      }
    }
    const cssW = Math.max(280, wrap.clientWidth);
    const narrow = cssW < NARROW_BELOW_PX;
    const size = measure(world, vt, { narrow });
    const scale = cssW / sceneWidth(narrow);
    const dpr = window.devicePixelRatio || 1;
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(size.height * scale * dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
      canvas.style.height = `${Math.round(size.height * scale)}px`;
    }
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
    paint(ctx, world, vt, { narrow });
    if (dirty) {
      renderPanels();
      const active = world.order.map((id) => world.agents[id]).filter((a) => a.state !== 'fired');
      canvas.setAttribute(
        'aria-label',
        `Office replay with ${active.length} agents: ${active.map((a) => `${a.name} ${STATE_LABELS[a.state]}`).join(', ')}. The feed lists every event in words.`,
      );
      dirty = false;
    }
    requestAnimationFrame(frame);
  }

  $('event-count').textContent = `${events.length} events`;
  setPlaying(new URLSearchParams(location.search).get('paused') === null);
  const at = new URLSearchParams(location.search).get('at');
  if (at !== null) seek(Math.min(events.length, Math.max(0, Number(at) || 0)));
  renderPanels();
  requestAnimationFrame(frame);
}

startDemo();
