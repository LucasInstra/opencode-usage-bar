#!/usr/bin/env bun
// Claude subscription usage from the newest snapshot the host stored on a
// claude-agent response (message.native.rateLimit.unifiedWindows), plus a daily
// count of claude-agent responses. The CLI is read-only: no network and no
// credentials. readClaudeUsage() also reads the plan name from
// ~/.claude/.credentials.json (never the token).

import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const DB_PATH =
  process.env.OPENCODE_DB ?? join(homedir(), ".local", "share", "opencode", "opencode.db")

export const CREDENTIALS_PATH = join(homedir(), ".claude", ".credentials.json")

export const WINDOWS = [
  { key: "five_hour", label: "5h" },
  { key: "seven_day", label: "7d" },
]

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"]

export function fmt(ms) {
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, "0")
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}min`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h${String(m % 60).padStart(2, "0")}`
  const d = Math.floor(h / 24)
  return `${d}d${String(h % 24).padStart(2, "0")}`
}

export function until(ms, now = Date.now()) {
  const s = Math.round((ms - now) / 1000)
  if (s <= 0) return `há ${ago(ms, now)}`
  if (s < 60) return `em ${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `em ${m}min`
  const h = Math.floor(m / 60)
  if (h < 24) return `em ${h}h${String(m % 60).padStart(2, "0")}`
  const d = Math.floor(h / 24)
  return `em ${d}d${String(h % 24).padStart(2, "0")}`
}

export function readPlanName() {
  try {
    const raw = JSON.parse(readFileSync(CREDENTIALS_PATH, "utf8"))
    const plan = raw?.claudeAiOauth?.subscriptionType
    if (typeof plan !== "string" || !plan.trim()) return null
    return plan.trim().charAt(0).toUpperCase() + plan.trim().slice(1)
  } catch {
    return null
  }
}

export function readLatestSnapshot(path = DB_PATH) {
  let db
  try {
    db = new Database(path, { readonly: true })
    const row = db
      .query(
        `select session_id, time_created, data
         from session_message
         where type = 'assistant'
           and json_extract(data, '$.native.rateLimit.unifiedWindows') is not null
         order by time_created desc
         limit 1`,
      )
      .get()
    if (!row) return null
    const data = JSON.parse(row.data)
    const rl = data?.native?.rateLimit
    return {
      sessionID: row.session_id,
      time: row.time_created,
      model: data?.model?.id ?? null,
      provider: data?.model?.providerID ?? null,
      status: rl?.status ?? null,
      windows: rl?.unifiedWindows ?? {},
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

// Newest claude-agent response, whether or not it carried the rate limit
// payload. A call that returns no headers still happened (and still burned the
// plan), so the popup shows it apart from the snapshot time.
export function readLastCall(path = DB_PATH) {
  let db
  try {
    db = new Database(path, { readonly: true })
    const row = db
      .query(
        `select session_id, time_created, data
         from session_message
         where type = 'assistant'
           and json_extract(data, '$.model.providerID') = 'claude-agent'
         order by time_created desc
         limit 1`,
      )
      .get()
    if (!row) return null
    const data = JSON.parse(row.data)
    return {
      sessionID: row.session_id,
      time: row.time_created,
      model: data?.model?.id ?? null,
      finish: data?.finish ?? null,
      error: data?.error?.message ?? null,
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

// The provider refuses a request once the plan is spent and answers with an
// error instead of a snapshot: "You've hit your weekly limit · resets 1am" or
// "You've hit your 5-hour limit · resets 8:10pm". Maps that text to the window
// it closes, or "any" when the message does not name one.
export function limitWindowFromMessage(message) {
  const error = message?.error
  const text = typeof error === "string" ? error : error?.message
  if (typeof text !== "string" || !text) return null
  if (/weekly limit/i.test(text)) return "seven_day"
  if (/(5|five)[- ]hour limit/i.test(text)) return "five_hour"
  if (/hit your (usage )?limit/i.test(text)) return "any"
  return null
}

// A refused request proves the window is full even when the newest snapshot
// still reports 99%. Returns a copy with that window at 100% used; the original
// object is left alone and the bump expires by itself after the reset.
export function exhaustedSnapshot(snapshot, key, now = Date.now()) {
  if (!snapshot || snapshot.error || !key) return snapshot
  const windows = snapshot.windows ?? {}
  let target = key
  if (target === "any") {
    target = null
    let top = -1
    for (const [name, win] of Object.entries(windows)) {
      const used = Number(win?.utilization)
      if (Number.isFinite(used) && used > top) {
        top = used
        target = name
      }
    }
  }
  const win = target ? windows[target] : null
  if (!win || typeof win.utilization !== "number" || win.utilization >= 1) return snapshot
  const rawReset = Number(win.resetsAt)
  const resetsAt = Number.isFinite(rawReset) ? (rawReset < 1e12 ? rawReset * 1000 : rawReset) : null
  if (resetsAt !== null && now >= resetsAt) return snapshot
  return { ...snapshot, windows: { ...windows, [target]: { ...win, utilization: 1, status: "rejected" } } }
}

export function readDailyUsage(days = 7, path = DB_PATH) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const rows = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today)
    d.setDate(today.getDate() - i)
    rows.push({
      key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`,
      label: `${WEEKDAYS[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}`,
      count: 0,
      tokens: 0,
    })
  }
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const start = new Date(today)
  start.setDate(today.getDate() - (days - 1))
  start.setHours(0, 0, 0, 0)

  let db
  try {
    db = new Database(path, { readonly: true })
    const messages = db
      .query(
        `select time_created, data
         from session_message
         where type = 'assistant'
           and time_created >= ?
           and json_extract(data, '$.model.providerID') = 'claude-agent'
         order by time_created asc`,
      )
      .all(start.getTime())
    for (const msg of messages) {
      const d = new Date(msg.time_created)
      const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
      const bucket = byKey.get(key)
      if (!bucket) continue
      const data = JSON.parse(msg.data)
      const t = data?.tokens ?? {}
      bucket.count += 1
      bucket.tokens +=
        (t.input ?? 0) +
        (t.output ?? 0) +
        (t.reasoning ?? 0) +
        ((t.cache?.read ?? 0) + (t.cache?.write ?? 0))
    }
    return rows
  } catch {
    return rows
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

export function computeWindows(snapshot, now = Date.now()) {
  const out = []
  for (const w of WINDOWS) {
    const win = snapshot?.windows?.[w.key]
    if (!win || typeof win.utilization !== "number") continue
    const rawReset = Number(win.resetsAt)
    const resetsAt = Number.isFinite(rawReset) ? (rawReset < 1e12 ? rawReset * 1000 : rawReset) : null
    const reset = resetsAt !== null && now >= resetsAt
    out.push({
      key: w.key,
      label: w.label,
      percent: reset ? 0 : Math.round(win.utilization * 100),
      resetsAt,
      reset,
      status: typeof win.status === "string" ? win.status : null,
    })
  }
  return out
}

// Compact duration for the forecast line: "2d3h", "5h10m", "42m", "18s".
export function shortDuration(ms) {
  const total = Math.max(0, Math.round(Math.abs(ms) / 1000))
  const d = Math.floor(total / 86400)
  const h = Math.floor((total % 86400) / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (d > 0) return `${d}d${h > 0 ? `${h}h` : ""}`
  if (h > 0) return `${h}h${m > 0 ? `${m}m` : ""}`
  if (m > 0) return `${m}m`
  return `${total}s`
}

// Linear projection of a plan window from the usage already observed. The pace
// uses the part of the window that had elapsed when the snapshot was taken, not
// now, so a stale snapshot is not projected as cheaper than it really was.
// Returns null when there is nothing worth saying (no usage yet, window already
// reset, or a snapshot from a closed window). `kind` is one of "exhausts",
// "spare", "full" or "early"; `tone` is the theme role for the line:
//   exhausts -> "accent" (orange), spare -> "plain" (white),
//   full -> "alert" (red), early -> "muted" (gray).
export function forecastWindow(w, snapshotTime, now = Date.now()) {
  if (!w || typeof w.percent !== "number" || !Number.isFinite(w.percent)) return null
  const windowMs = w.key === "five_hour" ? 5 * 3_600_000 : w.key === "seven_day" ? 7 * 86_400_000 : null
  if (!windowMs) return null
  const resetsAt = Number(w.resetsAt)
  if (!Number.isFinite(resetsAt) || !Number.isFinite(snapshotTime)) return null
  if (snapshotTime >= resetsAt) return null
  const resetIn = resetsAt - now
  if (resetIn <= 0) return null
  if (w.percent >= 100) {
    return {
      kind: "full",
      projected: 100,
      resetIn,
      etaFull: 0,
      text: `Weekly limit reached, resets in ${shortDuration(resetIn)}`,
      tone: "alert",
    }
  }
  const elapsed = Math.min(windowMs, Math.max(0, snapshotTime - (resetsAt - windowMs)))
  // Under ~4% of the window the sample is too short to extrapolate from.
  if (elapsed < windowMs * 0.04) {
    return {
      kind: "early",
      projected: null,
      resetIn,
      etaFull: null,
      text: "Too early in the week to estimate",
      tone: "muted",
    }
  }
  if (w.percent <= 0) return null
  const perMs = w.percent / elapsed
  const toReset = resetsAt - snapshotTime
  const etaFull = (100 - w.percent) / perMs
  const projected = Math.round(w.percent * (windowMs / elapsed))
  if (etaFull >= toReset) {
    const spare = 100 - projected
    return {
      kind: "spare",
      projected,
      resetIn,
      etaFull,
      spare,
      text: `On this pace, you'd finish the week at ~${projected}%`,
      tone: "plain",
    }
  }
  const spareMs = toReset - etaFull
  return {
    kind: "exhausts",
    projected,
    resetIn,
    etaFull,
    text: `On this pace, you'd run out ${shortDuration(spareMs)} before the reset`,
    tone: "accent",
  }
}

export function readClaudeUsage(options = {}) {
  const { days = 7, daily = true } = options
  const raw = readLatestSnapshot()
  const lastCall = raw && !raw.error ? readLastCall() : null
  const limitWindow = limitWindowFromMessage(lastCall)
  const snapshot = exhaustedSnapshot(raw, limitWindow)
  return {
    snapshot,
    lastCall,
    limit: limitWindow && lastCall?.time ? { window: limitWindow, at: lastCall.time } : null,
    windows: snapshot && !snapshot.error ? computeWindows(snapshot) : [],
    daily: daily ? readDailyUsage(days) : [],
    plan: readPlanName(),
    now: Date.now(),
  }
}

if (import.meta.main) {
  const snapshot = readLatestSnapshot()

  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(snapshot, null, 2))
    process.exit(0)
  }

  if (!snapshot) {
    console.log(
      "Nenhum uso do Claude registrado no banco local (nenhuma resposta do provider claude-agent).",
    )
    process.exit(0)
  }

  if (snapshot.error) {
    console.log(`Não consegui ler o banco local do opencode: ${snapshot.error}`)
    process.exit(1)
  }

  const windows = computeWindows(snapshot)
  if (windows.length === 0) {
    console.log("O último snapshot do Claude não trouxe as janelas 5h/7d.")
    process.exit(0)
  }

  const parts = windows.map((w) => {
    let text = `${w.label}: ${w.percent}%`
    if (w.resetsAt !== null)
      text += w.reset
        ? ` (renovou há ${ago(w.resetsAt)})`
        : ` (reseta ${fmt(w.resetsAt)}, ${until(w.resetsAt)})`
    return text
  })

  const model = snapshot.model ? `${snapshot.model}` : "modelo desconhecido"
  console.log(`Claude (último snapshot): ${parts.join("  |  ")}`)
  console.log(
    `Snapshot: ${fmt(snapshot.time)} (${ago(snapshot.time)} atrás), ${model}, sessão ${snapshot.sessionID}`,
  )
}
