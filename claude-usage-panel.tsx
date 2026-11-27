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

const ORANGE = "#d97757"
const ORANGE_SOFT = "#e8a087"
const ORANGE_DIM = "#5c4038"

export const MIN_WIDTH = 60
export const MAX_WIDTH = 76
export const CONTENT_WIDTH = 68

// Color roles; the component maps them to theme colors.
export type Role = "title" | "heading" | "muted" | "text" | "accent" | "warn" | "danger" | "fill" | "empty" | "close"
export type Segment = { t: string; role: Role }
export type Line = Segment[]

function pick(theme: any, path: string, fallback: string): string {
  try {
    let cur = theme
    for (const key of path.split(".")) cur = cur?.[key]
    return typeof cur === "string" ? cur : fallback
  } catch {
    return fallback
  }
}

const pad2 = (n: number) => String(n).padStart(2, "0")
const hhmm = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

// "today 14:50", "tomorrow 09:00", "Wed 10:00" (within a week) or "03/12 10:00".
export function shortWhen(ms: number, now: number): string {
  const d = new Date(ms)
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / 86_400_000)
  if (days === 0) return `today ${hhmm(d)}`
  if (days === 1) return `tomorrow ${hhmm(d)}`
  if (days > 1 && days < 7)
    return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${hhmm(d)}`
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${hhmm(d)}`
}

// Remaining time without the "em " prefix: "34min", "4h34", "2d03".
export function shortLeft(ms: number, now: number): string {
  const s = Math.round((ms - now) / 1000)
  if (s <= 0) return "0min"
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}min`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h${pad2(m % 60)}`
  return `${Math.floor(h / 24)}d${pad2(h % 24)}`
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
  return "accent"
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
export function footerText(data: any, now: number): string {
  const snapshot = data?.snapshot
  if (!snapshot) return "no claude-agent snapshot yet"
  if (snapshot.error) return `local database error: ${snapshot.error}`
  return `${snapshot.model ?? "model?"} · ${ago(snapshot.time, now)} ago`
}

// Builds the body lines of the popup. Pure: the mock in the validation uses it too.
export function buildLines(data: any, now: number, width = 60): Line[] {
  const W = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)))
  const lines: Line[] = []

  const snapshot = data?.snapshot
  const windows = snapshot && !snapshot.error ? computeWindows(snapshot, now) : []
  const barWidth = Math.max(10, W - 12)
  for (const w of windows) {
    const value = Math.max(0, Math.min(100, Math.round(w.percent)))
    const b = bar(value, barWidth)
    const heading = w.key === "five_hour" ? "Current session" : w.key === "seven_day" ? "Current week" : w.label
    const pct = `${value}% used`
    const reset =
      w.resetsAt === null
        ? ""
        : w.reset
          ? `Reset ${ago(w.resetsAt, now)} ago`
          : `Resets ${shortWhen(w.resetsAt, now)} · in ${shortLeft(w.resetsAt, now)}`
    lines.push([{ t: heading, role: "heading" }])
    lines.push([
      { t: b.filled, role: pctRole(value) },
      { t: b.empty, role: "empty" },
      { t: `  ${clip(pct, 10).padStart(10)}`, role: pctRole(value) },
    ])
    if (reset) lines.push([{ t: `  ${clip(reset, W - 2)}`, role: "muted" }])
    lines.push([])
  }
  if (windows.length === 0) {
    lines.push([{ t: "No Claude usage data yet", role: "muted" }])
    lines.push([])
  }

  const session = data?.session
  if (session && session.contextTokens > 0) {
    const pct = session.contextPct
    const shown = pct === null || pct === undefined ? "?" : `${Math.max(0, Math.min(999, Math.round(pct)))}%`
    const tokens = `${fmtTokens(session.contextTokens)} · ${fmtTokens(session.totalTokens ?? 0)} tokens`
    const b = bar(pct ?? 0, 10)
    lines.push([
      { t: "  Context  ", role: "heading" },
      { t: b.filled, role: pctRole(pct ?? 0) },
      { t: b.empty, role: "empty" },
      { t: `  ${`${shown} used`.padStart(10)}  `, role: "muted" },
      { t: clip(tokens, 22), role: "text" },
    ])
  } else {
    lines.push([{ t: "  Context  no messages in this session", role: "muted" }])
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

type OverlayState = { sessionID: string } | null
const [overlayState, setOverlayState] = createSignal<OverlayState>(null)

export function claudeUsageState(): OverlayState {
  return overlayState()
}

export function openClaudeUsage(_ctx: any, sessionID: string): void {
  setOverlayState({ sessionID })
}

export function closeClaudeUsage(): void {
  setOverlayState(null)
}

// Floating popup modelled after opencode-mini-session: an `app` slot with an
// absolute full-screen container, a dimmed backdrop and a centered panel. The
// host dialog sizes vary too much and can take the whole session area, so the
// overlay owns its own box and never stretches.
export function ClaudeUsageOverlay(props: { context: any; sessionID: string; onClose: () => void }) {
  const ctx = props.context
  const theme = ctx.theme
  const colors: Record<Role, string> = {
    title: ORANGE_SOFT,
    heading: pick(theme, "text.default", pick(theme, "text.primary", "#d0d0d0")),
    muted: pick(theme, "text.muted", "#8f8f8f"),
    text: pick(theme, "text.default", pick(theme, "text.primary", "#d0d0d0")),
    accent: ORANGE,
    warn: "#e5b567",
    danger: pick(theme, "error", "#f38b8b"),
    fill: ORANGE_SOFT,
    empty: ORANGE_DIM,
    close: pick(theme, "error", "#f38b8b"),
  }
  const panelBg = pick(
    theme,
    "background.surface.overlay",
    pick(theme, "background.raised.base", pick(theme, "background.base", "#1e1e1e")),
  )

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

  ctx.keymap.layer(() => ({
    mode: "global",
    commands: [{ bind: "escape", run: () => props.onClose() }],
  }))

  const screenW = Math.max(48, Number(ctx.renderer?.width ?? 100))
  const screenH = Math.max(12, Number(ctx.renderer?.height ?? 30))
  const panelW = Math.min(CONTENT_WIDTH + 4, screenW - 4)
  const panelH = Math.min(16, screenH - 4)
  const lines = createMemo(() => buildLines(data(), now(), CONTENT_WIDTH))
  const title = createMemo(() => `Claude${data()?.plan ? ` ${data().plan}` : ""}`)
  const footer = createMemo(() => clip(footerText(data(), now()), CONTENT_WIDTH - 2))
  const headerBg = pick(theme, "background.raised.base", "#2a2a2a")
  const footerBg = pick(theme, "background.surface.offset", pick(theme, "background.raised.base", "#242424"))

  return (
    <box
      position="absolute"
      top={0}
      left={0}
      width={screenW}
      height={screenH}
      justifyContent="center"
      alignItems="center"
    >
      <box
        position="absolute"
        top={0}
        left={0}
        width={screenW}
        height={screenH}
        backgroundColor="#000000"
        opacity={0.65}
      />
      <box width={panelW} height={panelH} flexDirection="column" backgroundColor={panelBg}>
        <box
          height={3}
          width={panelW}
          flexDirection="row"
          alignItems="center"
          backgroundColor={headerBg}
          paddingLeft={2}
          paddingRight={2}
        >
          <text fg={colors.title}><b>{title()}</b></text>
          <box flexGrow={1} />
          <box onMouseUp={() => props.onClose()}>
            <text fg={colors.close}>x</text>
          </box>
          <text fg={colors.muted}> esc</text>
        </box>
        <box
          flexDirection="column"
          flexGrow={1}
          paddingTop={1}
          paddingBottom={1}
          paddingLeft={2}
          paddingRight={2}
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
          height={2}
          width={panelW}
          flexDirection="row"
          alignItems="center"
          backgroundColor={footerBg}
          paddingLeft={2}
          paddingRight={2}
        >
          <text fg={colors.text}>{footer()}</text>
        </box>
      </box>
    </box>
  )
}
