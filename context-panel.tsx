/** @jsxImportSource @opentui/solid */
// Small balloon above the footer "!" context warning: two aligned lines
// telling when to compact and when to hand off. Rendered from the `app` slot
// with absolute position next to the "!", because the plugin API has no
// anchored popover.
//
// Closing: a transparent full-screen layer sits right under the balloon while
// it is open. Mouse events reach renderables, not raw input handlers, so the
// layer is what sees the pointer: moving it outside the hover zone, clicking
// or scrolling anywhere outside the balloon closes it. Keys close it through a
// raw input handler, which does receive key sequences.

import { createSignal, onCleanup, Show } from "solid-js"
import { pick, themeColors } from "./claude-usage-panel"

// Labels padded to the same width so both commands start in the same column.
const TIP_ROWS: Array<[string, string]> = [
  ["Same task", "/compact"],
  ["New task", "/handoff"],
]
const TIP_LABEL = Math.max(...TIP_ROWS.map(([label]) => label.length))
export const TIP = TIP_ROWS.map(([label, cmd]) => `${label.padEnd(TIP_LABEL)}  ${cmd}`)

// Rounded border plus one column of padding on each side.
const PAD_X = 1
const WIDTH = Math.max(...TIP.map((t) => t.length)) + PAD_X * 2 + 2
const HEIGHT = TIP.length + 2
const AUTO_CLOSE_MS = 6000
// Invisible margin around the balloon for the mouse-leave close, in cells.
const HOVER_MARGIN_X = 3
const HOVER_MARGIN_Y = 1

const [anchor, setAnchor] = createSignal<{ x: number; y: number; sessionID: string } | null>(null)
let closeTimer: ReturnType<typeof setTimeout> | undefined
let renderer: any = null

// Balloon rectangle in 0-based screen cells.
function rect(a: { x: number; y: number }) {
  return { left: Math.max(0, a.x - WIDTH), top: Math.max(0, a.y - HEIGHT) }
}

// Hover zone: the balloon plus the margin, reaching down to the "!" row so
// the way from the "!" up to the balloon does not close it.
function inZone(a: { x: number; y: number }, x: number, y: number): boolean {
  const r = rect(a)
  return (
    x >= r.left - HOVER_MARGIN_X &&
    x < r.left + WIDTH + HOVER_MARGIN_X &&
    y >= r.top - HOVER_MARGIN_Y &&
    y <= a.y
  )
}

// Any key closes the balloon. Mouse sequences do not arrive here. Never
// consumes input, so the key still does what it normally does.
function onKey(_sequence: string): boolean {
  if (anchor()) closeContextTip()
  return false
}

// Called by the footer when its session changes.
export function closeContextTipUnless(sessionID: string): void {
  const a = anchor()
  if (a && a.sessionID !== sessionID) closeContextTip()
}

export function closeContextTip(): void {
  clearTimeout(closeTimer)
  setAnchor(null)
  try {
    renderer?.removeInputHandler?.(onKey)
  } catch {
    // older renderer without input handlers: esc and the timer still close it
  }
}

// Toggles the balloon. `x` is the screen column where its right edge ends,
// `y` the screen row it sits above (both in terminal cells). The balloon belongs
// to `sessionID` and closes when another session is shown.
export function toggleContextTip(x: number, y: number, sessionID: string, r?: any): void {
  if (anchor()) return closeContextTip()
  setAnchor({ x, y, sessionID })
  renderer = r ?? renderer
  try {
    renderer?.prependInputHandler?.(onKey)
  } catch {
    // see closeContextTip
  }
  clearTimeout(closeTimer)
  closeTimer = setTimeout(closeContextTip, AUTO_CLOSE_MS)
}

export function ContextTip(props: { context: any }) {
  const ctx = props.context
  const theme = ctx.theme
  const colors = themeColors(theme)
  const bg = pick(theme, "background.raised.high", "#212121")
  // Theme border color (orange in orng); the footer "!" uses the same color.
  const border = pick(theme, "border.base", colors.muted)
  onCleanup(() => clearTimeout(closeTimer))
  // Belt and braces: hide when the routed session is not the one it opened in.
  const visible = () => {
    const a = anchor()
    if (!a) return null
    let route: any = null
    try {
      route = ctx.ui.router.current()
    } catch {
      return a
    }
    return route?.type === "session" && route.sessionID !== a.sessionID ? null : a
  }

  return (
    <Show when={visible()}>
      {(a) => {
        ctx.keymap.layer(() => ({
          mode: "global",
          commands: [{ bind: "escape", run: () => closeContextTip() }],
        }))
        // Right edge at the end of the number, bottom edge on the row above it.
        const { left, top } = rect(a())
        const stop = (e: any) => e?.stopPropagation?.()
        return (
          <>
            {/* Transparent catcher under the balloon. A click or scroll on it is
                outside the balloon; it is swallowed, and the next one works as usual. */}
            <box
              position="absolute"
              left={0}
              top={0}
              width="100%"
              height="100%"
              zIndex={999}
              onMouseMove={(e: any) => {
                if (!inZone(a(), Number(e?.x ?? -1), Number(e?.y ?? -1))) closeContextTip()
              }}
              onMouseDown={(e: any) => {
                stop(e)
                closeContextTip()
              }}
              onMouseScroll={(e: any) => {
                stop(e)
                closeContextTip()
              }}
            />
            <box
              position="absolute"
              left={left}
              top={top}
              width={WIDTH}
              height={HEIGHT}
              zIndex={1000}
              border
              borderStyle="rounded"
              borderColor={border}
              backgroundColor={bg}
              paddingLeft={PAD_X}
              paddingRight={PAD_X}
              flexDirection="column"
              onMouseUp={(e: any) => {
                stop(e)
                closeContextTip()
              }}
            >
              {TIP_ROWS.map(([label, cmd]) => (
                <box flexDirection="row" height={1} flexShrink={0}>
                  <text fg={colors.muted} flexShrink={0}>{label.padEnd(TIP_LABEL + 2)}</text>
                  <text fg={colors.text} flexShrink={0}><b>{cmd}</b></text>
                </box>
              ))}
            </box>
          </>
        )
      }}
    </Show>
  )
}
