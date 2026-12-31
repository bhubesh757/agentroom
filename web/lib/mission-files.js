// Helpers for what a mission built: a self-contained preview of an HTML file.

/** Inline the sibling stylesheets and scripts an HTML file points at, so it runs in a sandboxed frame. Pure. */
export function inlinePreview(html, files) {
  const find = (ref) => files[ref.replace(/^\.?\//, '')];
  return html
    .replace(/<link\b[^>]*?href=["']([^"']+\.css)["'][^>]*>/gi, (tag, ref) => (find(ref) === undefined ? tag : `<style>\n${find(ref)}\n</style>`))
    .replace(/<script\b([^>]*?)\bsrc=["']([^"']+\.js)["']([^>]*)><\/script>/gi, (tag, a, ref, b) =>
      (find(ref) === undefined ? tag : `<script${a}${b}>\n${find(ref).replace(/<\/script/gi, '<\\/script')}\n</script>`));
}

export const EXAMPLE_GOAL = `Build "Orbit", a one-page 3D productivity timer that runs in the browser with no build step.
Files: index.html, style.css, app.js, README.md.
- A 3D scene (CSS 3D transforms or plain canvas, no external libraries) with a planet and an orbiting moon that shows the time left.
- 25 minute focus and 5 minute break timer with start, pause and reset.
- A small task list saved in localStorage.
- Works on a phone screen.
The reviewer must read every file and fix real bugs.`;
