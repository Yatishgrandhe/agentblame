# agentblame site v3: rebuild from research

SPEC.md tokens, fonts and the banned list still apply: no purple/violet/indigo, no gradients, glows, blur or glass, no card shadows, no pill buttons (use 6px radius), no emoji, no fake numbers/logos/testimonials, no fade-up-on-scroll or count-ups, no scroll-jacking, and none of the banned words (unlock, seamless, supercharge, powerful, revolutionize, elevate, effortless). **This spec replaces SPEC-v2's page structure.**

## What we learned from the best open-source sites (and why the old page failed)

| Pattern | Seen on | What we do now |
|---|---|---|
| The headline names the category in words people already know; one sentence of sub copy | Turborepo "Your codebase, faster" / Bun "fast JavaScript runtime" / TypeScript "JavaScript with syntax for types" | **"git blame for AI-written code."** Instantly understood. |
| The primary action IS the install command (copyable block, with manager tabs) plus Quickstart/Docs | Bun, Next.js, Turborepo, Playwright | Command block with npx / npm / pnpm tabs, `Quickstart` filled button, `GitHub` outline button |
| The hero visual shows the product working, with real data and a reproduce link | Bun benchmark panel, Linear product frame, Pkl code | A framed **live product view** right under the headline: Rust/WASM 3D repo map plus a docked blame inspector that auto-walks through real files |
| Docs come first in the nav and actually work | Every reference site | Real on-site `/docs` pages. No links to things that 404. |
| Proof = numbers you can reproduce | Bun ("reproduce"), Turborepo stats | Accuracy tab with per-scenario bars and `npm run bench` |
| Short pages, varied rhythm, each section answers one question | Playwright, Biome, Cedar | 6 sections total. The old sticky "story" section is removed (it repeated the hero). |

Old failures: four dead links (Docs and GitHub went to a nonexistent repo). The hero visual didn't explain the product. A 40-word paragraph. Too many sections saying the same thing.

## Config

`src/site.config.ts`:
- REPO_URL = "https://github.com/Yatishgrandhe/agentblame"
- NPM_URL = "https://www.npmjs.com/package/agentblame"
- DOCS = "/docs"

Every external link uses these. Internal links must resolve (Next routes).

## Page: `/`

**Nav** (64px, flat, bottom 1px rule):
- Left: wordmark `agentblame`.
- Links: `Docs` (/docs), `Accuracy` (/docs/accuracy), `Changelog` (/docs/changelog), `GitHub` (REPO_URL, with a 16px GitHub mark SVG inline and aria-label).
- Right: a filled `Install` button that scrolls to #install.
- Mobile: wordmark + Docs + GitHub mark + Install.

**1. Hero** (left-aligned, container width; text block max-width 44rem; padding-top 96px desktop / 48px mobile):
- Small release line above the h1, linking to /docs/changelog: `v0.1 · open source, MIT` (--fs-14, --muted). This is the only "eyebrow".
- h1 (Bricolage 700, `clamp(2.75rem, 1.6rem + 4.4vw, 5.25rem)`, line-height 1.0, letter-spacing -0.03em, `text-wrap: balance`): `git blame for AI-written code.`
- Sub (--fs-20, --ink-2, max 46ch): `See which agent session wrote every line, and the prompt behind it. Uses the logs Claude Code and Codex already keep. Runs on your machine.`
- **Install block** (id="install-hero"): a bordered box (--surface, 1px --rule, 6px radius).
  - Top row: tabs `npx` · `npm` · `pnpm`, as a real tablist with arrow-key support.
  - Body: mono command with a `$` prompt in --muted, and a Copy button on the right with an icon plus visible text `Copy`, changing to `Copied` with aria-live. Commands:
    - npx: `npx agentblame src/app.ts`
    - npm: `npm i -g agentblame && agentblame src/app.ts`
    - pnpm: `pnpm dlx agentblame src/app.ts`
- Buttons row (gap 12px):
  - `Quickstart` (filled --ink on --bg, → /docs)
  - `GitHub` (outline, with mark, → REPO_URL)
- Fine print (--fs-14, --muted): `Zero dependencies · Node 20+ · MIT`.

**2. Product frame** (immediately after the hero, same section flow, no heading). This is the hero's visual and the page's focal point. It sits so its top ~180px shows above the fold at 1440x900.

Frame: width = container width (max 1240px), height `clamp(520px, 62vw, 680px)`, 1px --rule border, 6px radius, --surface background, overflow hidden.
- Top bar (44px, bottom rule): left, mono `~/agentblame` and `agentblame map`; right, tabs `Repo` · `Blame` · `Accuracy`. Default tab = Repo.
- **Repo tab**: grid 1fr / 380px.
  - Left is the `<CodeCity>` canvas (the existing Rust/WASM component, fills its cell, auto-rotate slow).
  - Right is a docked **Inspector** panel (left 1px rule):
    - file path (mono)
    - a stacked role bar with text percentages
    - `Prompt` label + the prompt in a quoted block, from files.json (topPrompt, or `No agent prompt`), with the model under it
    - then the file's 7 preview lines with gutter tags A / A~ / H / ?
  - **Auto-tour**: every 3.5 s, focus the next of the top 8 files by size (set_focus + update the inspector).
    - It stops permanently on the first user interaction (hover on canvas, pointer down, key, tab click).
    - Hover or click a tower to focus it; arrow keys cycle when the canvas is focused.
    - Under prefers-reduced-motion: no auto-tour and no auto-rotate; show the largest file.
  - At the bottom-left of the canvas, a legend with four labelled swatches.
  - At the bottom-right, a one-line caption: `This repository, rendered by agentblame. 97.0% agent-written.` (value from city.json totals).
- **Blame tab**: real blame output from src/data/blame.json (new file, see Data). A table-like mono list.
  - Each row: line number | colored 3px gutter + tag | model | code.
  - Hovering or focusing a row shows that row's prompt in a footer bar inside the frame: `Prompt · <model> · <session short>` + prompt text.
  - Rows are focusable (tabIndex 0). There is a visible command header: `$ npx agentblame src/attribute.js:74-94`.
- **Accuracy tab** (the Bun benchmark-panel pattern):
  - Title `Attribution accuracy` with sub `17,701 lines · 10 scenarios · 20 seeds · higher is better` (numbers from bench.json).
  - Per scenario, a row: name + two thin horizontal bars (precision and recall, each labelled with its % value on the right, mono).
  - The overall row is bold.
  - Footer: `Synthetic repos with known authorship.` + link `Reproduce: npm run bench` → /docs/accuracy.
  - If bench.json has a `heldout` block, show held-out overall numbers too.
- Mobile (<48em): the frame becomes auto-height; on Repo the inspector stacks under the canvas (canvas aspect 4/3); tabs scroll horizontally if needed.

**3. How it works** (h2 `How it works`, id="how"): three numbered steps in a row on desktop (grid 3 columns, NOT cards: no borders, just a top rule over each column), stacked on mobile. Each: number (mono, --muted), h3, 2-sentence body, one short mono snippet.
1. `Reads what landed on disk`: `Claude Code records the patch every edit produced. agentblame uses those lines and skips edits that were rejected or failed.` Snippet: `~/.claude/projects/**/*.jsonl`
2. `Matches through formatters`: `Indentation, quotes, trailing commas and whitespace are normalized, so prettier or black doesn't erase authorship.` Snippet: `'x',  →  "x"`
3. `Checks the order in git`: `If a line existed before the session, the agent doesn't get credit. Moves, squashes and renames keep their origin.` Snippet: `git blame -w -M -C`

**4. For teams** (h2 `See it in every pull request.`): two columns, 7/5.
- Left: a GitHub-style PR comment card (1px border, header row with a 20px square avatar placeholder in --rule and the bold text `agentblame` + `commented`, body rendering the REAL markdown sample from src/data/pr.md as HTML: the heading, summary line and table). Write a tiny renderer for just those markdown pieces (heading, bold, table, list), or convert at build time in gen-data.
- Right: h3 `Provenance travels with the repo` + p `agentblame notes saves attribution in git notes. The GitHub Action reads them and comments on each pull request. Prompts stay private unless you turn them on.` + a mono block:
  ```
  - uses: Yatishgrandhe/agentblame/action@v0
    with:
      comment: true
  ```
  + link `Set up the Action` → /docs/teams.

**5. Honest limits + privacy** (h2 `What it can and can't see.`): two plain lists side by side.
- Left `Sees`: Claude Code edits, including subagents and shell heredocs · Codex patches (validated against the published rollout schema) · git history, notes, squashes, renames.
- Right `Can't see`: code pasted from a chat window · sessions from other machines (unless shared via git notes) · a line a person retyped exactly · files generated by programs an agent ran.
- Under both, one line: `Everything runs locally. No network calls, no telemetry. Prompts are scrubbed for keys and emails before they leave your terminal.`

**6. Final install** (id="install", h2 `Run it on your repo.`): the same install block component (a separate instance) and the five commands list (blame / why / stats / map / notes / pr), each row with a command, a one-line description and a copy button. Then `Read the docs` → /docs.

**Footer**: one row with links Docs · Accuracy · GitHub · npm · MIT license (→ REPO_URL/blob/main/LICENSE); right side: `Built by AI agents. agentblame stats agrees: 97.0%.` (value from city.json).

## Docs: `/docs/*`

Three-pane documentation layout (sidebar 240px, content max 72ch, "On this page" 200px on wide screens; sidebar collapses to a `<details>` menu on mobile). Pages (TSX with real content transcribed from README.md, docs/DESIGN.md, docs/BENCHMARK.md and action/README.md, no lorem):
- `/docs`: Quickstart (install, first blame, why, stats, map, requirements)
- `/docs/commands`: every command and flag (from `node bin/agentblame.js --help`)
- `/docs/how-it-works`: the algorithm, kinds, confidence, constants
- `/docs/accuracy`: the full benchmark tables (dev + held-out if present, CIs if present), methodology, caveats, real-session results if src/data/real.json exists
- `/docs/teams`: git notes, `agentblame pr`, the GitHub Action with a workflow example
- `/docs/privacy`: what is read, redaction, --no-prompts
- `/docs/changelog`: v0.1.0 entry listing what shipped

Each page gets: an h1, a prev/next footer, and a "Edit this page on GitHub" link (REPO_URL/edit/main/site/...). Code blocks have a copy button and a language label.

## Data

`site/scripts/gen-data.mjs` additionally writes:
- `src/data/blame.json`: [{ n, kind, model, session (8 chars), prompt (privacy rule as before), text }] for the same window as blame.txt
- `src/data/pr.md`: run `agentblame pr` in a temp repo built from this repo's real events is too complex; instead generate it by calling `renderMarkdown` from src/commands/pr.js on a report computed over this repo's own files, treating the whole working tree as "added". If that API doesn't fit, build the same table shape directly from city.json totals per top-6 files and label the section honestly, e.g. "Example report for this repository".

## Quality bar (verify before finishing)

- Every `<a href>` resolves: internal routes return 200, anchors exist. External links use site.config only.
- Copy buttons copy the exact visible command. Tabs are keyboard-operable.
- No horizontal page overflow at 375, 768, 1100, 1440, 1920.
- The product frame's top is visible above the fold at 1440x900 and 1280x720.
- Lighthouse-style basics: one h1 per page, labelled buttons, alt or aria on icons, contrast ≥ 4.5:1.
