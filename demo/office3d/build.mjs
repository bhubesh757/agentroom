#!/usr/bin/env node
// Build demo/office3d.html: ONE self-contained file (inline JS + CSS + events) that replays an
// AgentRoom event log through the real 3D office (web/components + web/lib), with no backend.
// Usage: node demo/office3d/build.mjs [events.json] [out.html]
//   defaults: demo/events.json -> demo/office3d.html
//   AGENTROOM_WEB_DIR=<dir> to bundle from another web/ checkout (needs `npm install` there),
//   AGENTROOM_NODE_MODULES=<dir> to take react/three/esbuild from another node_modules.
// Without esbuild/node_modules, the last bundle saved next to this script (office3d.bundle.js)
// is reused, so swapping the events file needs only plain node.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(process.env.AGENTROOM_WEB_DIR ?? join(here, '../../web'));
// node_modules normally come from web/ (npm install there); AGENTROOM_NODE_MODULES overrides.
const nodeModules = resolve(process.env.AGENTROOM_NODE_MODULES ?? join(webDir, 'node_modules'));
const [eventsPath = join(here, '../events.json'), outPath = join(here, '../office3d.html')] = process.argv.slice(2);
const cachedJs = join(here, 'office3d.bundle.js');
const fail = (m) => { console.error(`office3d: ${m}`); process.exit(1); };

// 1. events: JSON array, {"events": [...]}, or JSON Lines
let text;
try { text = readFileSync(eventsPath, 'utf8'); } catch (e) { fail(`cannot read ${eventsPath}: ${e.message}`); }
let events;
try {
  const parsed = JSON.parse(text);
  events = Array.isArray(parsed) ? parsed : parsed.events;
} catch {
  events = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}
if (!Array.isArray(events) || !events.length) fail('no events found');

// 2. bundle (or reuse the cached bundle)
let js = null;
let esbuild = null;
try { esbuild = createRequire(join(nodeModules, '..', 'package.json'))('esbuild'); } catch { /* fall back to cache */ }
if (esbuild && existsSync(join(nodeModules, 'three'))) {
  const result = await esbuild.build({
    entryPoints: [join(here, 'entry.jsx')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    jsx: 'automatic',
    loader: { '.js': 'jsx', '.jsx': 'jsx' },
    nodePaths: [nodeModules],
    alias: { '@': webDir, 'next/dynamic': join(here, 'dynamic-shim.jsx') },
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_CORE_URL': '""' },
    logLevel: 'error',
  });
  js = result.outputFiles[0].text;
  writeFileSync(cachedJs, js);
  console.log(`office3d: bundled ${(js.length / 1024).toFixed(0)} KB of JS from ${webDir}`);
} else if (existsSync(cachedJs)) {
  js = readFileSync(cachedJs, 'utf8');
  console.log('office3d: esbuild/node_modules not found, reusing office3d.bundle.js');
} else fail(`no esbuild in ${webDir}/node_modules and no cached bundle: run npm install in web/`);

// 3. CSS (his globals.css; its Google Fonts @import is the only network request)
const css = readFileSync(join(webDir, 'app', 'globals.css'), 'utf8');

const safeJson = JSON.stringify(events).replace(/</g, '\\u003c');
const safeJs = js.replace(/<\/script/gi, '<\\/script');
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AgentRoom — 3D office replay (offline demo)</title>
<meta name="claude:search" content="AgentRoom 3D office replay: a dark, isometric Three.js office on four floors (AI Lab, Engineering, Business, Command) where white robot agents work at desks, walk to the meeting table and break lounge, wait for approval and leave when fired, driven by a recorded event log. Play, pause, change speed and scrub, with live activity, metrics and an agent inspector. Like a virtual office or a multi-agent command center.">
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script>window.__AGENTROOM_EVENTS__=${safeJson};</script>
<script>${safeJs}</script>
</body>
</html>
`;
writeFileSync(outPath, html);
console.log(`office3d: wrote ${outPath} (${(html.length / 1024).toFixed(0)} KB, ${events.length} events)`);
