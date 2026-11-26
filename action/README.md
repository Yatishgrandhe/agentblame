# agentblame PR report action

A composite GitHub Action. On a pull request it attributes the lines the PR adds to AI agent edits, writes the report to the job summary, and posts or updates one comment on the PR.

It runs the zero-dependency CLI from this repository (`bin/agentblame.js`), so no npm install is needed.

## Example workflow

Copy this into `.github/workflows/agentblame.yml` in your repository:

```yaml
name: agentblame
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write   # needed to post the PR comment

jobs:
  attribution:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # required: the base commit and every PR commit must be present

      - uses: Yatishgrandhe/agentblame/action@v0.1.0   # or pin a commit SHA
        with:
          fail-under-attributed: '50'            # optional, see below
```

`fetch-depth: 0` is required. The action diffs against the base commit, and `git blame` needs the history of the PR commits.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `base` | the PR base commit (`github.event.pull_request.base.sha`) | Revision to diff against. |
| `comment` | `true` | Post or update one PR comment. Found by a hidden `<!-- agentblame -->` marker, so re-runs edit the same comment. |
| `fail-under-attributed` | empty (no check) | Exit 1 unless this percentage of added lines has known provenance. |
| `prompts` | `false` | Include redacted, truncated prompt text. Off by default because the comment is visible to everyone who can read the PR. |

## Sharing provenance from CI

In CI there are usually no agent transcripts. The action reads git notes under `refs/notes/agentblame`, and it fetches them with `git fetch origin refs/notes/agentblame:refs/notes/agentblame`. The notes come from a developer who ran the CLI locally. The action does not create them. To make them available:

```sh
agentblame notes                                       # on the machine with the transcripts
git push origin refs/notes/agentblame                  # share them
```

Without notes or transcripts, every added line shows as `unknown`.

## What the numbers mean

- A line is **agent** when a note or transcript matches its text, in the same file, with an edit time no later than the commit that added it (five minutes of clock skew allowed).
- A line is **human** when nothing matches it and its commit is newer than the earliest note or transcript.
- Everything else is **unknown**. Unknown is not human.
- `fail-under-attributed` checks **provenance coverage** (agent plus human, as a share of added non-trivial lines). It does not check code quality, and a human line counts as known only under the rule above.

## Limits

- The `fail-under-attributed` gate trusts git notes, and notes are unsigned. Anyone who can push notes can raise coverage.
- The gate measures provenance coverage, not quality. It is not a security control.

## Notes on permissions and forks

- Pull requests from forks get a read-only token. The comment step then prints a warning, and the report still appears in the job summary.
- The action never merges, approves or changes labels.
- The HTML marker is added by the action, not by the CLI, so `agentblame pr --markdown` output can be pasted anywhere as-is.
