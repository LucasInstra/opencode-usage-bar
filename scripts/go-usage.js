// OpenCode Go monthly plan helpers: monthly window from the reset timestamp and
// the linear projection to the end of the cycle. No network here.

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

// Same UTC day/time one calendar month earlier, clamped for short months.
function monthBefore(ms) {
  const d = new Date(ms)
  const target = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth() - 1,
      1,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  )
  const maxDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d.getUTCDate(), maxDay))
  return target.getTime()
}

// Length of the monthly billing cycle that ends at `resetsAt`.
export function monthWindowMs(resetsAt) {
  if (resetsAt === null || resetsAt === undefined || resetsAt === "") return null
  const end = Number(resetsAt)
  if (!Number.isFinite(end)) return null
  const span = end - monthBefore(end)
  return span > 0 ? span : null
}

// Linear projection of the monthly Go allowance from the official snapshot.
// `sampledAt` is when the official percentage was fetched; the elapsed part of
// the window uses that time, so a stale snapshot is not projected as cheaper.
export function forecastMonth(w, sampledAt, now = Date.now()) {
  if (!w || typeof w.percent !== "number" || !Number.isFinite(w.percent)) return null
  const resetsAt = w.resetsAt === null || w.resetsAt === undefined || w.resetsAt === "" ? NaN : Number(w.resetsAt)
  const windowMs = monthWindowMs(resetsAt)
  if (!windowMs || !Number.isFinite(resetsAt) || !Number.isFinite(sampledAt)) return null
  if (sampledAt >= resetsAt) return null
  const resetIn = resetsAt - now
  if (resetIn <= 0) return null
  if (w.percent >= 100) {
    return {
      kind: "full",
      projected: 100,
      resetIn,
      etaFull: 0,
      text: `Monthly limit reached, resets in ${shortDuration(resetIn)}`,
      tone: "alert",
    }
  }
  const startAt = resetsAt - windowMs
  const elapsed = Math.min(windowMs, Math.max(0, sampledAt - startAt))
  // Under ~4% of the month is too short a sample to extrapolate from.
  if (elapsed < windowMs * 0.04) {
    return {
      kind: "early",
      projected: null,
      resetIn,
      etaFull: null,
      text: "Too early in the month to estimate",
      tone: "muted",
    }
  }
  if (w.percent <= 0) return null
  const perMs = w.percent / elapsed
  const toReset = resetsAt - sampledAt
  const etaFull = (100 - w.percent) / perMs
  const projected = Math.round(w.percent * (windowMs / elapsed))
  if (etaFull >= toReset) {
    return {
      kind: "spare",
      projected,
      resetIn,
      etaFull,
      perMs,
      spare: 100 - projected,
      text: `On this pace, you'd finish the month at ~${projected}%`,
      tone: "plain",
    }
  }
  const spareMs = toReset - etaFull
  return {
    kind: "exhausts",
    projected,
    resetIn,
    etaFull,
    perMs,
    text: `On this pace, you'd use ~${projected}% for the month, running out ${shortDuration(spareMs)} before the reset`,
    tone: "accent",
  }
}
