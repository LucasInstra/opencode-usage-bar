<div align="center">

# opencode-usage-bar

**Your whole session — and your plan — on one line at the bottom of the prompt.**

[![opencode](https://img.shields.io/badge/opencode-v2-0f766e)](https://opencode.ai/v2/docs/)

```
~/projects/acme-web-app:feature/add-search-filters (+0 -0)  86%        297.0K (30%)  $0.18
```

</div>

---

The "how much of my plan did I burn?" number lives on the website, and the default footer keeps context and cost where you barely look. This plugin takes over the prompt footer and puts everything in one line — then lets you **click the folder and branch labels to shrink them** when you need the room.

## What's on the bar

| Side | Item | Source |
|---|---|---|
| Left | Folder | session directory, `~` for the home dir |
| Left | Git branch | VCS info for the session location |
| Left | **Plan usage %** | Go plans: official API `GET /zen/go/v1/usage` (monthly window); click it for the monthly forecast |
| Right | Context | last assistant message tokens ÷ model context limit; a muted `!` appears before it at `contextWarn.tokens`, and clicking the `!` opens a small balloon with when to `/compact` and when to `/handoff`. The `!` threshold is `contextWarn.tokens` (default 300K; `0` disables, `contextWarn.color` sets a hex color, empty uses the theme border color) |
| Right | Git diff | `(+additions -deletions)`; click toggles working tree vs whole feature (merge-base → worktree). Computed via `git` directly (the host API forces `core.autocrlf=false`, which inflates counts on CRLF worktrees) |
| Right | Session cost | summed across the session family (session + subagents). Claude models via `claude-agent`: replaced by the subscription windows (`5h 74% · 7d 44%`) |

- No key configured? The percentage falls back to a local estimate and is marked `~86%`.
- If the official fetch fails while `source` is `auto` or `official`, the number is replaced by a red `!`. Click it for the reason (HTTP status, API error code/message), the credential in use, the last good value and when it was fetched, plus the local estimate.
- The site **rounds** while the API **truncates**; `percentBias: 1` compensates so the bar matches the site.
- The bar hides the native `folder:branch` text some hosts still render inside the footer.

## Claude subscription (`claude-agent`)

When the session's model comes from the **Claude Agent** provider, the session cost is replaced by the subscription windows, read from the response itself. No key is needed: when a response carries the rate limit headers, OpenCode stores them in the message as `native.rateLimit`, and that stored value is what the bar shows.

- `unifiedWindows.five_hour` and `unifiedWindows.seven_day`, each with `utilization` (0 to 1) and `resetsAt`
- The right side of the bar shows both windows: `5h 74% · 7d 44%`
- Clicking those percentages opens the `/claude-usage` dialog
- The Go plan % on the left is hidden for these sessions, and `show.reset` switches to the Claude reset when on
- `percentBias` is not applied here: it compensates only the Go rounding

The value is a snapshot of the last Claude Agent response, not a poll. If you stop sending messages it stops moving until the next one. Session cost stays `0` because the subscription covers those requests, and there is no monthly dollar cap: Claude Pro limits are the 5h and 7d windows.

When the plan is spent the provider stops answering and returns an error instead of a snapshot (`You've hit your weekly limit · resets 1am`, or the 5-hour variant). That error is proof the window is full, so the plugin marks the named window at 100% used until its reset, in both the footer and the dialog, instead of freezing at the last good percentage (usually 99%). A generic "usage limit" message bumps whichever window is fullest.

The footer picks the provider from the session's own message stream: the newest `model-switched` message wins over the last reply (a fresh switch has no reply yet), then the model that produced the last reply, then the prompt/session model. This keeps a model switch after `/compact` from leaving the footer on the previous provider. When the message store no longer carries `native.rateLimit` (for example after the host reloads the session), the footer falls back to the newest snapshot in the local database, the same source `/claude-usage` reads.

Run `/claude-usage` for a dialog with both windows, their resets, and the current session's context and token use.

Set `source: "local"` to opt out and keep the local estimate instead.

## Go monthly plan dialog

Click the plan percentage on the left of the bar while the official value is available to open a centered dialog with:

- **Monthly limit**: `Resets in 19 days 4h` on the left and `17% used` on the right, plus the full-width bar filled to the used percentage.
- **Forecast line**: linear projection of the official percentage to the end of the monthly cycle, using the part of the window that elapsed when the snapshot was fetched:

  - `On this pace, you'd finish the month at ~49%`, in white (`plain`)
  - `On this pace, you'd use ~155% for the month, running out 12d before the reset`, in orange (`accent`)
  - `Monthly limit reached, resets in 2d`, in red (`alert`)
  - `Too early in the month to estimate` while less than 4% of the window has elapsed, in gray (`muted`)
- **Last final answer**: cost spent by the current session to reach the last completed final answer, such as `deepseek-v4.1-flash · ~$0.0107 · 8 steps · 5m ago`. It sums every assistant step after the last user message up to the reply with `finish: "stop"`. Go sessions record `0` in the message cost, so the steps are priced from the catalog like the footer estimate (`~`); recorded costs are used directly. `*` marks a model missing from the catalog. Hidden until the session has a completed final answer.

The period length is derived from the official `resetsAt` (same UTC day/time one calendar month earlier, clamped for short months), so no key or extra endpoint is needed. The countdown and time since the last fetch refresh every second while the dialog is open, and the percentage follows the footer's next official refresh. `c` or `copy usage` copies the summary (OSC 52); `x` or `esc` closes it. The fallback `~NN%` (no official value) is not clickable.

## `/claude-usage`

With a session open, run `/claude-usage` to open a centered dialog (the same presentation the built-in `/btw` answer uses):

- **5-hour limit**: the 5-hour subscription window.
- **Weekly limit**: the 7-day window.

Each window is three rows: a bold title, `Resets in 3h 34m` on the left with the percentage on the right, and a thin full-width bar. The percentage and the bar follow the display mode: `left` shows the remaining allowance (`26% left`, bar almost empty), `used` shows the consumption (`74% used`, bar almost full). Click the `left`/`used` label in the footer, next to `copy usage`, or press `m`, to switch; the choice survives closing the dialog. The remaining time and the percentages refresh every second while the dialog is open: it re-reads the newest snapshot once per second, so the moment a Claude Agent response lands, the windows, bars and forecast reflect it. There is no polling of the provider API; the snapshot is whatever the last response stored. The weekly percentage carries the same tone as the forecast line under the bar, so the number and the note read as one message; only the 5-hour percentage shifts to the warning color from 75% and the error color from 90%.

Under the weekly bar, on its own row after a blank row, there is a projection from the pace seen so far, measured over the part of the 7-day window that had elapsed when the snapshot was taken (not at the current time, so an old snapshot is not projected as cheaper than it was):

- `On this pace, you'd run out 1d18h before the reset`, in orange (`accent`), with the weekly percentage in the same orange
- `On this pace, you'd finish the week at ~49%`, in white (`plain`), percentage white
- `Weekly limit reached, resets in 2d` when the window is at 100%, in red (`alert`), percentage red
- `Too early in the week to estimate` while less than 4% of the window has elapsed, in gray (`muted`), percentage gray

The 5-hour window gets no projection on purpose; it turns over too fast for the estimate to say anything useful. The same line goes into the `copy usage` summary.

The limits come from the newest `claude-agent` response stored in OpenCode's local database (`native.rateLimit.unifiedWindows`); the dialog reads the plan name from `~/.claude/.credentials.json` (only `subscriptionType`, never the token). No network call. Colors come from the active theme (`text.base`, `text.muted`, `text.feedback.*`, `hue.gray`, `background.raised.*`), with plain hex only as a fallback when a token is missing. The host owns the frame, backdrop and sizing (`ctx.ui.dialog.show` with `medium`); the plugin owns the header (plan name plus the `esc` hint), the body block (`background.raised.high`, bleeding to the frame edges) and the footer with the model on the left (plus `call` and `snap` ages when the last response did not carry rate limit headers) and the `left`/`used` and `copy usage` controls on the right. `x` or `esc` closes it.

## Quick start

Requires OpenCode V2 (developed on Windows). There is no npm package: the plugin is installed as a local TUI plugin, discovered from `~/.config/opencode/plugins/`.

```sh
git clone https://github.com/LucasInstra/opencode-usage-bar.git ~/.config/opencode/plugins/opencode-usage-bar
cd ~/.config/opencode/plugins/opencode-usage-bar
opencode --version                                     # e.g. v2.4.2
npm install --no-save @opencode/plugin@2.4.2           # use the version printed above; resolves the import in index.ts
```

Re-run the `npm install` line after upgrading OpenCode so the two versions stay aligned. Restart OpenCode (TUI plugins load at start).

To avoid duplicating context/cost with the default footer, disable it in `~/.config/opencode/cli.json`, keeping everything else that is already there:

```jsonc
{
  "plugins": ["-opencode.prompt.footer"]
}
```

## Credentials

The official percentage needs a key. Resolution order:

1. `USAGE_BAR_CONSOLE_KEY` environment variable (preferred)
2. `console.key` file beside the plugin (one line; gitignored, never commit it)
3. OpenCode's own `auth.json` (`$XDG_DATA_HOME/opencode/auth.json`, then `~/.local/share/opencode/auth.json`) → provider `opencode-go` (or `opencode`) — **automatic** on any machine signed in to the Go plan

Without any of them the bar still works with the local estimate (`~NN%`). Claude Agent sessions need none of them.

## Model limits

The percentage in the bar is the official API value, so it needs no local data. The local estimate (`source: local`, or the value shown in the error dialog) divides the model cost by that model's monthly limit, which the API does not expose: `/inference/go/v1/models` returns only model ids and the Console usage endpoints return cost.

The limits live in `GO_LIMITS` / `GO_PLUS_LIMITS` in `tui.tsx` and mirror the table in <https://opencode.ai/docs/go>. To refresh them:

```sh
bun run scripts/sync-limits.ts          # update tui.tsx from the docs
bun run scripts/sync-limits.ts --check  # exit 1 when out of date (CI)
```

The script matches docs labels to real model ids from the Go models endpoint, keeps entries for models no longer in the docs, and lists models with no published limit (their local estimate is unavailable). A single model can also be overridden in `config.json` under `limits`, keyed by `provider/model` or by model id.

## Click to compact

Click the `:` between folder and branch to collapse the branch and the diff behind a `›` (click it to expand). Click the folder or the branch label to cycle through shorter forms; each click goes one level deeper and wraps around:

```
~/projects/acme-web-app     →   acme-web-app           →   awa        →   acme (alias)   →   back
feature/add-search-filters  →   feat/add-search-fil…   →   feat/asf   →   (hidden for main/master, optional)
```

- `alt+click` goes back one level; `shift+click` copies the full value (opt-in, OSC 52)
- Hover highlights the clickable parts
- Keyboard fallbacks for the same actions: `alt+p` (path) and `alt+g` (branch)
- Levels that would render the exact same text are skipped, so every click changes something
- The alias level only appears for folders listed in `compact.alias`, e.g. `{ "acme-web-app": "acme" }`
- Tabs and windows stay in sync with `persist: "file"` (every instance watches the state file and rescans every 2s)

Click the diff numbers to toggle scope: working tree (`(+239 -43)`) vs whole feature (`(+1234 -567 ≡)`), where the feature counts from the merge-base with the base branch (`diff.base` for that repo, else origin/HEAD, else main/master/develop; the remote copy `origin/<base>` is preferred) to the working tree, including branch commits. Falls back to working scope outside git repos. Keyboard: `alt+d`.

## Organized session titles (recommended pairing)

The bar keeps the footer readable; session titles stay readable with a `[project]` prefix. Recommended pairing: [`@maximtop/opencode-session-namer`](https://www.npmjs.com/package/@maximtop/opencode-session-namer) — deterministic, no LLM by default, renames once after the first user message and never overwrites manual renames.

```jsonc
{
  "plugins": ["@maximtop/opencode-session-namer"]
}
```

Result: `[acme-web-app] Fix flaky test`. Optional overrides live in `~/.config/opencode/session-namer.json` (template, max length, delay).

## Configuration (`config.json`)

The "default" column is what the plugin uses when a key is missing or invalid. The `config.json` shipped in the repo overrides a few of them: `percentBias: 1`, `show.path`/`show.branch` on, `compact.persist: "file"` and `diff.marker: "="`.

| key | values | default | what it does |
|---|---|---|---|
| `plan` | `go` \| `go_plus` | `go` | limit tables used by the local fallback |
| `source` | `auto` \| `official` \| `console` \| `local` | `auto` | where the plan % comes from |
| `consoleRange` | `24h` \| `7d` \| `30d` \| `all` | `30d` | range queried on the Console usage API (`source: console` fallback) |
| `percentBias` | integer (-100 to 100) | `0` | added to the displayed Go % so it matches the site (`1` recommended) |
| `refreshSeconds` | number (min 10) | `60` | how often the data refreshes |
| `cycle` | `{ mode: billing \| calendar \| rolling, day: 1-28 }` | billing, day 14 | local fallback cycle |
| `windows` | `[{ label, hours, share }]` | `30d`, 720h, share 1 | local fallback windows (`hours` is used by `rolling`, `share` scales the monthly limit) |
| `limits` | `{ "provider/model" or "model": number }` | `{}` | per-model monthly limit override (US$) for the local fallback |
| `show.*` | booleans | `path`/`branch` off, others on except `reset` | `path`, `branch`, `plan`, `context`, `diff`, `cost`, `reset` |
| `compact.click` | `cycle` \| `toggle` \| `off` | `cycle` | click behavior |
| `compact.alias` | `{ "folder": "nick" }` | `{}` | nickname per folder name or full path (case-insensitive) |
| `compact.initials` | `{ from: last \| lastTwo \| whole, min: 1-8 }` | `last`, `3` | initials source and minimum length for one-word names |
| `compact.pathLevels` | `full`, `short`, `initials`, `alias` | all four | path level order |
| `compact.branchLevels` | `full`, `short`, `initials`, `hidden` | `full`, `short`, `initials` | branch level order (`hidden` needs `hideMainBranch`) |
| `compact.hideMainBranch` | boolean | `false` | allow hiding `main`/`master` in the compacted branch |
| `compact.hiddenBranchMarker` | string (up to 3 chars) | `›` | clickable marker shown in place of a hidden branch; clicking it brings the branch back |
| `compact.hover` | boolean | `true` | brighten on hover |
| `compact.copy` | boolean | `false` | shift+click copies (OSC 52) |
| `compact.persist` | `session` \| `file` \| `off` | `session` | remember levels; `file` writes `compact-state.json` and syncs tabs/windows |
| `compact.keybinds` | `{ path, branch, diff }`, each a key or `null` | `alt+p` / `alt+g` / `alt+d` | keyboard fallbacks (diff toggles working/feature) |
| `diff.defaultScope` | `working` \| `feature` | `working` | initial diff scope per folder |
| `diff.marker` | string (up to 3 chars) | `≡` | suffix shown in feature scope (empty disables); only shown when the feature count actually succeeded |
| `diff.base` | `{ "repo or folder or path": "branch" }` | `{}` | feature-scope base branch per repository, matched by remote repo name, folder name or full path (case-insensitive). Unlisted repos use `origin/HEAD`, else `main`/`master`/`develop`. The merge-base uses `origin/<branch>` when it exists, so a stale local branch does not skew the count |

## Claude usage CLI (`scripts/claude-usage.js`)

A read-only command line helper that prints the newest Claude subscription snapshot stored in OpenCode's local database (`native.rateLimit.unifiedWindows` of the last `claude-agent` response). No network and no credentials. Needs Bun (`bun:sqlite`); output messages are in Portuguese.

```sh
bun scripts/claude-usage.js          # 5h / 7d percentages, resets and snapshot age
bun scripts/claude-usage.js --json   # raw snapshot
```

The database defaults to `~/.local/share/opencode/opencode.db`; set `OPENCODE_DB` to point elsewhere.

## How it works

`index.ts` is a no-op server entry so OpenCode discovers the plugin (TUI plugins need one). `tui.tsx` is the footer UI: it claims `prepend`/`append` on the `prompt.footer` slot, fetches the official usage on a `refreshSeconds` interval, and reacts to session/model/folder changes. `claude-usage-panel.tsx` renders the `/claude-usage` overlay from the `app` slot; `go-usage-panel.tsx` renders the monthly Go dialog and `scripts/go-usage.js` computes the monthly window and forecast.

### Session cost

Since opencode 2.2.0 the host records the cost the gateway reports instead of pricing tokens from the catalog, and the gateway reports `0` for OpenCode Go because the request is covered by the subscription — so sessions show nothing. The bar then estimates: tokens × catalog price, always marked `~`.

It prices **per step** whenever the message window covers the session (model switches, free models and context price tiers are honored), and per session aggregate when the window is truncated by the API. When the window doesn't cover the session, the plugin asks for more history (200 messages, once a minute), and whatever is still missing is spread across the models seen, in proportion to their tokens. For sessions that crossed the 2.2.0 upgrade, only the unpriced tail is added on top of the recorded value, so old tokens are never repriced with today's table.

Suffixes: `~` estimate, `+` value is a floor (the unpriced tail is longer than the history the API returns), `*` some model has no price in the catalog.

Deep history, decisions and validation notes live in [HANDOFF.md](HANDOFF.md).

## Development

Edit `tui.tsx`/`config.json`, then restart the TUI. Syntax check without running OpenCode:

```sh
bun build tui.tsx --target bun --outfile /tmp/usage-bar.js --external solid-js --external "@opentui/solid" --external "@opencode/plugin/tui"
```

Tests extract the real helpers from `tui.tsx` (cost pricing and the Claude rate limit reader):

```sh
node --test test/cost.test.mjs test/claude-usage.test.mjs test/go-usage.test.mjs
```
