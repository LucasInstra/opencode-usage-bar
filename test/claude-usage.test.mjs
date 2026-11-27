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

function extractFunction(name) {
  const start = SOURCE.indexOf(`function ${name}(`)
  assert.notEqual(start, -1, `função ${name} não encontrada no tui.tsx`)
  let depth = 0
  let i = SOURCE.indexOf("{", start)
  for (; i < SOURCE.length; i++) {
    if (SOURCE[i] === "{") depth++
    else if (SOURCE[i] === "}") {
      depth--
      if (depth === 0) break
    }
  }
  return SOURCE.slice(start, i + 1)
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

const { claudeUsageFromMessages, claudeWindowLabel } = new Function(
  [
    stripTypes(extractFunction("claudeUsageFromMessages")),
    stripTypes(extractFunction("claudeWindowLabel")),
    "return { claudeUsageFromMessages, claudeWindowLabel }",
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
