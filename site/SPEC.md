# agentblame landing page — build spec

Audience: developers who use Claude Code / Codex daily, and tech leads asking "how much of our code did agents write?".
Goal of the page (one sentence): show a developer what agentblame does in 5 seconds and get them to copy `npx agentblame <file>`.
Primary action: copy the install command. Secondary: GitHub source link. Nothing else competes.

Stack: Next.js 16 (App Router, Turbopack — default in 16), React 19, TypeScript, plain CSS (CSS variables + CSS Modules). **No Tailwind, no UI kit, no icon library, no emoji.** The 3D hero visual is rendered entirely by a Rust crate compiled to WebAssembly (`crates/codecity`), drawn into a `<canvas>`.

Read the version-matched Next docs in `site/node_modules/next/dist/docs/` before writing Next code.

---

## 1. Design tokens (`site/src/app/tokens.css`) — use tokens, never raw hex in components

```css
:root{
  --bg:#f5f6f4; --surface:#ffffff; --ink:#16181b; --ink-2:#3d434a; --muted:#5b6168; --rule:#dcdfdc;
  --ai:#1e56d9; --modified:#b45309; --human:#2f7d5f; --unknown:#b9bdb8; --focus:#1e56d9;
  --radius:6px;
  --s1:4px;--s2:8px;--s3:16px;--s4:24px;--s5:32px;--s6:48px;--s7:64px;--s8:96px;--s9:128px;
  --fs-12:.75rem;--fs-14:.875rem;--fs-16:1rem;--fs-20:1.25rem;--fs-25:1.5625rem;--fs-31:1.953rem;--fs-39:2.441rem;
  --fs-h1:clamp(2.4rem,1.3rem + 3.8vw,4.1rem);
  --dur-fast:150ms; --dur:240ms; --ease:cubic-bezier(.2,.7,.2,1);
}
@media (prefers-color-scheme:dark){:root{
  --bg:#111315; --surface:#181b1e; --ink:#e9ebe8; --ink-2:#c3c8c4; --muted:#9aa1a8; --rule:#2a2e32;
  --ai:#7aa2ff; --modified:#f0a24a; --human:#5cc79f; --unknown:#4a4f54; --focus:#7aa2ff;
}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
```

Color roles: `--ai` (cobalt) = agent-written lines AND link color. `--modified` = agent-written, human-edited. `--human` = human. `--unknown` = before transcripts began. The one filled button uses `--ink` background with `--bg` text. **Never color alone**: every colored mark also has a text label or legend.

Banned (from the team's avoid list): purple/violet/indigo anywhere, gradients of any kind, gradient text, glows, blurred blobs, glassmorphism/backdrop-blur, shadows on cards (use 1px `--rule` borders), rounded-2xl/pill buttons (use `--radius` 6px everywhere), three equal feature cards, centered long paragraphs, eyebrow labels above every heading, tiny uppercase tracked labels, emoji, fake window dots, fake stats/logos/testimonials, hover-scale, fade-up-on-scroll, count-up numbers, words: unlock/seamless/supercharge/effortless/powerful/revolutionize/elevate.

Typography (next/font/google, `display: swap`): display = **Bricolage Grotesque** (600/700) for h1/h2; body = **IBM Plex Sans** (400/500/600); mono = **IBM Plex Mono** (400/500) only for real code/terminal output. Body 17px desktop / 16px mobile, line-height 1.6, paragraphs max-width 65ch, left-aligned. Headings line-height 1.05–1.2, letter-spacing -0.02em on h1.

Layout: container `max-width:1240px; margin-inline:auto; padding-inline:clamp(16px,4vw,48px)`. 12-column CSS grid on desktop, single column under 48em with a real reflow (not just stacking — reorder where noted). Section vertical padding must vary between sections (e.g. 96 / 72 / 120 / 64) — not identical. Buttons min-height 44px; visible `:focus-visible{outline:3px solid var(--focus);outline-offset:2px}`. Semantic HTML: header/nav/main/section/footer, one h1, real `<button>`s. Respect reduced motion. Support dark mode via tokens.

## 2. Page structure & exact copy (use this copy verbatim)

**Nav** (60px tall, not sticky, no blur): left wordmark `agentblame` (Bricolage 700, links to `/`). Links: `How it works` (#how), `Accuracy` (#accuracy), `Docs` (https://github.com/Yatishgrandhe/agentblame#readme), `GitHub` (https://github.com/Yatishgrandhe/agentblame). Right: outline button `Install` → #install. On mobile hide the text links except GitHub; no hamburger.

**Hero** — split layout, 7/5 columns (text left, visual right), under 90vh so the next section peeks.
- h1: `Find the prompt behind any line of code.`
- p (lead, --fs-20, --ink-2): `agentblame reads the session logs Claude Code and Codex already keep on your machine, lines them up with git history, and shows which lines an agent wrote, which ones you rewrote, and the exact prompt behind each.`
- Primary action: a command box (mono, `--surface` bg, 1px rule border) showing `$ npx agentblame src/server.ts` with a filled button `Copy command` (copies `npx agentblame src/server.ts`; button text changes to `Copied` for 2s; `aria-live="polite"`).
- Secondary text link: `Read the source on GitHub` →.
- Proof line (--fs-14, --muted): `Runs locally. No account, no upload, no telemetry.`
- Right column: `<CodeCity />` (Rust/WASM canvas, see §3) in a 1px-bordered frame with `aspect-ratio: 5/4`. Caption below (--fs-14 --muted): `Every tower is a file in the agentblame repository, sized by line count and colored by who wrote it. Drag to turn it.` Below the caption a legend row: four swatches with text labels `Agent`, `Agent, then edited`, `Human`, `Before transcripts`.
- Mobile: text first, visual second.

**"What it looks like"** (id="proof") — asymmetric 8/4.
- h2: `One command, line by line.`
- Left (8): a terminal panel (mono 13px, `--surface`, rule border, no window dots) rendering `src/data/blame.txt` verbatim inside `<pre>`; color the who-column: lines whose second column starts with `AI~` → `--modified`, `AI ` → `--ai`, `human` → `--human`, `?` → `--muted`. Above the panel, a mono label `$ npx agentblame src/attribute.js:120-140`.
- Right (4): h3 `Ask why.` + p `Point at one line and agentblame shows the prompt, the model, the session, and how to resume it.` + a smaller terminal panel rendering `src/data/why.txt` with the label `$ npx agentblame why src/attribute.js:131`.

**How it works** (id="how") — numbered list, NOT cards. Two columns per step on desktop: number + title + paragraph on the left (5 cols), a small mono snippet on the right (7 cols). Steps:
1. `Read what the agent actually wrote.` — `Claude Code records the patch each edit produced. agentblame uses the lines that landed on disk and drops edits that were rejected or failed. Codex patches are supported experimentally.` Snippet: `"structuredPatch": [{ "newStart": 42, "lines": ["+  if (!user) return null;"] }]`
2. `Match lines, ignoring formatting.` — `Indentation, quote style, trailing commas and whitespace are normalized, so running prettier or black afterwards does not erase who wrote what.` Snippet: two lines `const a = 'x',` and `    const a = "x"` with `→ same line`.
3. `Check the order of events with git.` — `If git shows a line existed before the agent's session, the agent doesn't get credit, even when it rewrote the whole file. Blame runs with -w -M -C so moved and reformatted code keeps its origin.` Snippet: `git blame --line-porcelain -w -M -C -- src/auth.ts`
4. `Say how sure it is.` — `Each line is agent, agent then edited, human, or unknown, with a confidence level. Lines older than your transcripts count as unknown, never as human.` Snippet: `{ "kind": "modified", "match": "fuzzy", "similarity": 0.81 }`

**Features** — asymmetric showcase: grid `2fr 1fr`, first tile spans 2 rows, plus one full-width strip. Tiles have 1px rule border, `--radius`, no shadow, varied content type.
- Big tile: h3 `How much did agents write?` p `agentblame stats totals the repo, then lists the prompts that produced the most code still in it.` + terminal panel rendering `src/data/stats.txt`.
- Tile 2: h3 `A map you can open in a browser.` p `agentblame map writes one self-contained HTML file. Hover any line to read its prompt. Pass --no-prompts before you share it.` + a mini visual: up to 8 horizontal stacked bars from `city.json` (top files by lines) with file names, colored by the four roles.
- Tile 3: h3 `Provenance that travels with the repo.` p `agentblame notes stores attribution in git notes. Teammates fetch refs/notes/agentblame and see the same answers without your transcripts.` + mono `git push origin refs/notes/agentblame`.
- Wide strip: `Works with Claude Code today, including subagents and edits made through shell commands. Codex CLI support is experimental.`

**Accuracy** (id="accuracy") — table layout (not cards).
- h2: `Measured, not promised.`
- p: `We generate repositories with known authorship, replay agent sessions into them, then apply the things that usually break attribution: formatters, squashes, renames, partial human edits. Here is how agentblame scores.` 
- Table from `src/data/bench.json`: columns Scenario | What happens | Lines | Precision | Recall. Right-align numbers, show as percentages with one decimal, sticky header, row hover, stacked rows on mobile. Below: overall row in bold.
- If `bench.json` has `"sample": true`, show a visible inline notice above the table: `Sample data — run npm run bench to generate real numbers.`
- `Limits` sub-list (h3 `What it can't see`): `Code pasted from a chat window, with no agent session behind it.` / `Sessions from other machines, unless a teammate shared git notes.` / `A line a human retyped exactly after an agent wrote it still counts as the agent's.` / `The benchmark is synthetic. Run it yourself with npm run bench.`

**Privacy** — calm, short two-column list (h2 `Stays on your machine.`): `Reads ~/.claude/projects and ~/.codex/sessions. Nothing else.` / `Prompts are scrubbed for keys, tokens and email addresses before they appear in a map, a note or JSON output.` / `--no-prompts leaves prompt text out entirely.` / `No network calls. No telemetry.`

**Install** (id="install") — h2 `Try it on your repo.` A list of commands, each a row with the command (mono) and a one-line description, and a copy button per row (`aria-label="Copy <command>"`):
- `npx agentblame src/app.ts` — Blame a file.
- `npx agentblame why src/app.ts:42` — The prompt behind one line.
- `npx agentblame stats` — Totals and top prompts for the repo.
- `npx agentblame map -o provenance.html` — An HTML map you can open in any browser.
- `npx agentblame notes` — Save attribution to git notes.
Below: `Needs Node 20+ and git. MIT licensed.`

**Footer** — one row: `agentblame · MIT license · GitHub` and on the right `This site and the tool were written by an AI agent. agentblame stats agrees.`

States: CodeCity has loading (reserved box, `Loading 3D view…` text), error (static accessible table of the top 10 files with the same data), and reduced-motion (single still frame, drag still works) states. 404 page `src/app/not-found.tsx`: `Nothing here.` + link home.

Metadata: title `agentblame: git blame for AI-written code`, description = hero lead, Open Graph title/description.

## 3. Rust ⇄ React contract for the 3D view (both sides MUST follow exactly)

Crate: `crates/codecity` (cdylib + rlib), dependency `wasm-bindgen = "=0.2.130"` only. Build output (via `crates/codecity/build.sh`):
- glue JS: `site/src/wasm/codecity.js` + `site/src/wasm/codecity.d.ts` (wasm-bindgen `--target web --out-name codecity`)
- binary: `site/public/wasm/codecity_bg.wasm`

Exported API:
```ts
export default function init(module_or_path?: string | URL | { module_or_path: string | URL }): Promise<{ memory: WebAssembly.Memory }>;
export class City {
  constructor(width: number, height: number, data: Float32Array, palette: Uint8Array);
  // data: 5 floats per file: [lines, agent, modified, human, unknown] (line counts)
  // palette: 7 RGBA colors = 28 bytes, in order: bg, ground, agent, modified, human, unknown, edge
  resize(width: number, height: number): void;
  set_palette(palette: Uint8Array): void;
  render(yaw: number, pitch: number): void;   // radians; pitch clamped to [0.15, 1.2]
  pixels_ptr(): number;                       // pointer into wasm memory, RGBA8, width*height*4 bytes
  pixels_len(): number;
  pick(x: number, y: number): number;         // file index under pixel from last render, or -1
  file_count(): number;
  free(): void;
}
```
React usage: `const wasm = await init({ module_or_path: '/wasm/codecity_bg.wasm' }); const city = new City(w,h,data,palette); city.render(yaw,pitch); const img = new ImageData(new Uint8ClampedArray(wasm.memory.buffer, city.pixels_ptr(), city.pixels_len()), w, h); ctx.putImageData(img,0,0);` Re-create the Uint8ClampedArray view after every render (memory may grow).

Data for the hero comes from `site/src/data/city.json`: `{ "repo": string, "sample"?: boolean, "files": [{ "path": string, "lines": number, "agent": number, "modified": number, "human": number, "unknown": number }] }`.
