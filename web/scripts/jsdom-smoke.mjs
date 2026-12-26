// Usage: node scripts/jsdom-smoke.mjs <core url> <path to office3d.html> <session token>   (needs npm install)
// jsdom smoke (NOT a real browser): load the exported pages from the real core and the one-file
// 3D demo, with WebGL replaced by a do-nothing context; check for script errors and walk the nav.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(new URL('../package.json', import.meta.url));
const { JSDOM, VirtualConsole } = require('jsdom');
const installFakeWebGL = createRequire(import.meta.url)('./fake-webgl.cjs');
const [base, demoPath, token] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function setup(url, opts = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { if (!/Not implemented: (navigation|HTMLCanvasElement|window.scrollTo)/.test(e.message)) errors.push(`jsdomError: ${e.message}`); });
  vc.on('error', (...a) => errors.push(`console.error: ${a.map(String).join(' ').slice(0, 300)}`));
  return { errors, vc, opts: {
    ...(opts.file ? { url } : {}), runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    resources: opts.file ? undefined : 'usable',
    beforeParse(window) {
      installFakeWebGL(window);
      for (const k of ['ReadableStream', 'WritableStream', 'TransformStream', 'TextEncoder', 'TextDecoder', 'Response', 'Request', 'Headers', 'structuredClone']) window[k] ??= globalThis[k];
      window.fetch = (u, o) => fetch(new URL(String(u), window.location.href), o);
      window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
      if (opts.token) window.localStorage.setItem('agentroom.token', opts.token);
      window.addEventListener('error', (e) => errors.push(`window.error: ${e.message}`));
      window.addEventListener('unhandledrejection', (e) => errors.push(`unhandledrejection: ${e.reason}`));
    },
  } };
}
async function waitFor(win, fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = fn(win.document); if (v) return v; } catch {} await sleep(100); }
  return null;
}
async function clickNav(win, name) {
  const btn = [...win.document.querySelectorAll('nav .nav-item')].find((b) => b.textContent.trim().startsWith(name));
  btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
  return waitFor(win, (d) => d.querySelector('.breadcrumb strong')?.textContent === name && d.querySelector('h1')?.textContent, 4000);
}
function officeState(win) {
  const d = win.document;
  return {
    canvas: !!d.querySelector('canvas.office-webgl'),
    noWebGlMessage: !!d.querySelector('.scene-host .scene-loading'),
    robotLabels: [...d.querySelectorAll('.agent-tag span')].map((s) => s.textContent),
    hireButtons: d.querySelectorAll('.desk-hire button').length,
    roomSigns: [...d.querySelectorAll('.room-sign')].map((s) => s.textContent),
  };
}
const NAV = ['Command center', 'Virtual office', 'AI employees', 'Tasks', 'Meetings', 'Workflows', 'MCP tools', 'Connectors', 'Agent memory', 'Costs & usage', 'Logs & replay', 'Settings'];

// 1. login + signup pages
for (const page of ['login/', 'signup/']) {
  const { errors, opts } = setup(`${base}/app/${page}`);
  const dom = await JSDOM.fromURL(`${base}/app/${page}`, opts);
  const ok = await waitFor(dom.window, (d) => d.querySelector('form.auth-card h1'));
  results.push({ page: `/app/${page}`, rendered: !!ok, heading: ok?.textContent, errors });
  dom.window.close();
}
// 2. the app, signed in, every view
{
  const { errors, opts } = setup(`${base}/app/`, { token });
  const dom = await JSDOM.fromURL(`${base}/app/`, opts);
  const win = dom.window;
  const org = await waitFor(win, (d) => d.querySelector('.workspace-copy b')?.textContent !== 'Loading…' && d.querySelector('h1') && d.querySelector('.workspace-copy b')?.textContent);
  await sleep(1500);
  const views = [];
  for (const n of NAV) views.push([n, await clickNav(win, n)]);
  await clickNav(win, 'Virtual office');
  await sleep(800);
  const office = officeState(win);
  results.push({ page: '/app/ (signed in)', org, views, office, errors });
  win.close();
}
// 3. the one-file demo
{
  const html = readFileSync(demoPath, 'utf8');
  const { errors, opts } = setup('file:///demo/office3d.html', { file: true });
  const dom = new JSDOM(html, opts);
  const win = dom.window;
  const ok = await waitFor(win, (d) => d.querySelector('.metrics-grid'));
  await sleep(6000); // let the replay play for a while
  const metrics = [...win.document.querySelectorAll('.metric-card')].map((m) => m.textContent.replace(/\s+/g, ' ').trim().slice(0, 60));
  const feed = win.document.querySelectorAll('.activity-row').length;
  const office = officeState(win);
  const tags = office.robotLabels;
  const controls = !!win.document.querySelector('[aria-label="Replay controls"]');
  const views = [];
  for (const n of ['Command center', 'Logs & replay', 'Virtual office']) views.push([n, await clickNav(win, n)]);
  const net = [...html.matchAll(/https?:\/\/[a-z0-9.-]+/gi)].map((m) => m[0]).filter((u) => !/w3\.org|reactjs\.org|react\.dev|threejs\.org|github\.com|mozilla\.org|khronos|example\.com|fb\.me|lucide/.test(u));
  results.push({ page: 'demo/office3d.html', rendered: !!ok, office, metrics, activityRows: feed, robotLabels: tags, replayControls: controls, views, hostsInFile: [...new Set(net)], errors });
  win.close();
}
console.log(JSON.stringify(results, null, 1));
process.exit(results.some((r) => r.errors.length) ? 1 : 0);
