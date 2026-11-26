# Hallmark audit · agentblame site · modern-minimal (inferred: developer tool)

Routes: `/` (page), `/docs/*` (docs pages). Screenshots: 1440x900 and 375x812, taken with playwright-core because sloplint's render tier needs puppeteer-core, which isn't installed.

## Read
- **For:** developers who use Claude Code or Codex. The one action: run `npx agentblame` on their repo.
- **Works, keep:** the headline names the category. Install block with tabs and copy. Docs are a real three-pane layout. The "can / can't see" lists are honest. The PR comment uses real data.
- **Reads as generated:**
  - At 1440 the right ~45% of the hero is empty.
  - The product frame shows only ~130px above the fold, and its top shows almost nothing.
  - Middle-dot meta strings.
  - "How it works" heading sits over a numbered three-column row.
- **Broken:**
  - The Inspector's "Prompt" shows an internal subagent brief full of `/[blob]` tokens. Cause: `src/redact.js:16` runs a base64 rule over absolute paths.
  - At 375 the hero command is clipped (`src/ap`).

## Findings by tier

### Floor (FAIL)
| Gate | Where | Fix |
|---|---|---|
| 34 | `src/app/globals.css:1` | `overflow-x: clip` on html and body |
| 63 | `src/components/Hero.tsx:33` "Zero dependencies · Node 20+ · MIT" | separate items with hairlines or gaps instead of dots |
| 63 | `src/components/AccuracyView.tsx:42` "lines · scenarios · seeds · …" | same |
| 54 | `src/components/HowItWorks.tsx:25` label before `<ol>` | drop the label; the h2 carries it |
| 12/44b | `Hero` at 1440x900 | headline + action are visible, but the hero visual is not. Pull the product frame into the first screen: a two-column hero at ≥1200px, or tighten the top padding and frame height so ≥400px of the frame shows |

### Reflex
- 24b ×27: off-scale paddings (6px/5px/…) in `CodeCity.module.css:57`, `ForTeams.module.css:73` and others. Snap them to the 4px scale.
- 26b: `Button.module.css` has no `:disabled` state.

### Warn / judged
- 58: the hero paragraph is 25 words. Cut it to one sentence of 12 words or fewer, from the existing facts: "See which agent session wrote each line, and why."
- 3: `docs.module.css:196` `.note` has a 3px side stripe. Use a hairline all round.
- F3: no `text-wrap: balance` on the display heads (`globals.css:29`, `docs.module.css:42`).
- Content: the Inspector prompt for the default file is an internal brief. Show a short, clean prompt, or "No agent prompt". Fix the redaction bug in the CLI at the same time.
- Content: the city reads as one colour, because the repo is 97% agent-written. Put the legend percentages next to the swatches so the single colour reads as the finding, not as a rendering bug.
- Mobile: the command line must wrap or scroll horizontally inside its box, not clip.

## Depth
**Polish** settles everything above except the hero composition. A two-column hero with the frame beside the headline is a layout change, so it needs **restyle/full** on the hero only.
