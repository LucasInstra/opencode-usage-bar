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
import { ago, computeWindows, readClaudeUsage } from "./scripts/claude-usage.js"

// The dialog API sizes are 60 (medium), 88 (large) and 116 (xlarge) columns wide,
// frame included. `medium` minus a 1-column border on each side leaves 58 columns;
// the content pads 2 on each side and the lines fill the remaining 54, so the title
// hint, the "% used" column and the footer all end on the same column.
export const MIN_WIDTH = 46
export const MAX_WIDTH = 84
export const CONTENT_WIDTH = 54

// Color roles; the component maps them to theme colors.
export type Role = "title" | "heading" | "muted" | "text" | "warn" | "danger" | "fill" | "empty"
export type Segment = { t: string; role: Role }
export type Line = Segment[]

// Accepts both shapes: a plain color string (older hosts) or an RGBA value, which is
// what the 2.4 theme resolves tokens to. Both are valid `fg`/`backgroundColor`.
function pick(theme: any, path: string, fallback: any): any {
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

export function fmtTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}K`
  return `${(n / 1_000_000).toFixed(1)}M`
}

function clip(text: string, max: number): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  return chars.slice(0, Math.max(0, max - 3)).join("") + "..."
}

function bar(pct: number, width: number) {
  const value = Math.max(0, Math.min(100, Math.round(pct)))
  const filled = Math.round((value / 100) * width)
  return { filled: "█".repeat(filled), empty: "░".repeat(width - filled) }
}

function pctRole(pct: number): Role {
  if (pct >= 90) return "danger"
  if (pct >= 75) return "warn"
  return "text"
}

export function lineWidth(line: Line): number {
  return line.reduce((sum, seg) => sum + Array.from(seg.t).length, 0)
}

function fitLine(line: Line, width: number): Line {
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

export function footerText(data: any, now: number): string {
  const snapshot = data?.snapshot
  if (!snapshot) return "no claude-agent snapshot yet"
  if (snapshot.error) return `local database error: ${snapshot.error}`
  const model = capitalize(snapshot.model ?? "model?")
  const total = Number(data?.session?.totalTokens ?? 0)
  const tokens = total > 0 ? ` · ${fmtTokens(total)} tokens` : ""
  return `${model}${tokens} · ${ago(snapshot.time, now)} ago`
}

// Reset line shared by the popup body and the copied summary.
function resetText(w: any, now: number): string {
  if (w.resetsAt === null) return ""
  return w.reset
    ? `Reset ${durationText(now - w.resetsAt)} ago`
    : `Resets in ${durationText(w.resetsAt - now)}`
}

// Plain text for the footer "copy" action, mirroring the dialog contents.
export function summaryText(data: any, now: number): string {
  const snapshot = data?.snapshot
  const windows = snapshot && !snapshot.error ? computeWindows(snapshot, now) : []
  const out: string[] = [data?.plan ? `Claude ${data.plan}` : "Claude"]
  for (const w of windows) {
    const used = Math.max(0, Math.min(100, Math.round(w.percent)))
    const label = w.key === "five_hour" ? "5-hour limit" : w.key === "seven_day" ? "Weekly limit" : w.label
    const reset = resetText(w, now)
    out.push(`${label}: ${100 - used}% left${reset ? ` · ${reset}` : ""}`)
  }
  const footer = footerText(data, now)
  if (footer) out.push(footer)
  return out.join("\n")
}

// Builds the body lines of the popup. Pure: the mock in the validation uses it too.
// Layout per window, after the reference: bold title, reset on the left with the
// remaining percentage on the right, then a thin full-width bar.
export function buildLines(data: any, now: number, width = CONTENT_WIDTH): Line[] {
  const W = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)))
  const lines: Line[] = []

  const snapshot = data?.snapshot
  const windows = snapshot && !snapshot.error ? computeWindows(snapshot, now) : []
  for (const w of windows) {
    const used = Math.max(0, Math.min(100, Math.round(w.percent)))
    const remaining = 100 - used
    const heading = w.key === "five_hour" ? "5-hour limit" : w.key === "seven_day" ? "Weekly limit" : w.label
    const reset = resetText(w, now)
    const right = `${remaining}% left`
    const resetWidth = Math.max(0, W - right.length - 1)
    const gap = Math.max(1, W - Math.min(reset.length, resetWidth) - right.length)
    lines.push([{ t: heading, role: "heading" }])
    lines.push([
      { t: clip(reset, resetWidth), role: "muted" },
      { t: " ".repeat(gap), role: "muted" },
      { t: right, role: pctRole(used) },
    ])
    const b = bar(remaining, W)
    lines.push([
      { t: b.filled, role: "fill" },
      { t: b.empty, role: "empty" },
    ])
    lines.push([])
  }
  if (windows.length === 0) {
    lines.push([{ t: "No Claude usage data yet", role: "muted" }])
  }

  return lines.map((line) => fitLine(line, W))
}

function normKey(id: string | undefined) {
  return (id ?? "").split("/").pop()!.toLowerCase()
}

function sameModel(ref: any, model: any): boolean {
  if (!ref || !model) return false
  if (ref.providerID !== model.providerID) return false
  return ref.id === model.id || ref.id === model.modelID || normKey(ref.id) === normKey(model.id ?? model.modelID)
}

function sumTokens(t: any): number {
  if (!t) return 0
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
}

// Context window of the last assistant message plus the session total, read
// from the host's cached session data.
export function readSessionInfo(ctx: any, sessionID: string) {
  let msgs: any[] = []
  try {
    msgs = ctx.data.session.message.list(sessionID) ?? []
  } catch {
    msgs = []
  }
  let last: any = null
  for (const msg of msgs) if (msg?.type === "assistant" && msg?.tokens) last = msg

  let contextTokens = 0
  let contextPct: number | null = null
  if (last) {
    contextTokens = sumTokens(last.tokens)
    try {
      const session = ctx.data.session.get(sessionID)
      const models = ctx.data.location.model.list(session?.location) ?? []
      const info = models.find((x: any) => sameModel(last.model, x))
      if (info?.limit?.context) contextPct = Math.round((contextTokens / info.limit.context) * 100)
    } catch {
      contextPct = null
    }
  }

  let totalTokens = 0
  try {
    totalTokens = sumTokens(ctx.data.session.get(sessionID)?.tokens)
  } catch {
    totalTokens = 0
  }
  return { contextTokens, contextPct, totalTokens }
}

// Native TUI dialog (`ctx.ui.dialog.show`), the same presentation the built-in
// /btw answer uses: centered, host-owned frame and backdrop, size from the dialog API.
export function openClaudeUsage(ctx: any, sessionID: string): void {
  ctx.ui.dialog.show(() => <ClaudeUsageDialog context={ctx} sessionID={sessionID} />)
  // `show` resets the presentation, so `set` must come after it.
  ctx.ui.dialog.set({ size: "medium", centered: true })
}

export function ClaudeUsageDialog(props: { context: any; sessionID: string }) {
  const ctx = props.context
  const theme = ctx.theme
  // Theme tokens resolve to RGBA on 2.4 and to strings on older hosts; both are valid
  // colors for `fg`/`backgroundColor`. Paths below match the 2.4 theme schema.
  const textBase = pick(theme, "text.base", "#e6e6e6")
  const colors: Record<Role, any> = {
    title: textBase,
    heading: textBase,
    muted: pick(theme, "text.muted", "#8f8f8f"),
    text: textBase,
    // Near the limit the percentage shifts to the theme's soft accent step, then to
    // the theme error color. Both come from the active theme, not fixed hex values.
    warn: hueStep(theme, "interactive", 200) ?? pick(theme, "text.feedback.warning.base", "#e5c07b"),
    danger: pick(theme, "text.feedback.error.base", "#f38b8b"),
    fill: textBase,
    empty: grayStep(theme, 400) ?? "#474747",
  }
  const read = () => ({
    ...readClaudeUsage({ daily: false }),
    session: readSessionInfo(ctx, props.sessionID),
  })
  const [data, setData] = createSignal(read())
  const [now, setNow] = createSignal(Date.now())

  let seconds = 0
  const clock = setInterval(() => {
    setNow(Date.now())
    seconds += 1
    if (seconds % 15 === 0) {
      const next = read()
      if (!next.snapshot || !next.snapshot.error) setData(next)
    }
  }, 1000)
  onCleanup(() => clearInterval(clock))

  const [copied, setCopied] = createSignal(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(copyTimer))

  // Same clipboard path the built-in dialogs use (OSC 52), no external dependency.
  function copySummary(): void {
    const text = summaryText(data(), Date.now())
    try {
      process.stdout.write(`\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`)
    } catch {
      return
    }
    setCopied(true)
    clearTimeout(copyTimer)
    copyTimer = setTimeout(() => setCopied(false), 2000)
  }

  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [
      { bind: "escape", run: () => ctx.ui.dialog.clear() },
      { bind: "c", run: () => copySummary() },
    ],
  }))

  const lines = createMemo(() => buildLines(data(), now(), CONTENT_WIDTH))
  const title = createMemo(() => `Claude${data()?.plan ? ` ${data().plan}` : ""}`)
  const footer = createMemo(() => clip(footerText(data(), now()), CONTENT_WIDTH - 2))
  // Mirrors the built-in /btw dialog: the body block carries its own background and
  // bleeds to the frame edges, header/footer sit on the dialog surface, and the
  // footer holds the primary action with its key hint.
  const bodyBg = pick(theme, "background.raised.high", "#212121")
  const footerBg = pick(theme, "background.raised.base", "#151515")
  const success = pick(theme, "text.feedback.success.base", "#7fd18b")

  return (
    <box flexDirection="column" width="100%">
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
        <box onMouseUp={() => copySummary()}>
          <text fg={copied() ? success : colors.text}>{copied() ? "\u2713 copied" : "copy usage"}</text>
        </box>
        <text fg={colors.muted}> c</text>
      </box>
    </box>
  )
}
