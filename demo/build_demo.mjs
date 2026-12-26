#!/usr/bin/env node
// Build ONE self-contained demo/index.html (inline JS + CSS + events, no network) from an
// AgentRoom event log. Usage: node demo/build_demo.mjs demo/sample-events.json demo/index.html
//
// The replay code is web/lib/office/{reducer,painter,timeline,demo-player}.ts, bundled with
// esbuild from web/node_modules. Without esbuild (no `npm install` in web/), the last bundle
// saved next to this script (replay.bundle.js) is used, so plain `node` is enough.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '../web');
const [eventsPath = join(here, 'sample-events.json'), outPath = join(here, 'index.html')] = process.argv.slice(2);
const cachedBundle = join(here, 'replay.bundle.js');

function fail(msg) {
  console.error(`build_demo: ${msg}`);
  process.exit(1);
}

// 1. events: accept a JSON array, {"events": [...]}, or JSON Lines
let text;
try {
  text = readFileSync(eventsPath, 'utf8');
} catch (e) {
  fail(`cannot read ${eventsPath}: ${e.message}`);
}
let events;
try {
  const parsed = JSON.parse(text);
  events = Array.isArray(parsed) ? parsed : parsed.events;
} catch {
  events = text.split('\n').filter((l) => l.trim()).map((l, i) => {
    try {
      return JSON.parse(l);
    } catch {
      fail(`${eventsPath}: line ${i + 1} is not JSON`);
    }
  });
}
if (!Array.isArray(events)) fail('events file must be a JSON array, {"events": [...]}, or JSONL');
const bad = events.findIndex((e) => !e || typeof e.id !== 'number' || typeof e.type !== 'string' || typeof e.ts !== 'string');
if (bad >= 0) fail(`event #${bad} is missing id/type/ts (CONTRACTS.md §1)`);

// 2. bundle
let bundle;
try {
  const esbuild = createRequire(join(webDir, 'package.json'))('esbuild');
  const res = await esbuild.build({
    entryPoints: [join(webDir, 'lib/office/demo-player.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2019',
    minify: true,
    write: false,
    legalComments: 'none',
  });
  bundle = res.outputFiles[0].text;
  writeFileSync(cachedBundle, bundle);
} catch (e) {
  if (!existsSync(cachedBundle)) fail(`esbuild not available (${e.message}); run "npm install" in web/ first`);
  console.warn('build_demo: esbuild not available, using cached replay.bundle.js');
  bundle = readFileSync(cachedBundle, 'utf8');
}

// 3. assemble. Escape "<" so event text can never close the <script> tag.
const json = JSON.stringify(events).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const safeBundle = bundle.replace(/<\/script/gi, '<\\/script');
const template = readFileSync(join(here, 'template.html'), 'utf8');
const html = template
  .replace('<!--EVENTS-->', () => `<script type="application/json" id="events">${json}</script>`)
  .replace('<!--BUNDLE-->', () => `<script>${safeBundle}</script>`);
writeFileSync(outPath, html);
console.log(`build_demo: wrote ${outPath} (${events.length} events, ${(html.length / 1024).toFixed(1)} KB, no external requests)`);
