# Landing v2 — bigger, real, more striking (amends SPEC.md; everything in SPEC.md still applies, including the banned list: no gradients, glows, blur, purple, shadows on cards, pills, emoji, scroll-jacking)

The page gets its impact from **scale, real data and interaction**, not decoration.

## A. Rust crate additions (`crates/codecity`) — additive, existing API unchanged

```ts
class City {
  // existing: constructor, resize, set_palette, render(yaw,pitch), pixels_ptr, pixels_len, pick, file_count, free
  set_zoom(z: number): void;              // 1.0 = auto-fit (default). >1 = closer.
  set_view_offset(dx: number, dy: number): void; // shift projected scene in NDC units (-1..1), applied after projection. Default 0,0.
  set_grow(t: number): void;              // 0..1, scales all tower heights (intro animation). Default 1.
  set_highlight(mode: number): void;      // 0 none, 1 agent, 2 modified, 3 human, 4 unknown: segments of other roles are blended 72% toward bg.
  set_focus(index: number): void;         // -1 none. When >=0, every OTHER tower is blended 55% toward bg; the focused tower gets a 2px edge-colored outline.
  tower_rect(index: number): Float32Array; // [x0,y0,x1,y1] screen-pixel bounds of that tower in the last render; [0,0,0,0] if not visible.
}
```
Auto-fit must be tight: project the 8 corners of the scene's axis-aligned bounding box (towers at full height + ground) and pick the camera distance (binary search, 24 iterations) so all corners fall within ±0.94 NDC on both axes for the current aspect and pitch/yaw. Re-fit only when size, data or pitch changes by > 0.02 rad (cache), not every frame. Zoom divides that distance.

## B. Data (generated from the real repo by `site/scripts/gen-data.mjs`)

- `src/data/city.json` — as before, plus `"totals": { "agent","modified","human","unknown","attributable","agentShare" }` and no `sample` key when real.
- `src/data/files.json` — `{ "files": { "<path>": { "topPrompt": string|null, "model": string|null, "preview": [ { "n": number, "kind": "a"|"m"|"h"|"u", "text": string } ] } } }` — preview = first 7 non-trivial lines with their attribution.
- `blame.txt`, `why.txt`, `stats.txt` — real CLI output with ANSI stripped.

## C. Page changes

1. **Hero becomes full-bleed.** The `CodeCity` canvas spans the full viewport width (break out of the container), height `min(88vh, 920px)`, background = `--bg` so it is seamless. Use `set_view_offset(0.28, 0.02)` on desktop (≥ 64em) so the city sits right of center; text block sits in the left 5 columns on top of the empty canvas area (position the text over the canvas with CSS grid overlap; the area behind the text is plain `--bg`, so contrast is guaranteed). On < 64em: text first, then the canvas at full width, aspect-ratio 4/3, offset 0,0. Zoom 1.0. No border frame around the canvas in the hero.
   - h1 size `clamp(3rem, 1.4rem + 5.2vw, 6.4rem)`, line-height 0.98, letter-spacing -0.035em, max 9 words per line is fine.
   - Lead paragraph, command box, link, proof line as before. Legend moves to the bottom-right corner of the hero, over the canvas, as plain text items with swatches.
   - One real number under the proof line, from city.json totals: `<agentShare>% of the code in this repository was written by agents.` (one decimal, the number in --ai). No count-up animation.
2. **Intro:** towers grow with `set_grow` from 0 → 1 over 700 ms, ease-out cubic, on first visibility. Skipped under prefers-reduced-motion (start at 1).
3. **Hover inspector (the centrepiece):** hovering a tower (`pick`) sets `set_focus(i)` and opens an inspector panel anchored next to that tower using `tower_rect(i)` (place right of the rect, flip left if no room, clamp to viewport). Panel: solid `--surface`, 1px `--rule` border, `--radius`, max-width 420px, no shadow. Contents: file path (mono, --fs-14), a stacked bar of the four roles with text percentages under it, `Top prompt` label + the prompt in quotes (from files.json; `No agent prompt` if null) + model, then the 7 preview lines in mono with a 3px colored gutter per kind and a one-letter tag (A / A~ / H / ?) so color is not the only signal. Click a tower pins the panel (shows a `Close` button, Esc closes). Pointer leaving the canvas without a pin hides it and clears focus. Keyboard: canvas focusable; ←/→ move focus through towers in descending size order, Enter pins, Esc unpins; announce the focused file in an aria-live region. Touch: tap = pin.
   Panel enter/exit: opacity + 6px translate, 160 ms. Reduced motion: no translate.
4. **New section "Watch it add up"** (after "One command, line by line", id="story") using Sticky Scroll Storytelling: left column 4 steps (each min-height 70vh on desktop), right column a sticky second `CodeCity` (`position: sticky; top: 12vh; height: 76vh`, bordered frame). As each step's text crosses the middle of the viewport (IntersectionObserver, rootMargin "-45% 0px -45% 0px"), animate the camera (yaw/pitch/zoom tween 600 ms ease-in-out, rAF) and call `set_highlight`. Steps (numbers computed from city.json totals, formatted with toLocaleString):
   1. `Every file, every line.` — `<attributable> lines across <files> files. Height is size, color is authorship.` → highlight 0, yaw 0.6, pitch 0.55, zoom 1.0
   2. `What agents wrote.` — `<agent> lines are still exactly as an agent wrote them.` → highlight 1, yaw 1.4, pitch 0.75, zoom 1.15
   3. `What people changed afterwards.` — `<modified> lines started as agent code and were edited by hand.` → highlight 2, yaw 2.3, pitch 0.5, zoom 1.25
   4. `What came before.` — `<unknown> lines predate any transcript on this machine, so they are marked unknown rather than guessed.` → highlight 4, yaw 3.1, pitch 0.9, zoom 1.0
   On < 64em or reduced motion: no sticky; render one canvas above the steps and make the 4 step titles buttons (aria-pressed) that switch the view instantly.
   Scrolling stays native. No scroll-jacking. Auto-rotate is off in this section.
5. Share the wasm module: `init()` once (module-level promise), many `City` instances.
6. Terminal panels: `overflow-x: auto`, never clip.
7. Remove the "sample data" notes automatically when `sample` is absent.
