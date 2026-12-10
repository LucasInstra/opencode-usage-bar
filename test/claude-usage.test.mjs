// Testes da leitura do rate limit da assinatura Claude (provider claude-agent).
//   node --test test/claude-usage.test.mjs
//
// A função é extraída do tui.tsx real, então o teste quebra se o formato do
// message.native.rateLimit ou a escolha da janela mudar.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const here = dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(join(here, "..", "tui.tsx"), "utf8")
const SCRIPTS = readFileSync(join(here, "..", "scripts", "claude-usage.js"), "utf8")

function extractFunction(name, source = SOURCE) {
  const start = source.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `função ${name} não encontrada`)
  let depth = 0
  let i = source.indexOf("{", start)
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++
    else if (source[i] === "}") {
      depth--
      if (depth === 0) break
    }
  }
  return source.slice(start, i + 1)
}

// Remove anotações só na lista de parâmetros e no tipo de retorno. Um stripper
// amplo pelo arquivo comeria o `: null` de um ternário legítimo.
function stripTypes(code) {
  const open = code.indexOf("(")
  if (open < 0) return code
  let depth = 0
  let close = -1
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++
    else if (code[i] === ")") {
      depth--
      if (depth === 0) {
        close = i
        break
      }
    }
  }
  if (close < 0) return code
  const params = code.slice(open + 1, close).replace(/:\s*[^,)]+/g, "")
  const rest = code.slice(close + 1).replace(/^\s*:\s*[\w$<>\[\]| .]+\s*\{/, " {")
  return `${code.slice(0, open + 1)}${params})${rest}`
}

const { claudeUsageFromMessages, claudeWindowLabel, usageProvider } = new Function(
  [
    stripTypes(extractFunction("claudeUsageFromMessages")),
    stripTypes(extractFunction("claudeWindowLabel")),
    stripTypes(extractFunction("usageProvider")),
    "return { claudeUsageFromMessages, claudeWindowLabel, usageProvider }",
  ].join("\n"),
)()

const { forecastWindow } = new Function(
  [
    extractFunction("shortDuration", SCRIPTS),
    extractFunction("forecastWindow", SCRIPTS),
    "return { forecastWindow }",
  ].join("\n"),
)()

const msg = (time, rateLimit) => ({ type: "assistant", time, native: rateLimit ? { rateLimit } : undefined })

// Formato real capturado do banco desta máquina.
const realRateLimit = {
  status: "allowed",
  resetsAt: 1794604800,
  rateLimitType: "five_hour",
  overageStatus: "rejected",
  overageDisabledReason: "org_level_disabled",
  isUsingOverage: false,
  unifiedWindows: {
    five_hour: { utilization: 0.16, resetsAt: 1794604800, status: "allowed" },
    seven_day: { utilization: 0.01, resetsAt: 1795147200, status: "allowed" },
  },
}

test("sem rateLimit devolve null", () => {
  assert.equal(claudeUsageFromMessages([]), null)
  assert.equal(claudeUsageFromMessages([{ type: "assistant", time: 1 }]), null)
  assert.equal(claudeUsageFromMessages([msg(1, { unifiedWindows: {} })]), null)
})

test("usa o formato real e escolhe a janela mais cheia", () => {
  const u = claudeUsageFromMessages([msg(1000, realRateLimit)])
  assert.equal(u.percent, 16)
  assert.equal(u.window, "five_hour")
  assert.equal(u.resetsAt, 1794604800 * 1000)
  assert.equal(u.observedAt, 1000)
  assert.deepEqual(
    u.windows.map((w) => [w.name, w.percent]),
    [
      ["five_hour", 16],
      ["seven_day", 1],
    ],
  )
})

test("quando a janela semanal está mais cheia, ela vence", () => {
  const rl = {
    unifiedWindows: {
      five_hour: { utilization: 0.2, resetsAt: 10, status: "allowed" },
      seven_day: { utilization: 0.83, resetsAt: 20, status: "allowed_warning" },
    },
  }
  const u = claudeUsageFromMessages([msg(5, rl)])
  assert.equal(u.percent, 83)
  assert.equal(u.window, "seven_day")
  assert.equal(u.resetsAt, 20_000)
})

test("pega a mensagem mais recente, com time numérico ou objeto", () => {
  const old = msg(100, { unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: 1 } } })
  const recent = msg({ created: 900 }, { unifiedWindows: { five_hour: { utilization: 0.12, resetsAt: 2 } } })
  const u = claudeUsageFromMessages([recent, old])
  assert.equal(u.percent, 12)
  assert.equal(u.observedAt, 900)
})

test("ignora janela sem utilization válido e resetsAt inválido", () => {
  const rl = {
    unifiedWindows: {
      five_hour: { utilization: "0.5", resetsAt: 1 },
      seven_day: { utilization: 0.3, resetsAt: "nope" },
    },
  }
  const u = claudeUsageFromMessages([msg(1, rl)])
  assert.equal(u.percent, 30)
  assert.equal(u.resetsAt, null)
})

test("rótulos das janelas", () => {
  assert.equal(claudeWindowLabel("five_hour"), "5h")
  assert.equal(claudeWindowLabel("seven_day"), "7d")
  assert.equal(claudeWindowLabel("other"), "other")
})

// Quem manda no rodapé: modelo trocado depois da última resposta, resposta
// mais recente, ou o fallback (seleção do prompt / modelo da sessão).
const reply = (provider, extra = {}) => ({ type: "assistant", model: { providerID: provider }, ...extra })
const switched = (provider) => ({ type: "model-switched", model: { providerID: provider } })

test("provider: usa o modelo da última resposta", () => {
  assert.equal(usageProvider([reply("opencode-go"), reply("claude-agent")]), "claude-agent")
})

test("provider: troca depois da última resposta vence (ex.: apos /compact)", () => {
  const msgs = [reply("opencode-go"), switched("claude-agent")]
  assert.equal(usageProvider(msgs), "claude-agent")
})

test("provider: troca de volta vence a resposta antiga do Claude", () => {
  const msgs = [reply("claude-agent"), switched("opencode-go")]
  assert.equal(usageProvider(msgs), "opencode-go")
})

test("provider: resposta nova depois da troca volta a mandar", () => {
  const msgs = [switched("claude-agent"), reply("opencode-go")]
  assert.equal(usageProvider(msgs), "opencode-go")
})

test("provider: sem modelo nas mensagens usa o fallback", () => {
  assert.equal(usageProvider([], "claude-agent"), "claude-agent")
  assert.equal(usageProvider([{ type: "assistant" }, { type: "user" }], "opencode-go"), "opencode-go")
  assert.equal(usageProvider([reply("claude-agent")], null), "claude-agent")
})

// Estimativa sob a janela semanal (forecastWindow).
const DAY = 86_400_000
const NOW = 1_800_000_000_000

test("estimativa: no ritmo atual o limite acaba antes do reset", () => {
  // 5 dias de janela transcorridos, 2 dias para resetar, 75% usados.
  const w = { key: "seven_day", percent: 75, resetsAt: NOW + 2 * DAY }
  const f = forecastWindow(w, NOW, NOW)
  assert.equal(f.kind, "exhausts")
  assert.equal(f.text, "On this pace, you'd run out 8h before the reset")
  assert.equal(f.tone, "accent")
})

test("estimativa: sobra folga até o reset", () => {
  const w = { key: "seven_day", percent: 21, resetsAt: NOW + 4 * DAY }
  const f = forecastWindow(w, NOW, NOW)
  // 3 dias transcorridos: 21% -> 7%/dia, 4 dias restantes -> ~49%.
  assert.equal(f.kind, "spare")
  assert.equal(f.projected, 49)
  assert.equal(f.text, "On this pace, you'd finish the week at ~49%")
  assert.equal(f.tone, "plain")
})

test("estimativa: projeção perto do limite continua no tom neutro", () => {
  const w = { key: "seven_day", percent: 40, resetsAt: NOW + 4 * DAY }
  const f = forecastWindow(w, NOW, NOW)
  assert.equal(f.kind, "spare")
  assert.equal(f.projected, 93)
  assert.equal(f.tone, "plain")
})

test("estimativa: limite atingido e cedo demais na janela", () => {
  const full = forecastWindow({ key: "seven_day", percent: 100, resetsAt: NOW + 2 * DAY }, NOW, NOW)
  assert.equal(full.kind, "full")
  assert.equal(full.text, "Weekly limit reached, resets in 2d")
  assert.equal(full.tone, "alert")
  // Janela começou há uma hora: amostra curta demais.
  const early = forecastWindow({ key: "seven_day", percent: 3, resetsAt: NOW + 7 * DAY - 3_600_000 }, NOW, NOW)
  assert.equal(early.kind, "early")
  assert.equal(early.text, "Too early in the week to estimate")
  assert.equal(early.tone, "muted")
})

test("estimativa: sem uso, janela já resetada ou sem resetsAt devolve null", () => {
  assert.equal(forecastWindow({ key: "seven_day", percent: 0, resetsAt: NOW + DAY }, NOW, NOW), null)
  assert.equal(forecastWindow({ key: "seven_day", percent: 50, resetsAt: NOW - 1 }, NOW, NOW), null)
  assert.equal(forecastWindow({ key: "seven_day", percent: 50, resetsAt: null }, NOW, NOW), null)
  assert.equal(forecastWindow({ key: "seven_day", percent: 50 }, NOW, NOW), null)
})

test("estimativa usa o ritmo do snapshot, não do relógio atual", () => {
  // Janela com 4 dias transcorridos e 3 até o reset; o snapshot é de 2 dias atrás.
  const w = { key: "seven_day", percent: 40, resetsAt: NOW + 3 * DAY }
  const f = forecastWindow(w, NOW - 2 * DAY, NOW)
  // 40% em 2 dias = 20%/dia; restam 5 dias a partir do snapshot -> acaba em 3.
  assert.equal(f.kind, "exhausts")
  assert.equal(f.text, "On this pace, you'd run out 2d before the reset")
})

test("estimativa com o formato real do banco", () => {
  const snapshotTime = Date.parse("2026-12-08T03:08:47.191Z")
  const w = { key: "seven_day", percent: 76, resetsAt: Date.parse("2026-12-11T04:00:00Z") }
  const f = forecastWindow(w, snapshotTime, Date.parse("2026-12-08T04:00:00Z"))
  assert.equal(f.kind, "exhausts")
  assert.equal(f.tone, "accent")
  assert.equal(f.text, "On this pace, you'd run out 1d18h before the reset")
})
