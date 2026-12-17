/** @jsxImportSource @opentui/solid */
// Monthly OpenCode Go usage dialog: official percentage, reset countdown and
// the linear forecast to the end of the billing cycle. Opened by clicking the
// plan percentage in the footer.

import { createMemo, createSignal, For, onCleanup } from "solid-js"
import { ago } from "./scripts/claude-usage.js"
import { forecastMonth } from "./scripts/go-usage.js"
import {
  bar,
  clearSelection,
  clip,
  CONTENT_WIDTH,
  durationText,
  fitLine,
  MAX_WIDTH,
  MIN_WIDTH,
  pick,
  themeColors,
  type Line,
} from "./claude-usage-panel"

export type LastAnswerView = {
  cost: number
  estimated: boolean
  unknown: boolean
  steps: number
  model: string | null
  at: number | null
}

export type GoUsageView = {
  plan: string
  percent: number
  bias: number
  resetsAt: number | null
  sampledAt: number
  lastAnswer: LastAnswerView | null
}

function money(cost: number): string {
  if (!Number.isFinite(cost) || cost <= 0) return "$0.00"
  return cost < 1 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`
}

function lastAnswerText(la: LastAnswerView, now: number, width?: number): string {
  const cost = `${la.estimated ? "~" : ""}${money(la.cost)}${la.unknown ? "*" : ""}`
  const steps = `${la.steps} step${la.steps === 1 ? "" : "s"}`
  const pieces = [cost, steps]
  if (la.model) pieces.push(la.model)
  if (la.at !== null) pieces.push(`${ago(la.at, now)} ago`)
  let text = pieces.join(" · ")
  if (width && text.length > width && la.model) {
    pieces.splice(2, 1)
    text = pieces.join(" · ")
  }
  return width ? clip(text, width) : text
}

function resetLabel(resetsAt: number | null, now: number): string {
  if (resetsAt === null) return "Reset unknown"
  return resetsAt <= now
    ? `Reset ${durationText(now - resetsAt)} ago`
    : `Resets in ${durationText(resetsAt - now)}`
}

// Plain text for the footer's `copy usage` action.
export function goSummaryText(data: GoUsageView | null, now: number): string {
  if (!data) return "OpenCode Go\nNo official Go usage data yet"
  const bias = Number.isFinite(data.bias) ? data.bias : 0
  const shown = Math.max(0, data.percent + bias)
  const reset = resetLabel(data.resetsAt, now)
  const out = [`OpenCode ${data.plan}`, `Monthly limit: ${Math.round(shown)}% used · ${reset}`]
  if (data.resetsAt !== null) {
    const forecast = forecastMonth({ percent: shown, resetsAt: data.resetsAt }, data.sampledAt, now)
    if (forecast) out.push(forecast.text)
  }
  if (data.lastAnswer) out.push(`Last final answer: ${lastAnswerText(data.lastAnswer, now)}`)
  out.push(`Official API · ${ago(data.sampledAt, now)} ago`)
  return out.join("\n")
}

export function buildGoLines(
  data: GoUsageView | null,
  now: number,
  width = CONTENT_WIDTH,
): Line[] {
  const W = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(width)))
  const lines: Line[] = []
  if (!data) {
    lines.push([{ t: "No official Go usage data yet", role: "muted" }])
    return lines.map((line) => fitLine(line, W))
  }
  const bias = Number.isFinite(data.bias) ? data.bias : 0
  const shown = Math.max(0, data.percent + bias)
  const forecast =
    data.resetsAt !== null
      ? forecastMonth({ percent: shown, resetsAt: data.resetsAt }, data.sampledAt, now)
      : null
  const right = `${Math.round(shown)}% used`
  const reset = resetLabel(data.resetsAt, now)
  const resetWidth = Math.max(0, W - right.length - 1)
  const gap = Math.max(1, W - Math.min(reset.length, resetWidth) - right.length)

  lines.push([{ t: "Monthly limit", role: "heading" }])
  lines.push([
    { t: clip(reset, resetWidth), role: "muted" },
    { t: " ".repeat(gap), role: "muted" },
    // Same tone as the forecast line, matching the weekly Claude window.
    { t: right, role: forecast ? forecast.tone : "text" },
  ])
  const b = bar(Math.max(0, Math.min(100, Math.round(shown))), W)
  lines.push([
    { t: b.filled, role: "fill" },
    { t: b.empty, role: "empty" },
  ])
  if (forecast) {
    lines.push([])
    lines.push([{ t: forecast.text, role: forecast.tone }])
  }
  if (data.lastAnswer) {
    lines.push([])
    lines.push([{ t: "Last final answer", role: "heading" }])
    lines.push([{ t: lastAnswerText(data.lastAnswer, now, W), role: "muted" }])
  }
  return lines.map((line) => fitLine(line, W))
}

export function openGoUsage(ctx: any, read: () => GoUsageView | null, initial: GoUsageView): void {
  ctx.ui.dialog.show(() => <GoUsageDialog context={ctx} read={read} initial={initial} />)
  // `show` resets the presentation, so `set` must come after it.
  ctx.ui.dialog.set({ size: "medium", centered: true })
  clearSelection(ctx)
}

export function GoUsageDialog(props: {
  context: any
  read: () => GoUsageView | null
  initial: GoUsageView
}) {
  const ctx = props.context
  const theme = ctx.theme
  const colors = themeColors(theme)
  const [data, setData] = createSignal<GoUsageView | null>(props.initial)
  const [now, setNow] = createSignal(Date.now())

  // One tick per second keeps the reset countdown live and picks up new
  // official snapshots fetched by the footer while the dialog is open.
  const clock = setInterval(() => {
    setNow(Date.now())
    const next = props.read()
    if (next) setData(next)
  }, 1000)
  onCleanup(() => clearInterval(clock))

  const [copied, setCopied] = createSignal(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(copyTimer))

  function copySummary(): void {
    const text = goSummaryText(data(), Date.now())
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

  const lines = createMemo(() => buildGoLines(data(), now(), CONTENT_WIDTH))
  const title = createMemo(() => `OpenCode ${data()?.plan ?? props.initial.plan}`)
  const footer = createMemo(() => {
    const d = data()
    if (!d) return "no official data"
    return clip(`Official API · ${ago(d.sampledAt, now())} ago`, CONTENT_WIDTH - 16)
  })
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
        <box onMouseUp={() => copySummary()}>
          <text fg={copied() ? success : colors.text}>{copied() ? "\u2713 copied" : "copy usage"}</text>
        </box>
        <text fg={colors.muted}> c</text>
      </box>
    </box>
  )
}
