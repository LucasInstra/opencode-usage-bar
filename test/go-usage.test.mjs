// Testes da previsão mensal do plano Go (scripts/go-usage.js).
//   node --test test/go-usage.test.mjs

import { test } from "node:test"
import assert from "node:assert/strict"
import { forecastMonth, monthWindowMs, shortDuration } from "../scripts/go-usage.js"

const DAY = 86_400_000
const RESETS = Date.UTC(2027, 0, 14, 17, 6, 18)
const START = RESETS - 31 * DAY

test("janela mensal usa o mês de calendário anterior ao reset", () => {
  assert.equal(monthWindowMs(RESETS), 31 * DAY)
  // Fev/2027 tem 28 dias.
  assert.equal(monthWindowMs(Date.UTC(2027, 2, 14, 17, 6, 18)), 28 * DAY)
  assert.equal(monthWindowMs(null), null)
  assert.equal(monthWindowMs(Number.NaN), null)
})

test("previsão: sobra folga até o reset", () => {
  const at = START + 10 * DAY
  const f = forecastMonth({ percent: 20, resetsAt: RESETS }, at, at)
  assert.equal(f.kind, "spare")
  assert.equal(f.projected, 62)
  assert.equal(f.text, "On this pace, you'd finish the month at ~62%")
  assert.equal(f.tone, "plain")
})

test("previsão: no ritmo atual o limite acaba antes do reset", () => {
  const at = START + 10 * DAY
  const f = forecastMonth({ percent: 50, resetsAt: RESETS }, at, at)
  assert.equal(f.kind, "exhausts")
  assert.equal(f.projected, 155)
  assert.equal(f.text, "On this pace, you'd use ~155% for the month, running out 11d before the reset")
  assert.equal(f.tone, "accent")
})

test("previsão: cedo demais, limite atingido e sem dados", () => {
  const early = forecastMonth({ percent: 5, resetsAt: RESETS }, START + DAY, START + DAY)
  assert.equal(early.kind, "early")
  assert.equal(early.text, "Too early in the month to estimate")
  assert.equal(early.tone, "muted")

  const full = forecastMonth({ percent: 100, resetsAt: RESETS }, START + 10 * DAY, START + 10 * DAY)
  assert.equal(full.kind, "full")
  assert.equal(full.text, "Monthly limit reached, resets in 21d")
  assert.equal(full.tone, "alert")

  assert.equal(forecastMonth({ percent: 0, resetsAt: RESETS }, START + 10 * DAY, START + 10 * DAY), null)
  assert.equal(forecastMonth({ percent: 50, resetsAt: RESETS }, RESETS + 1, RESETS + 1), null)
  assert.equal(forecastMonth({ percent: 50, resetsAt: null }, START + 10 * DAY, START + 10 * DAY), null)
})

test("previsão usa o momento do snapshot, não o relógio atual", () => {
  const sampled = START + 2 * DAY
  const now = sampled + 5 * DAY
  const f = forecastMonth({ percent: 20, resetsAt: RESETS }, sampled, now)
  // 20% em 2 dias = 10%/dia; usaria ~310% no mês e acabaria em 8 dias, 21 dias antes do reset.
  assert.equal(f.kind, "exhausts")
  assert.equal(
    f.text,
    "On this pace, you'd use ~310% for the month, running out 21d before the reset",
  )
})

test("shortDuration cobre dias, horas, minutos e segundos", () => {
  assert.equal(shortDuration(2 * DAY + 3 * 3_600_000), "2d3h")
  assert.equal(shortDuration(5 * 3_600_000 + 10 * 60_000), "5h10m")
  assert.equal(shortDuration(42 * 60_000), "42m")
  assert.equal(shortDuration(18_000), "18s")
})
