/** @jsxImportSource @opentui/solid */
// Compact floating overlay with the Claude subscription usage: the 5h/7d
// windows from the newest claude-agent snapshot plus the current session's
// context and token use. Opened from the `/claude-usage` slash command, which
// the footer registers so the command carries the current session id.
//
// Every line is pre-formatted by buildLines() using single-width glyphs and
// padded to a fixed content width, so the TUI never has to wrap and the bars
// do not stretch with the overlay panel.

import { createMemo, createSignal, For, onCleanup } from "solid-js"
import { ago, computeWindows, forecastWindow, readClaudeUsage } from "./scripts/claude-usage.js"

// The dialog API sizes are 60 (medium), 88 (large) and 116 (xlarge) columns wide,
// frame included. `medium` minus a 1-column border on each side leaves 58 columns;
// the content pads 2 on each side and the lines fill the remaining 54, so the title
// hint, the "% used" column and the footer all end on the same column.
export const MIN_WIDTH = 46
export const MAX_WIDTH = 84
export const CONTENT_WIDTH = 54

// Color roles; the component maps them to theme colors.
export type Role =
  | "title"
  | "heading"
  | "muted"
  | "text"
  | "warn"
  | "danger"
  | "accent"
  | "plain"
  | "alert"
  | "fill"
  | "empty"
export type Segment = { t: string; role: Role }
export type Line = Segment[]

// Accepts both shapes: a plain color string (older hosts) or an RGBA value, which is
// what the 2.4 theme resolves tokens to. Both are valid `fg`/`backgroundColor`.
export function pick(theme: any, path: string, fallback: any): any {
  try {
    let cur = theme
    for (const key of path.split(".")) cur = cur?.[key]
    return cur ?? fallback
  } catch {
    return fallback
  }
}

// Hue scales come from the active theme. `accent` and `neutral` are aliases in some
// themes (orng points both at gray), so the accent color is read from `interactive`,
// which is the theme's real accent family.
function hueStep(theme: any, name: string, step: number): any {
  try {
    return theme?.hue?.[name]?.[step] ?? null
  } catch {
    return null
  }
}

// Neutral scale step (orng aliases accent/neutral to the gray scale).
function grayStep(theme: any, step: number): any {
  return hueStep(theme, "gray", step) ?? hueStep(theme, "neutral", step)
}

// Human duration, using only the fields that matter: "4 days 3h 10m", "3h 10m",
// "18m", "42s". The popup counts down live.
export function durationText(ms: number): string {
  const total = Math.max(0, Math.round(Math.abs(ms) / 1000))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  // Days stay in words; hours, minutes and seconds are abbreviated.
  const parts: string[] = []
  if (d > 0) parts.push(`${d} day${d === 1 ? "" : "s"}`)
  if (h > 0) parts.push(`${h}h`)
  if (m > 0) parts.push(`${m}m`)
  if (parts.length === 0) parts.push(`${s}s`)
  return parts.join(" ")
}

export function clip(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return chars.slice(0, Math.max(0, max - 3)).join("") + "..."
}

export function bar(pct: number, width: number) {
  const value = Math.max(0, Math.min(100, Math.round(pct)))
  const filled = Math.round((value / 100) * width)
  return { filled: "█".repeat(filled), empty: "░".repeat(width - filled) }
}

// The bar line as segments. Empty segments are dropped: an empty `<text>` still
// takes a cell in the renderer, which shifted the whole bar one column right
// (and clipped its last cell) whenever the fill was 0% or 100%.
export function barSegments(pct: number, width: number): Line {
  const b = bar(pct, width)
  const line: Line = []
  if (b.filled) line.push({ t: b.filled, role: "fill" })
  if (b.empty) line.push({ t: b.empty, role: "empty" })
  return line
}

function pctRole(pct: number): Role {
  if (pct >= 90) return "danger"
  if (pct >= 75) return "warn"
  return "text"
}

// Theme role palette shared by the usage dialogs.
export function themeColors(theme: any): Record<Role, any> {
  const textBase = pick(theme, "text.base", "#e6e6e6")
  return {
    title: textBase,
    heading: textBase,
    muted: pick(theme, "text.muted", "#8f8f8f"),
    text: textBase,
    // Near the limit the percentage shifts to the theme's soft accent step, then to
    // the theme error color. Both come from the active theme, not fixed hex values.
    warn: hueStep(theme, "interactive", 200) ?? pick(theme, "text.feedback.warning.base", "#e5c07b"),
    danger: pick(theme, "text.feedback.error.base", "#f38b8b"),
    // Forecast line roles: orange, white, red and the muted gray above.
    // Orange comes from the theme accent family (orng points `accent`/`neutral`
    // at gray, `interactive` is the real accent), then the warning token.
    accent:
      hueStep(theme, "interactive", 400) ??
      hueStep(theme, "orange", 400) ??
      pick(theme, "text.feedback.warning.base", "#e0a458"),
    plain: pick(theme, "text.base", "#ffffff"),
    alert: pick(theme, "text.feedback.error.base", hueStep(theme, "red", 400) ?? "#f38b8b"),
    fill: textBase,
    empty: grayStep(theme, 400) ?? "#474747",
  }
}

export function lineWidth(line: Line): number {
  return line.reduce((sum, seg) => sum + Array.from(seg.t).length, 0)
}

export function fitLine(line: Line, width: number): Line {
  const total = lineWidth(line)
  if (total === width) return line
  if (total < width) return [...line, { t: " ".repeat(width - total), role: "muted" }]
  const out: Line = []
  let left = width
  for (const seg of line) {
    const chars = Array.from(seg.t)
    if (chars.length <= left) {
      out.push(seg)
      left -= chars.length
      continue
    }
    if (left > 0) out.push({ t: chars.slice(0, left).join(""), role: seg.role })
    break
  }
  return out
}

// Some text for the footer bar.
function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// Footer: model, when the windows were last reported, and (when the provider
// answered again after that) when the last call happened. Only some responses
// carry the rate limit payload, so the newest call is usually newer than the
// snapshot behind the percentages.
export function footerText(data: any, now: number): string {
  const snapshot = data?.snapshot
  if (!snapshot) return "no claude-agent snapshot yet"
  if (snapshot.error) return `local database error: ${snapshot.error}`
  const model = capitalize(snapshot.model ?? "model?")
  const snap = ago(snapshot.time, now)
  const call = data?.lastCall
  if (call && typeof call.time === "number" && call.time > snapshot.time + 2_000) {
    return `${model} · call ${ago(call.time, now)} · snap ${snap}`
  }
  return `${model} · ${snap} ago`
}

// Reset line shared by the popup body and the copied summary.
function resetText(w: any, now: number): string {
  if (w.resetsAt === null) return ""
  return w.reset
    ? `Reset ${durationText(now - w.resetsAt)} ago`
    : `Resets in ${durationText(w.resetsAt - now)}`
}

// Plain text for the footer "copy" action, mirroring the dialog contents.
export function summaryText(data: any, now: number, mode: UsageMode = "left"): string {
  const snapshot = data?.snapshot
  const windows = snapshot && !snapshot.error ? computeWindows(snapshot, now) : []
  const out: string[] = [data?.plan ? `Claude ${data.plan}` : "Claude"]
  for (const w of windows) {
    const used = Math.max(0, Math.min(100, Math.round(w.percent)))
    const value = mode === "left" ? 100 - used : used
    const label = w.key === "five_hour" ? "5-hour limit" : w.key === "seven_day" ? "Weekly limit" : w.label
    const reset = resetText(w, now)
    out.push(`${label}: ${value}% ${mode}${reset ? ` · ${reset}` : ""}`)
    if (w.key === "seven_day" && typeof snapshot?.time === "number") {
      const forecast = forecastWindow(w, snapshot.time, now)
      if (forecast) out.push(forecast.text)
    }
  }
  const footer = footerText(data, now)
  if (footer) out.push(footer)
  return out.join("\n")
}

// Builds the body lines of the popup. Pure: the mock in the validation uses it too.
// Layout per window, after the reference: bold title, reset on the left with the
// percentage on the right, then a thin full-width bar.
// mode "left" shows the remaining allowance and fills the bar with it; mode "used"
// shows the consumed percentage and fills the bar with it.
export type UsageMode = "left" | "used"

// Module scope so the choice survives closing and reopening the dialog.
const [usageMode, setUsageMode] = createSignal<UsageMode>("left")

export function buildLines(data: any, now: number, width = CONTENT_WIDTH, mode: UsageMode = "left"): Line[] {
  const W = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)))
  const lines: Line[] = []

  const snapshot = data?.snapshot
  const windows = snapshot && !snapshot.error ? computeWindows(snapshot, now) : []
  for (const w of windows) {
    const used = Math.max(0, Math.min(100, Math.round(w.percent)))
    const remaining = 100 - used
    const value = mode === "left" ? remaining : used
    const heading = w.key === "five_hour" ? "5-hour limit" : w.key === "seven_day" ? "Weekly limit" : w.label
    const reset = resetText(w, now)
    const right = `${value}% ${mode}`
    const resetWidth = Math.max(0, W - right.length - 1)
    const gap = Math.max(1, W - Math.min(reset.length, resetWidth) - right.length)
    // Projection under the weekly window: on the pace seen so far, does the
    // allowance last until the reset? Only the weekly window gets it; the 5h one
    // turns over too fast for the estimate to say anything useful.
    const forecast =
      w.key === "seven_day" && typeof snapshot?.time === "number"
        ? forecastWindow(w, snapshot.time, now)
        : null
    lines.push([{ t: heading, role: "heading" }])
    lines.push([
      { t: clip(reset, resetWidth), role: "muted" },
      { t: " ".repeat(gap), role: "muted" },
      // The weekly percentage carries the forecast tone so the number and the
      // line under the bar read as one message; the 5-hour one keeps the
      // threshold color, since it is the window that turns over fastest.
      { t: right, role: forecast ? forecast.tone : w.key === "seven_day" ? "text" : pctRole(used) },
    ])
    lines.push(barSegments(value, W))
    // A blank row keeps the forecast apart from the bar.
    if (forecast) {
      lines.push([])
      lines.push([{ t: forecast.text, role: forecast.tone }])
    }
    // The last window already ends the body; the trailing blank there would
    // stack with the body padding. Only keep it between windows.
    const last = w === windows[windows.length - 1]
    if (!forecast || !last) lines.push([])
  }
  if (windows.length === 0) {
    lines.push([{ t: "No Claude usage data yet", role: "muted" }])
  }

  return lines.map((line) => fitLine(line, W))
}

// Native TUI dialog (`ctx.ui.dialog.show`), the same presentation the built-in
// /btw answer uses: centered, host-owned frame and backdrop, size from the dialog API.
export function openClaudeUsage(ctx: any, sessionID: string): void {
  ctx.ui.dialog.show(() => <ClaudeUsageDialog context={ctx} sessionID={sessionID} />)
  // `show` resets the presentation, so `set` must come after it.
  ctx.ui.dialog.set({ size: "medium", centered: true })
  // A leftover selection makes the host backdrop swallow the first outside
  // click to clear it; start the dialog with none so one click closes it.
  clearSelection(ctx)
}

export function clearSelection(ctx: any): void {
  try {
    ;(ctx.renderer as any)?.clearSelection?.()
  } catch {
    // older hosts without clearSelection: the host fallback still applies
  }
}

export function ClaudeUsageDialog(props: { context: any; sessionID: string }) {
  const ctx = props.context
  const theme = ctx.theme
  // Theme tokens resolve to RGBA on 2.4 and to strings on older hosts; both are valid
  // colors for `fg`/`backgroundColor`. Paths below match the 2.4 theme schema.
  const colors = themeColors(theme)
  const read = () => readClaudeUsage({ daily: false })
  const [data, setData] = createSignal(read())
  const [now, setNow] = createSignal(Date.now())

  // One tick per second: the clocks and the forecast always move, and the
  // snapshot is re-read every tick so a response that lands while the popup is
  // open shows up right away instead of waiting for the next 15s window. The
  // query is a single indexed row (well under a millisecond).
  const clock = setInterval(() => {
    setNow(Date.now())
    const next = read()
    // Keep the previous values on a read error instead of blanking the popup.
    if (!next.snapshot || !next.snapshot.error) setData(next)
  }, 1000)
  onCleanup(() => clearInterval(clock))

  const [copied, setCopied] = createSignal(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(copyTimer))

  // Same clipboard path the built-in dialogs use (OSC 52), no external dependency.
  function copySummary(): void {
    const text = summaryText(data(), Date.now(), usageMode())
    try {
      process.stdout.write(`\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`)
    } catch {
      return
    }
    setCopied(true)
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setCopied(false), 2000)
  }

  // Switch the percentage and the bar between the remaining allowance and the usage.
  function toggleMode(): void {
    setUsageMode(usageMode() === "left" ? "used" : "left")
  }

  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [
      { bind: "escape", run: () => ctx.ui.dialog.clear() },
      { bind: "c", run: () => copySummary() },
      { bind: "m", run: () => toggleMode() },
    ],
  }))

  const lines = createMemo(() => buildLines(data(), now(), CONTENT_WIDTH, usageMode()))
  const title = createMemo(() => `Claude${data()?.plan ? ` ${data().plan}` : ""}`)
  // Leave room for the two controls on the right of the footer.
  const footer = createMemo(() => clip(footerText(data(), now()), CONTENT_WIDTH - 24))
  // Mirrors the built-in /btw dialog: the body block carries its own background and
  // bleeds to the frame edges, header/footer sit on the dialog surface, and the
  // footer holds the primary action with its key hint.
  const bodyBg = pick(theme, "background.raised.high", "#212121")
  const footerBg = pick(theme, "background.raised.base", "#151515")
  const success = pick(theme, "text.feedback.success.base", "#7fd18b")

  return (
    <box flexDirection="column" width="100%" onMouseUp={() => clearSelection(ctx)}>
      <box flexDirection="row" width="100%" paddingLeft={2} paddingRight={2} paddingBottom={1}>
        <text fg={colors.title}><b>{title()}</b></text>
        <box flexGrow={1} />
        <box onMouseUp={() => ctx.ui.dialog.clear()}>
          <text fg={colors.muted}>esc</text>
        </box>
      </box>
      <box
        flexDirection="column"
        width="100%"
        backgroundColor={bodyBg}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
      >
        <For each={lines()}>
          {(line) => (
            <box flexDirection="row" height={1} flexShrink={0}>
              <For each={line}>
                {(seg) =>
                  seg.role === "heading" ? (
                    <text fg={colors.heading} flexShrink={0}><b>{seg.t}</b></text>
                  ) : (
                    <text fg={colors[seg.role]} flexShrink={0}>{seg.t}</text>
                  )
                }
              </For>
            </box>
          )}
        </For>
      </box>
      <box
        flexDirection="row"
        width="100%"
        backgroundColor={footerBg}
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
      >
        <text fg={colors.muted}>{footer()}</text>
        <box flexGrow={1} />
        <box onMouseUp={() => toggleMode()}>
          <text fg={colors.heading}>{usageMode()}</text>
        </box>
        <text fg={colors.muted}> m   </text>
        <box onMouseUp={() => copySummary()}>
          <text fg={copied() ? success : colors.text}>{copied() ? "\u2713 copied" : "copy usage"}</text>
        </box>
        <text fg={colors.muted}> c</text>
      </box>
    </box>
  )
}
