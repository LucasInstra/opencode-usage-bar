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
  const rest = code
    .slice(close + 1)
    .replace(/^\s*:\s*[\w$<>\[\]| .]+\s*\{/, " {")
    // Local declarations keep their annotation (`const line: Line = []`), which
    // the parameter strip above does not reach.
    .replace(/\b(const|let|var)\s+([\w$]+)\s*:\s*[^=\n]+(?==)/g, "$1 $2 ")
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

// Rodapé do popup: modelo, idade do snapshot e, quando a última chamada veio
// depois dele, as duas idades (só algumas respostas trazem o rate limit).
const PANEL = readFileSync(join(here, "..", "claude-usage-panel.tsx"), "utf8")
const { footerText } = new Function(
  [
    stripTypes(extractFunction("ago", SCRIPTS)),
    stripTypes(extractFunction("capitalize", PANEL)),
    stripTypes(extractFunction("footerText", PANEL)),
    "return { footerText }",
  ].join("\n"),
)()
const T = 1_700_000_000_000
const withSnap = (extra = {}) => ({ snapshot: { time: T, model: "opus", windows: {} }, ...extra })

// Barra: a linha não pode ter segmento vazio (o renderer reserva uma célula e
// empurra a barra uma coluna para a direita, cortando a última).
const { barSegments } = new Function(
  [stripTypes(extractFunction("bar", PANEL)), stripTypes(extractFunction("barSegments", PANEL)), "return { barSegments }"].join(
    "\n",
  ),
)()

test("barra: 0% e 100% viram um segmento só, com a largura cheia", () => {
  for (const [pct, role] of [
    [0, "empty"],
    [100, "fill"],
  ]) {
    const line = barSegments(pct, 54)
    assert.equal(line.length, 1)
    assert.equal(line[0].role, role)
    assert.equal([...line[0].t].length, 54)
  }
})

test("barra: preenchimento parcial usa dois segmentos e fecha em 54", () => {
  const line = barSegments(34, 54)
  assert.deepEqual(
    line.map((s) => [s.role, [...s.t].length]),
    [
      ["fill", 18],
      ["empty", 36],
    ],
  )
})

test("rodapé: modelo e idade do snapshot", () => {
  assert.equal(footerText(withSnap(), T + 7_000), "Opus · 7s ago")
})

test("rodapé: chamada depois do snapshot mostra as duas idades", () => {
  const data = withSnap({ lastCall: { time: T + 43_000 } })
  assert.equal(footerText(data, T + 50_000), "Opus · call 7s · snap 50s")
})

test("rodapé: diferença de até 2s não repete a idade", () => {
  const data = withSnap({ lastCall: { time: T + 2_000 } })
  assert.equal(footerText(data, T + 10_000), "Opus · 10s ago")
})

test("rodapé: sem snapshot ou com erro do banco", () => {
  assert.equal(footerText({}, T), "no claude-agent snapshot yet")
  assert.equal(footerText({ snapshot: { error: "locked" } }, T), "local database error: locked")
})

// Limite estourado: o provider recusa o pedido com erro em vez de mandar as
// janelas, então o snapshot fica no 99%. O erro prova que a janela encheu.
const { limitWindowFromMessage, exhaustedSnapshot } = new Function(
  [
    stripTypes(extractFunction("limitWindowFromMessage", SCRIPTS)),
    stripTypes(extractFunction("exhaustedSnapshot", SCRIPTS)),
    "return { limitWindowFromMessage, exhaustedSnapshot }",
  ].join("\n"),
)()
const { applyClaudeLimit } = new Function(
  stripTypes(extractFunction("applyClaudeLimit")) + "\nreturn { applyClaudeLimit }",
)()

const limitMsg = (text) => ({ time: T, finish: "error", error: { type: "provider.unknown", message: text } })

test("limite: o texto do erro aponta a janela", () => {
  assert.equal(
    limitWindowFromMessage(limitMsg("You've hit your weekly limit · resets 1am (America/Sao_Paulo)")),
    "seven_day",
  )
  assert.equal(limitWindowFromMessage(limitMsg("You've hit your 5-hour limit · resets 8:10pm")), "five_hour")
  assert.equal(limitWindowFromMessage(limitMsg("You've hit your five-hour limit")), "five_hour")
  assert.equal(limitWindowFromMessage(limitMsg("You've hit your usage limit")), "any")
  assert.equal(limitWindowFromMessage(limitMsg("Step interrupted")), null)
  assert.equal(limitWindowFromMessage(null), null)
})

test("limite: erro sobe a janela cheia para 100 sem mexer no snapshot", () => {
  const snapshot = {
    time: T,
    windows: {
      five_hour: { utilization: 0.66, resetsAt: (T + 3_600_000) / 1000 },
      seven_day: { utilization: 0.99, resetsAt: (T + 86_400_000) / 1000 },
    },
  }
  const out = exhaustedSnapshot(snapshot, "seven_day", T)
  assert.equal(out.windows.seven_day.utilization, 1)
  assert.equal(out.windows.seven_day.status, "rejected")
  assert.equal(out.windows.five_hour.utilization, 0.66)
  assert.equal(snapshot.windows.seven_day.utilization, 0.99)
})

test("limite: bump vale até o reset e não inventa janela", () => {
  const snapshot = {
    time: T,
    windows: {
      five_hour: { utilization: 0.5, resetsAt: (T + 3_600_000) / 1000 },
      seven_day: { utilization: 0.99, resetsAt: (T + 86_400_000) / 1000 },
    },
  }
  assert.equal(exhaustedSnapshot(snapshot, "seven_day", T + 86_400_000).windows.seven_day.utilization, 0.99)
  assert.equal(exhaustedSnapshot(snapshot, "seven_day", T + 1_000).windows.seven_day.utilization, 1)
  assert.equal(exhaustedSnapshot(snapshot, "unknown_window", T), snapshot)
  assert.equal(exhaustedSnapshot({ error: "locked" }, "seven_day", T).error, "locked")
})

test("limite: texto genérico usa a janela mais cheia", () => {
  const snapshot = {
    time: T,
    windows: {
      five_hour: { utilization: 0.2, resetsAt: (T + 3_600_000) / 1000 },
      seven_day: { utilization: 0.99, resetsAt: (T + 86_400_000) / 1000 },
    },
  }
  const out = exhaustedSnapshot(snapshot, "any", T)
  assert.equal(out.windows.seven_day.utilization, 1)
  assert.equal(out.windows.five_hour.utilization, 0.2)
})

const usageWith = () => ({
  percent: 99,
  resetsAt: Date.now() + 86_400_000,
  window: "seven_day",
  observedAt: T,
  windows: [
    { name: "five_hour", percent: 66, resetsAt: Date.now() + 3_600_000, status: "allowed" },
    { name: "seven_day", percent: 99, resetsAt: Date.now() + 86_400_000, status: "allowed_warning" },
  ],
})

test("rodapé: recusa do plano sobe a janela para 100", () => {
  const out = applyClaudeLimit(usageWith(), { window: "seven_day", at: T + 1_000 })
  assert.equal(out.percent, 100)
  assert.equal(out.window, "seven_day")
  assert.equal(out.windows.find((w) => w.name === "seven_day").percent, 100)
  assert.equal(out.windows.find((w) => w.name === "five_hour").percent, 66)
})

test("rodapé: recusa antiga (snapshot mais novo) e reset passado não sobem", () => {
  const usage = usageWith()
  assert.equal(applyClaudeLimit(usage, { window: "seven_day", at: T - 60_000 }), usage)
  const expired = { ...usage, windows: usage.windows.map((w) => ({ ...w, resetsAt: Date.now() - 1 })) }
  assert.equal(applyClaudeLimit(expired, { window: "any", at: T + 1_000 }), expired)
  assert.equal(applyClaudeLimit(usage, null), usage)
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
