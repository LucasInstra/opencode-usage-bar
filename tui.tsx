/** @jsxImportSource @opentui/solid */
// Barra inferior do prompt:
//   esquerda: % oficial do plano mensal (API da Go)   [prepend]
//   direita:  contexto (tokens + %) · diff git · $ sessão   [append]
// Tudo em cinza, usando tokens do tema.
import { Plugin } from "@opencode/plugin/tui"
import { createEffect, createMemo, createSignal, ErrorBoundary, onCleanup, untrack } from "solid-js"
import { execFile } from "node:child_process"
import { readFileSync, watch, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { openClaudeUsage } from "./claude-usage-panel"
import { openGoUsage, type GoUsageView, type LastAnswerView } from "./go-usage-panel"
import { closeContextTipUnless, ContextTip, toggleContextTip } from "./context-panel"
import { pick as pickColor } from "./claude-usage-panel"
import { readClaudeUsage } from "./scripts/claude-usage.js"
// ---------------------------------------------------------------- limit tables
// Monthly limits (US$) per model, used only by the local estimate (console/local).
// Mirrors https://opencode.ai/docs/go; refresh with scripts/sync-limits.ts.
const GO_LIMITS: Record<string, number> = {
  "glm-5.3-flash": 60, "glm-5.3": 15, "glm-5.2": 60, "kimi-k3": 15,
  "kimi-k2.7-code": 60, "kimi-k2.6": 60, "longcat-2.0": 60, "mimo-v2.6-flash": 60,
  "mimo-v2.6-pro": 15, "mimo-v2.5": 60, "mimo-v2.5-pro": 15, "minimax-m3": 60,
  "minimax-m2.7": 60, "muse-spark-1.3-contributor": 60, "muse-spark-1.2-contributor": 60, "qwen3.8-max": 15,
  "qwen3.8-flash": 30, "qwen3.7-plus": 60, "deepseek-v4.1-flash": 80, "deepseek-v4-pro": 15,
  "deepseek-v4-flash": 30, "deepseek-v4-flash-vision-exp": 15, "hy4-preview": 30, "hy3": 60,
  "grok-4.7": 15, "grok-4.6": 15, "gpt-6-luna": 15, "gpt-5.6-luna": 15,
  "step-5-preview": 15, "claude-haiku-5-5": 15, "gemini-4-argon-contributor": 60,
}
const GO_PLUS_LIMITS: Record<string, number> = {
  "glm-5.3-flash": 180, "glm-5.3": 120, "glm-5.2": 180, "kimi-k3": 60,
  "kimi-k2.7-code": 180, "kimi-k2.6": 240, "longcat-2.0": 240, "mimo-v2.6-flash": 120,
  "mimo-v2.6-pro": 60, "mimo-v2.5": 120, "mimo-v2.5-pro": 60, "minimax-m3": 180,
  "minimax-m2.7": 240, "muse-spark-1.3-contributor": 120, "muse-spark-1.2-contributor": 120, "qwen3.8-max": 60,
  "qwen3.8-flash": 90, "qwen3.7-plus": 180, "deepseek-v4.1-flash": 160, "deepseek-v4-pro": 60,
  "deepseek-v4-flash": 120, "deepseek-v4-flash-vision-exp": 60, "hy4-preview": 120, "hy3": 240,
  "grok-4.7": 60, "grok-4.6": 60, "gpt-6-luna": 60, "gpt-5.6-luna": 60,
  "step-5-preview": 60, "claude-haiku-5-5": 60, "gemini-4-argon-contributor": 240,
}

// ---------------------------------------------------------------- config
type Cycle = { mode: "billing" | "calendar" | "rolling"; day?: number }
type WindowCfg = { label: string; hours: number; share: number }
type Source = "auto" | "official" | "console" | "local"
type CompactClick = "cycle" | "toggle" | "off"
type CompactInitialsFrom = "last" | "lastTwo" | "whole"
type DiffScope = "working" | "feature"
type Compact = {
  click: CompactClick
  alias: Record<string, string>
  initials: { from: CompactInitialsFrom; min: number }
  pathLevels: string[]
  branchLevels: string[]
  hideMainBranch: boolean
  hiddenBranchMarker: string
  hover: boolean
  copy: boolean
  persist: "session" | "file" | "off"
  keybinds: { path: string | null; branch: string | null; diff: string | null }
}
type Config = {
  plan: "go" | "go_plus"
  source: Source
  consoleRange: string
  cycle: Cycle
  windows: WindowCfg[]
  limits: Record<string, number>
  refreshSeconds: number
  percentBias: number
  show: { plan: boolean; context: boolean; path: boolean; branch: boolean; diff: boolean; cost: boolean; reset: boolean }
  compact: Compact
  diff: { defaultScope: DiffScope; marker: string; base: Record<string, string> }
  contextWarn: { tokens: number; color: string }
}

const DEFAULT_CONFIG: Config = {
  plan: "go",
  source: "auto",
  consoleRange: "30d",
  cycle: { mode: "billing", day: 14 },
  windows: [{ label: "30d", hours: 720, share: 1.0 }],
  limits: {},
  refreshSeconds: 60,
  percentBias: 0,
  show: { plan: true, context: true, path: false, branch: false, diff: true, cost: true, reset: false },
  compact: {
    click: "cycle",
    alias: {},
    initials: { from: "last", min: 3 },
    pathLevels: ["full", "short", "initials", "alias"],
    branchLevels: ["full", "short", "initials"],
    hideMainBranch: false,
    // Shown in place of ":branch (diff)" when collapsed; clicking it expands.
    hiddenBranchMarker: "›",
    hover: true,
    copy: false,
    persist: "session",
    keybinds: { path: "alt+p", branch: "alt+g", diff: "alt+d" },
  },
  // `base`: feature-scope base branch per repository (remote name, folder name
  // or full path). Repos not listed use origin/HEAD, else main/master/develop.
  diff: { defaultScope: "working", marker: "≡", base: {} },
  // Context size that shows the "!" compaction hint; 0 turns it off. Empty
  // color = the theme border color, the same one the balloon border uses.
  contextWarn: { tokens: 300_000, color: "" },
}

const SOURCES: Source[] = ["auto", "official", "console", "local"]
const CONSOLE_RANGES = ["24h", "7d", "30d", "all"]
const PATH_LEVELS = ["full", "short", "initials", "alias"]
const BRANCH_LEVELS = ["full", "short", "initials", "hidden"]

// Aceita apenas valores válidos; qualquer coisa estranha cai no default.
function normalizeConfig(parsed: any): Config {
  const cfg: Config = {
    ...DEFAULT_CONFIG,
    show: { ...DEFAULT_CONFIG.show },
    windows: [...DEFAULT_CONFIG.windows],
    limits: {},
    compact: {
      ...DEFAULT_CONFIG.compact,
      alias: {},
      initials: { ...DEFAULT_CONFIG.compact.initials },
      pathLevels: [...DEFAULT_CONFIG.compact.pathLevels],
      branchLevels: [...DEFAULT_CONFIG.compact.branchLevels],
      keybinds: { ...DEFAULT_CONFIG.compact.keybinds },
    },
    diff: { ...DEFAULT_CONFIG.diff, base: {} },
    contextWarn: { ...DEFAULT_CONFIG.contextWarn },
  }
  const src = parsed ?? {}
  if (src.plan === "go" || src.plan === "go_plus") cfg.plan = src.plan
  if (SOURCES.includes(src.source)) cfg.source = src.source
  if (CONSOLE_RANGES.includes(src.consoleRange)) cfg.consoleRange = src.consoleRange

  const cycle = src.cycle ?? {}
  cfg.cycle = {
    mode: cycle.mode === "calendar" || cycle.mode === "rolling" ? cycle.mode : "billing",
    day: Number.isFinite(cycle.day) ? Math.min(Math.max(Math.trunc(cycle.day), 1), 28) : DEFAULT_CONFIG.cycle.day,
  }

  const windows = Array.isArray(src.windows)
    ? src.windows.filter(
        (w: any) =>
          w && typeof w.label === "string" && Number.isFinite(w.hours) && w.hours > 0 && Number.isFinite(w.share) && w.share > 0,
      )
    : []
  if (windows.length > 0) cfg.windows = windows.map((w: any) => ({ label: w.label, hours: w.hours, share: w.share }))

  if (src.limits && typeof src.limits === "object" && !Array.isArray(src.limits)) {
    for (const [key, value] of Object.entries(src.limits)) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) cfg.limits[key] = value
    }
  }

  const refresh = Number(src.refreshSeconds)
  if (Number.isFinite(refresh) && refresh > 0) cfg.refreshSeconds = Math.max(10, Math.floor(refresh))

  const bias = Number(src.percentBias)
  if (Number.isFinite(bias)) cfg.percentBias = Math.min(100, Math.max(-100, Math.trunc(bias)))

  const show = src.show ?? {}
  for (const key of Object.keys(DEFAULT_CONFIG.show) as (keyof Config["show"])[]) {
    if (typeof show[key] === "boolean") cfg.show[key] = show[key]
  }

  const compact = src.compact ?? {}
  if (compact.click === "cycle" || compact.click === "toggle" || compact.click === "off") cfg.compact.click = compact.click
  if (compact.alias && typeof compact.alias === "object" && !Array.isArray(compact.alias)) {
    for (const [key, value] of Object.entries(compact.alias)) {
      if (typeof value === "string" && value.trim()) cfg.compact.alias[key] = value.trim()
    }
  }
  const ini = compact.initials ?? {}
  if (ini.from === "last" || ini.from === "lastTwo" || ini.from === "whole") cfg.compact.initials.from = ini.from
  const iniMin = Number(ini.min)
  if (Number.isFinite(iniMin)) cfg.compact.initials.min = Math.min(8, Math.max(1, Math.trunc(iniMin)))
  if (Array.isArray(compact.pathLevels)) {
    const levels = compact.pathLevels.filter((l: any) => typeof l === "string" && PATH_LEVELS.includes(l))
    if (levels.length > 0) cfg.compact.pathLevels = levels
  }
  if (Array.isArray(compact.branchLevels)) {
    const levels = compact.branchLevels.filter((l: any) => typeof l === "string" && BRANCH_LEVELS.includes(l))
    if (levels.length > 0) cfg.compact.branchLevels = levels
  }
  if (typeof compact.hideMainBranch === "boolean") cfg.compact.hideMainBranch = compact.hideMainBranch
  if (typeof compact.hiddenBranchMarker === "string" && compact.hiddenBranchMarker.trim())
    cfg.compact.hiddenBranchMarker = compact.hiddenBranchMarker.trim().slice(0, 3)
  if (typeof compact.hover === "boolean") cfg.compact.hover = compact.hover
  if (typeof compact.copy === "boolean") cfg.compact.copy = compact.copy
  if (compact.persist === "session" || compact.persist === "file" || compact.persist === "off") cfg.compact.persist = compact.persist
  const kb = compact.keybinds ?? {}
  if (kb.path === null || typeof kb.path === "string") cfg.compact.keybinds.path = kb.path
  if (kb.branch === null || typeof kb.branch === "string") cfg.compact.keybinds.branch = kb.branch
  if (kb.diff === null || typeof kb.diff === "string") cfg.compact.keybinds.diff = kb.diff
  const diffCfg = src.diff ?? {}
  if (diffCfg.defaultScope === "working" || diffCfg.defaultScope === "feature") cfg.diff.defaultScope = diffCfg.defaultScope
  if (typeof diffCfg.marker === "string") cfg.diff.marker = diffCfg.marker.trim().slice(0, 3)
  if (diffCfg.base && typeof diffCfg.base === "object" && !Array.isArray(diffCfg.base)) {
    for (const [key, value] of Object.entries(diffCfg.base)) {
      if (typeof value === "string" && value.trim()) cfg.diff.base[key] = value.trim()
    }
  }
  const cw = src.contextWarn ?? {}
  const cwTokens = Number(cw.tokens)
  if (Number.isFinite(cwTokens) && cwTokens >= 0) cfg.contextWarn.tokens = Math.trunc(cwTokens)
  if (typeof cw.color === "string" && /^#[0-9a-fA-F]{6}$/.test(cw.color)) cfg.contextWarn.color = cw.color
  return cfg
}

function loadConfig(): Config {
  try {
    const raw = readFileSync(new URL("./config.json", import.meta.url), "utf8")
    return normalizeConfig(JSON.parse(raw))
  } catch {
    return DEFAULT_CONFIG
  }
}

const CONFIG = loadConfig()

// Chave de serviço do Console: env USAGE_BAR_CONSOLE_KEY (preferido) ou arquivo
// console.key ao lado do plugin (fallback). Usada na API oficial da Go
// (/zen/go/v1/usage) e no fallback do Console.
const CONSOLE_BASE = "https://opencode.ai/console"
const CONSOLE_KEY_ENV = "USAGE_BAR_CONSOLE_KEY"
// Credencial da API oficial, em ordem de preferência:
// 1. env USAGE_BAR_CONSOLE_KEY
// 2. arquivo console.key ao lado do plugin
// 3. auth.json do próprio opencode (provider "opencode-go"), já presente quando
//    a máquina está logada no plano Go — não exige console.key.
function authJsonPaths(): string[] {
  const dataDirs: string[] = []
  const xdg = (process.env.XDG_DATA_HOME ?? "").trim()
  if (xdg) dataDirs.push(xdg)
  try {
    dataDirs.push(join(homedir(), ".local", "share"))
  } catch {
    // sem homedir
  }
  return dataDirs.map((base) => join(base, "opencode", "auth.json"))
}

function readAuthKey(path: string): string {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"))
    const entry = raw?.["opencode-go"] ?? raw?.["opencode"]
    const key = entry?.key
    if (typeof key === "string" && key.trim()) return key.trim()
  } catch {
    // sem auth.json nesse diretório
  }
  return ""
}

function resolveConsoleKey(): string {
  const fromEnv = (process.env[CONSOLE_KEY_ENV] ?? "").trim()
  if (fromEnv) return fromEnv
  try {
    const fromFile = readFileSync(new URL("./console.key", import.meta.url), "utf8").trim()
    if (fromFile) return fromFile
  } catch {
    // sem console.key
  }
  for (const path of authJsonPaths()) {
    const key = readAuthKey(path)
    if (key) return key
  }
  return ""
}

// Where the credential in use came from, only to explain the failure in the alert.
function consoleKeySource(): string {
  if ((process.env[CONSOLE_KEY_ENV] ?? "").trim()) return `env ${CONSOLE_KEY_ENV}`
  try {
    if (readFileSync(new URL("./console.key", import.meta.url), "utf8").trim()) return "console.key file"
  } catch {
    // sem console.key
  }
  for (const path of authJsonPaths()) {
    if (readAuthKey(path)) return "auth.json (opencode-go)"
  }
  return "none"
}

let consoleKey = resolveConsoleKey()
let consoleKeyAt = Date.now()

// Revalida a cada 5 min (barato): pega login feito depois que a TUI iniciou.
function getConsoleKey(): string {
  if (Date.now() - consoleKeyAt > 300_000) {
    const next = resolveConsoleKey()
    consoleKeyAt = Date.now()
    if (next) consoleKey = next
  }
  return consoleKey
}

// ---------------------------------------------------------------- helpers
function pick(theme: any, path: string, fallback: string): string {
  try {
    let cur = theme
    for (const key of path.split(".")) cur = cur?.[key]
    return typeof cur === "string" ? cur : fallback
  } catch {
    return fallback
  }
}

const normKey = (id: string | undefined) => (id ?? "").split("/").pop()!.toLowerCase()

function monthlyLimit(model: any): number | null {
  if (!model) return null
  const byFull = CONFIG.limits[`${model.providerID}/${model.id}`] ?? CONFIG.limits[`${model.providerID}/${model.modelID}`]
  const byId = CONFIG.limits[model.id] ?? CONFIG.limits[model.modelID]
  const key = normKey(model.id ?? model.modelID)
  if (byFull != null) return byFull
  if (byId != null) return byId
  if (key.includes("free") || key.includes("unlimited")) return null
  const table = CONFIG.plan === "go_plus" ? GO_PLUS_LIMITS : GO_LIMITS
  return table[key] ?? null
}

function sameModel(ref: any, model: any): boolean {
  if (!ref || !model) return false
  if (ref.providerID !== model.providerID) return false
  return ref.id === model.id || ref.id === model.modelID || normKey(ref.id) === normKey(model.id ?? model.modelID)
}

function fmtTokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return (n / 1000).toFixed(1) + "K"
  return (n / 1_000_000).toFixed(1) + "M"
}

// Custo estimado: sessões curtas somam frações de centavo, então usa 4 casas
// abaixo de $0.01 em vez de arredondar tudo para 0.00.
function fmtCost(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "$0.00"
  if (value < 0.01) return "$" + value.toFixed(4)
  return "$" + value.toFixed(2)
}

// Custo estimado a partir dos tokens agregados da sessão e do preço do catálogo
// (que é por 1M tokens). O reasoning é cobrado como output. Preço inválido no
// catálogo vira NaN; devolvemos 0 em vez de propagar para a barra.
function tokensCost(tokens: any, price: any): number {
  if (!tokens || !price) return 0
  const t = tokens
  const value =
    ((t.input ?? 0) * (price.input ?? 0) +
      ((t.output ?? 0) + (t.reasoning ?? 0)) * (price.output ?? 0) +
      (t.cache?.read ?? 0) * (price.cache?.read ?? 0) +
      (t.cache?.write ?? 0) * (price.cache?.write ?? 0)) /
    1_000_000
  return Number.isFinite(value) ? value : 0
}

// Tamanho do prompt = tudo que o modelo leu naquela chamada.
function promptTokens(tokens: any): number {
  return (tokens?.input ?? 0) + (tokens?.cache?.read ?? 0) + (tokens?.cache?.write ?? 0)
}

// Alguns modelos têm faixa de preço por contexto (ex.: claude-haiku-5-5 custa 5x
// acima de 100k). A 1ª entrada é a faixa base; as seguintes trazem `tier.size` e
// valem quando o prompt passa daquele tamanho. Sem `promptHint`, usa o próprio
// prompt da mensagem (exato para passo a passo).
function pricedCost(tokens: any, info: any, promptHint?: number): number {
  const tiers = info?.cost
  if (!tokens || !Array.isArray(tiers) || tiers.length === 0) return 0
  const size = promptHint ?? promptTokens(tokens)
  let price = tiers[0]
  for (const tier of tiers) {
    if (typeof tier?.tier?.size === "number" && size > tier.tier.size) price = tier
  }
  return tokensCost(tokens, price)
}

function fmtDur(ms: number): string {
  if (ms <= 0) return "0m"
  const min = Math.floor(ms / 60_000)
  if (min < 60) return `${min}m`
  const h = Math.floor(min / 60)
  const mm = min % 60
  if (h < 24) return mm ? `${h}h ${mm}m` : `${h}h`
  const d = Math.floor(h / 24)
  const hh = h % 24
  return hh ? `${d}d ${hh}h` : `${d}d`
}

function cycleStart(cycle: Cycle, nowMs: number): number {
  const d = new Date(nowMs)
  if (cycle.mode === "calendar") return new Date(d.getFullYear(), d.getMonth(), 1).getTime()
  const day = Math.min(Math.max(cycle.day ?? 1, 1), 28)
  let from = new Date(d.getFullYear(), d.getMonth(), day).getTime()
  if (from > nowMs) from = new Date(d.getFullYear(), d.getMonth() - 1, day).getTime()
  return from
}

// ---------------------------------------------------------------- compact (clique)
// Estado de nível por pasta/branch, compartilhado entre as duas partes do footer.
// "session" guarda só em memória; "file" persiste em compact-state.json e sincroniza
// abas/janelas via fs.watch (cada instância observa o arquivo).
const pathLevelIndex = new Map<string, number>()
const branchLevelIndex = new Map<string, number>()
const diffScopeIndex = new Map<string, DiffScope>()
// Repos where branch and diff are collapsed behind the marker (click on ":").
const collapsedIndex = new Set<string>()
const [compactTick, setCompactTick] = createSignal(0)
const COMPACT_STATE_URL = new URL("./compact-state.json", import.meta.url)
let compactStateLoaded = false
let compactStateWritten = ""
let compactWatchStarted = false
let compactWatchTimer: ReturnType<typeof setTimeout> | undefined
let lastDir = ""
let lastDisplayPath = ""
let lastBranch = ""

function applyCompactState(raw: string): void {
  try {
    const parsed = JSON.parse(raw)
    pathLevelIndex.clear()
    branchLevelIndex.clear()
    collapsedIndex.clear()
    for (const key of Array.isArray(parsed?.collapsed) ? parsed.collapsed : []) if (typeof key === "string") collapsedIndex.add(key)
    for (const [key, value] of Object.entries(parsed?.path ?? {})) if (Number.isFinite(value)) pathLevelIndex.set(key, Number(value))
    for (const [key, value] of Object.entries(parsed?.branch ?? {})) if (Number.isFinite(value)) branchLevelIndex.set(key, Number(value))
    for (const [key, value] of Object.entries(parsed?.diff ?? {})) {
      if (value === "working" || value === "feature") diffScopeIndex.set(key, value)
    }
    setCompactTick((t) => t + 1)
  } catch {
    // arquivo sendo escrito por outra instância; o próximo evento tenta de novo
  }
}

function loadCompactState(): void {
  if (compactStateLoaded) return
  compactStateLoaded = true
  if (CONFIG.compact.persist !== "file") return
  try {
    const raw = readFileSync(COMPACT_STATE_URL, "utf8")
    applyCompactState(raw)
    compactStateWritten = raw
  } catch {
    // sem estado salvo
  }
}

function saveCompactState(): void {
  if (CONFIG.compact.persist !== "file") return
  try {
    const text = JSON.stringify(
      {
        path: Object.fromEntries(pathLevelIndex),
        branch: Object.fromEntries(branchLevelIndex),
        diff: Object.fromEntries(diffScopeIndex),
        collapsed: [...collapsedIndex],
      },
      null,
      2,
    )
    writeFileSync(COMPACT_STATE_URL, text)
    compactStateWritten = text
  } catch {
    // sem permissão de escrita
  }
}

function refreshCompactState(): void {
  try {
    const raw = readFileSync(COMPACT_STATE_URL, "utf8")
    if (raw === compactStateWritten) return
    applyCompactState(raw)
    compactStateWritten = raw
  } catch {
    // sem arquivo ainda
  }
}

// Com "file", qualquer instância que escrever avisa as outras: compacta numa aba e as
// demais refletem. fs.watch com debounce + varredura periódica como rede de segurança.
function startCompactWatch(): void {
  if (compactWatchStarted) return
  compactWatchStarted = true
  if (CONFIG.compact.persist !== "file") return
  setInterval(refreshCompactState, 2000)
  try {
    watch(new URL(".", COMPACT_STATE_URL), (_event, filename) => {
      const name = typeof filename === "string" ? filename : String(filename ?? "")
      if (name && name !== "compact-state.json") return
      if (compactWatchTimer) clearTimeout(compactWatchTimer)
      compactWatchTimer = setTimeout(refreshCompactState, 150)
    })
  } catch {
    // fs.watch indisponível; a varredura cobre
  }
}

function segmentsOf(p: string): string[] {
  return p.split(/[\\/]+/).filter((s) => s && s !== "~")
}

function lastSegment(display: string): string {
  const segs = segmentsOf(display)
  return segs[segs.length - 1] ?? display
}

// Words split on separators and on camelCase humps (pocHttpRemote -> poc, Http, Remote).
function wordsOf(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[.\-_\s]+/)
    .filter(Boolean)
}

function initialsOf(s: string, min = 3): string {
  const ws = wordsOf(s)
  if (ws.length === 0) return s
  if (ws.length === 1) return ws[0].slice(0, Math.max(min, 1))
  return ws.map((w) => w[0]).join("")
}

function initialsPath(display: string, from: CompactInitialsFrom, min: number): string {
  const segs = segmentsOf(display)
  const picked = from === "whole" ? segs : from === "lastTwo" ? segs.slice(-2) : segs.slice(-1)
  const out = picked.map((s) => initialsOf(s, min)).join("/")
  return out || display
}

function aliasFor(dir: string, display: string, alias: Record<string, string>): string | null {
  const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
  const full = norm(dir)
  for (const [key, value] of Object.entries(alias)) if (norm(key) === full) return value
  const base = norm(display).split("/").filter(Boolean).pop() ?? ""
  for (const [key, value] of Object.entries(alias)) if (key.replace(/\\/g, "/").toLowerCase() === base) return value
  return null
}

// Only well-known long prefixes are shortened; anything else (a user name,
// "release", "hotfix") stays whole instead of being cut to 4 letters.
const BRANCH_PREFIX_SHORT: Record<string, string> = { feature: "feat", features: "feat", bugfix: "fix" }

// Prefix segments (all but the last) with known prefixes shortened.
function branchParts(b: string): { prefix: string; name: string } {
  const segs = b.split(/[\\/]+/).filter(Boolean)
  const name = segs.pop() ?? b
  const prefix = segs.map((s) => BRANCH_PREFIX_SHORT[s.toLowerCase()] ?? s).join("/")
  return { prefix, name }
}

// Cuts `text` to at most `room` characters at a word boundary (separator or
// camelCase hump), never in the middle of a word, and appends an ellipsis.
function cutAtWord(text: string, room: number): string {
  if (text.length <= room) return text
  let cut = 0
  for (let i = 1; i < text.length && i <= room - 1; i++) {
    const prev = text[i - 1]
    const ch = text[i]
    if (/[.\-_\s]/.test(ch)) cut = i
    else if (/[a-z0-9]/.test(prev) && /[A-Z]/.test(ch)) cut = i
  }
  // A single word longer than the room: keep the word start rather than nothing.
  if (cut === 0) cut = Math.max(1, room - 1)
  return text.slice(0, cut) + "…"
}

function branchShort(b: string, max = 20): string {
  const { prefix, name } = branchParts(b)
  const head = prefix ? `${prefix}/` : ""
  if (head.length + name.length <= max) return head + name
  return head + cutAtWord(name, Math.max(4, max - head.length))
}

function branchInitials(b: string): string {
  const { prefix, name } = branchParts(b)
  const ws = wordsOf(name)
  // Version-like names (2.3) stay whole: their initials would be meaningless.
  const ini = ws.length > 1 && /[a-z]/i.test(name) ? ws.map((w) => w[0]).join("") : name
  return prefix ? `${prefix}/${ini}` : ini
}

const isMainBranch = (b: string) => b === "main" || b === "master"

function pathLevelsFor(dir: string, display: string): string[] {
  let levels = CONFIG.compact.pathLevels.filter((l) => PATH_LEVELS.includes(l))
  if (levels.includes("alias") && !aliasFor(dir, display, CONFIG.compact.alias)) levels = levels.filter((l) => l !== "alias")
  if (!levels.includes("full")) levels.unshift("full")
  // Níveis que renderizam o mesmo texto (ex.: full == short em caminho curto) ficam de fora,
  // senão o primeiro clique não muda nada na tela.
  const seen = new Set<string>()
  levels = levels.filter((level) => {
    const text = levelText(level, dir, display)
    if (seen.has(text)) return false
    seen.add(text)
    return true
  })
  if (CONFIG.compact.click === "off") return ["full"]
  if (CONFIG.compact.click === "toggle") {
    const last = levels[levels.length - 1]
    return last && last !== "full" ? ["full", last] : ["full"]
  }
  return levels
}

function branchLevelsFor(b: string): string[] {
  let levels = CONFIG.compact.branchLevels.filter((l) => BRANCH_LEVELS.includes(l))
  if (!CONFIG.compact.hideMainBranch || !isMainBranch(b)) levels = levels.filter((l) => l !== "hidden")
  if (!levels.includes("full")) levels.unshift("full")
  // Remove níveis com o mesmo texto (ex.: branch curta que já é igual à completa).
  const seen = new Set<string>()
  levels = levels.filter((level) => {
    const text = branchLevelText(level, b)
    if (seen.has(text)) return false
    seen.add(text)
    return true
  })
  if (CONFIG.compact.click === "off") return ["full"]
  if (CONFIG.compact.click === "toggle") {
    const last = levels[levels.length - 1]
    return last && last !== "full" ? ["full", last] : ["full"]
  }
  return levels
}

function currentLevel(map: Map<string, number>, key: string, levels: string[]): string {
  const i = Math.min(Math.max(map.get(key) ?? 0, 0), levels.length - 1)
  return levels[i] ?? "full"
}

function cycleLevel(map: Map<string, number>, key: string, levels: string[], delta: number): void {
  if (!key || levels.length <= 1) return
  loadCompactState()
  const i = map.get(key) ?? 0
  map.set(key, (((i + delta) % levels.length) + levels.length) % levels.length)
  saveCompactState()
  setCompactTick((t) => t + 1)
}

function levelText(level: string, dir: string, display: string): string {
  switch (level) {
    case "full":
      return display
    case "short":
      // Intermediário: só a última pasta (~/projects/my-app -> my-app).
      return lastSegment(display)
    case "initials":
      return initialsPath(display, CONFIG.compact.initials.from, CONFIG.compact.initials.min)
    case "alias":
      return aliasFor(dir, display, CONFIG.compact.alias) ?? initialsPath(display, CONFIG.compact.initials.from, CONFIG.compact.initials.min)
    default:
      return display
  }
}

function branchLevelText(level: string, b: string): string {
  switch (level) {
    case "short":
      return branchShort(b)
    case "initials":
      return branchInitials(b)
    case "hidden":
      return ""
    default:
      return b
  }
}

function copyText(text: string): void {
  try {
    process.stdout.write(`\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`)
  } catch {
    // terminal sem OSC 52
  }
}

function cycleFromKey(kind: "path" | "branch" | "diff"): void {
  if (!lastDir) return
  if (kind === "path") {
    cycleLevel(pathLevelIndex, lastDir, pathLevelsFor(lastDir, lastDisplayPath || lastDir), 1)
  } else if (kind === "diff") {
    loadCompactState()
    const next = (diffScopeIndex.get(lastDir) ?? CONFIG.diff.defaultScope) === "feature" ? "working" : "feature"
    diffScopeIndex.set(lastDir, next)
    saveCompactState()
    setCompactTick((t) => t + 1)
  } else if (lastBranch) {
    cycleLevel(branchLevelIndex, lastDir, branchLevelsFor(lastBranch), 1)
  }
}

loadCompactState()
startCompactWatch()

// GET with timeout/abort. Returns the failure reason for the clickable warning in the bar.
type JsonResult = { ok: true; data: any } | { ok: false; status?: number; reason: string }

async function getJson(url: string, timeoutMs = 10_000): Promise<JsonResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${getConsoleKey()}`, Accept: "application/json" },
      signal: controller.signal,
    })
    const text = await res.text()
    if (!res.ok) {
      let reason = `HTTP ${res.status}`
      try {
        const body = JSON.parse(text)
        const code = body?.error?.code
        const message = body?.error?.message
        if (code || message) reason = [code, message].filter(Boolean).join(": ")
      } catch {
        // body is not JSON; keep only the status
      }
      return { ok: false, status: res.status, reason: reason.slice(0, 240) }
    }
    try {
      return { ok: true, data: JSON.parse(text) }
    } catch {
      return { ok: false, status: res.status, reason: "response is not JSON" }
    }
  } catch (e: any) {
    const reason = controller.signal.aborted
      ? `timed out (${Math.round(timeoutMs / 1000)}s)`
      : `network error: ${e?.message ?? String(e)}`
    return { ok: false, reason: reason.slice(0, 240) }
  } finally {
    clearTimeout(timer)
  }
}

// Resolve null se a promise não terminar a tempo (chamadas locais do client).
function deadline<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      },
    )
  })
}

// uso OFICIAL do plano Go (rolling/semanal/mensal), direto da API da Go
type OfficialUsage = { percent: number; resetsAt: number | null; fetchedAt: number }
type OfficialFailure = { reason: string; status?: number; noKey?: boolean }
async function fetchOfficialUsage(): Promise<{ ok: true; usage: OfficialUsage } | ({ ok: false } & OfficialFailure)> {
  if (!getConsoleKey()) {
    return { ok: false, noKey: true, reason: `no credential (env ${CONSOLE_KEY_ENV}, console.key or auth.json)` }
  }
  const r = await getJson("https://opencode.ai/zen/go/v1/usage")
  if (!r.ok) return { ok: false, reason: r.reason, status: r.status }
  const monthly = r.data?.usage?.monthly
  if (!monthly || typeof monthly.percent !== "number" || !Number.isFinite(monthly.percent)) {
    return { ok: false, reason: "response has no usage.monthly.percent" }
  }
  const fetchedAt = Date.now()
  const parsed = monthly.resetsAt ? Date.parse(monthly.resetsAt) : NaN
  return { ok: true, usage: { percent: monthly.percent, resetsAt: Number.isFinite(parsed) ? parsed : null, fetchedAt } }
}

// uso da assinatura Claude (provider claude-agent). O stream do Claude Code
// devolve o rate limit unificado e o host grava em message.native.rateLimit:
//   unifiedWindows.five_hour / seven_day -> { utilization (0..1), resetsAt (s), status }
// É snapshot da resposta mais recente, não polling.
type ClaudeWindow = { name: string; percent: number; resetsAt: number | null; status: string | null }
type ClaudeUsage = { percent: number; resetsAt: number | null; window: string; observedAt: number; windows: ClaudeWindow[] }

function claudeUsageFromMessages(msgs: any[]) {
  let latest = null
  let latestAt = -1
  for (const msg of msgs ?? []) {
    const rl = msg?.native?.rateLimit
    if (!rl || !rl.unifiedWindows) continue
    const t = msg?.time
    const at = typeof t === "number" ? t : Number(t?.created ?? 0)
    if (at >= latestAt) {
      latestAt = at
      latest = { rl, at }
    }
  }
  if (!latest) return null

  const windows = []
  for (const name of ["five_hour", "seven_day"]) {
    const w = latest.rl.unifiedWindows?.[name]
    if (!w || typeof w.utilization !== "number" || !Number.isFinite(w.utilization)) continue
    windows.push({
      name,
      percent: Math.round(w.utilization * 100),
      resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null,
      status: typeof w.status === "string" ? w.status : null,
    })
  }
  if (windows.length === 0) return null

  const top = windows.reduce((a, b) => (b.percent > a.percent ? b : a))
  return { percent: top.percent, resetsAt: top.resetsAt, window: top.name, observedAt: latest.at, windows }
}

function claudeWindowLabel(name: string): string {
  if (name === "five_hour") return "5h"
  if (name === "seven_day") return "7d"
  return name
}

// Newest failed response in the list. A plan-limit refusal arrives as an error
// with no rate limit payload, so it never moves the snapshot key.
function lastErrorAt(msgs: any[]): number {
  let at = 0
  for (const msg of msgs ?? []) {
    if (msg?.finish !== "error") continue
    const t = msg?.time
    const time = typeof t === "number" ? t : Number(t?.created ?? 0)
    if (time > at) at = time
  }
  return at
}

// A refused request is proof the window is spent, but the newest snapshot still
// carries the percentage from before the refusal (99%). Bump that window to 100
// so the footer stops claiming there is allowance left, until the reset passes.
function applyClaudeLimit(usage: ClaudeUsage | null, limit: any): ClaudeUsage | null {
  if (!usage || !limit?.window || !usage.windows?.length) return usage
  if (typeof limit.at === "number" && limit.at < usage.observedAt) return usage
  const target =
    limit.window === "any"
      ? usage.windows.reduce((a, b) => (b.percent > a.percent ? b : a), usage.windows[0])
      : usage.windows.find((w) => w.name === limit.window)
  if (!target || target.percent >= 100) return usage
  if (typeof target.resetsAt === "number" && Date.now() >= target.resetsAt) return usage
  const windows = usage.windows.map((w) => (w === target ? { ...w, percent: 100 } : w))
  const top = windows.reduce((a, b) => (b.percent > a.percent ? b : a), windows[0])
  return { ...usage, windows, percent: top.percent, window: top.name, resetsAt: top.resetsAt }
}

// Provider that owns the footer's usage display. The newest model switch wins
// over the last reply (a fresh switch has no reply yet), then the model that
// produced the last reply, then the caller's fallback (prompt/session model).
// Reading the session's own message stream matters after a compaction: the
// prompt selection can lag behind the model the session is actually on.
function usageProvider(msgs: any[], fallback: string | null = null): string | null {
  let lastReply = -1
  let lastSwitch = -1
  let replyProvider = ""
  let switchProvider = ""
  for (let i = 0; i < (msgs?.length ?? 0); i++) {
    const msg = msgs[i]
    const provider = msg?.model?.providerID
    if (!provider) continue
    if (msg?.type === "assistant") {
      lastReply = i
      replyProvider = String(provider)
    } else if (msg?.type === "model-switched") {
      lastSwitch = i
      switchProvider = String(provider)
    }
  }
  if (lastSwitch > lastReply) return switchProvider
  if (lastReply >= 0) return replyProvider
  return fallback
}

// custo do modelo via API do Console (fallback account-wide)
async function consoleModelCost(m: any): Promise<number | null> {
  if (!getConsoleKey()) return null
  const r = await getJson(`${CONSOLE_BASE}/api/usage/models?range=${encodeURIComponent(CONFIG.consoleRange)}`, 15_000)
  if (!r.ok) return null
  const items = Array.isArray(r.data?.items) ? r.data.items : []
  const hit = items.find(
    (it: any) =>
      it.provider === m.providerID &&
      (it.model === m.id || it.model === m.modelID || normKey(it.model) === normKey(m.id ?? m.modelID)),
  )
  return hit ? Number(hit.totalCostMicroCents) / 1e8 : 0
}

// ---------------------------------------------------------------- diff via git
// A API do host roda `git ... -c core.autocrlf=false`, o que infla as contagens em
// worktrees CRLF no Windows (cada linha "muda"); o git direto respeita a config do repo.
function runGit(dir: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        args,
        { cwd: dir, timeout: 12_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve(null)
          resolve(String(stdout))
        },
      )
    } catch {
      resolve(null)
    }
  })
}

function parseNumstat(out: string): { add: number; del: number } {
  let add = 0
  let del = 0
  for (const line of out.split(/\r?\n/)) {
    if (!line) continue
    const [a, d] = line.split("\t")
    const an = a === "-" ? 0 : Number.parseInt(a ?? "", 10)
    const dn = d === "-" ? 0 : Number.parseInt(d ?? "", 10)
    if (Number.isFinite(an)) add += an
    if (Number.isFinite(dn)) del += dn
  }
  return { add, del }
}

function gitNumstat(dir: string, ref = "HEAD"): Promise<{ add: number; del: number } | null> {
  return runGit(dir, ["diff", "--no-ext-diff", "--no-renames", "--numstat", ref, "--", "."]).then((out) =>
    out === null ? null : parseNumstat(out),
  )
}

// Base branch name for the feature scope: `diff.base` override for this repo
// (remote name, folder name or full path, case-insensitive), else origin/HEAD,
// else the first local main/master/develop.
async function gitBaseBranch(dir: string): Promise<string | null> {
  const overrides = CONFIG.diff.base
  if (Object.keys(overrides).length > 0) {
    const norm = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
    const url = ((await runGit(dir, ["remote", "get-url", "origin"])) ?? "").trim()
    const repo = url ? url.replace(/\.git$/i, "").split(/[\\/:]/).filter(Boolean).pop() ?? "" : ""
    const folder = norm(dir).split("/").pop() ?? ""
    for (const [key, value] of Object.entries(overrides)) {
      const k = norm(key)
      if (k === norm(dir) || (repo && k === repo.toLowerCase()) || k === folder) return value
    }
  }
  const headRef = await runGit(dir, ["symbolic-ref", "refs/remotes/origin/HEAD"])
  const m = headRef?.trim().match(/^refs\/remotes\/origin\/(.+)$/)
  if (m) return m[1]
  for (const candidate of ["main", "master", "develop"]) {
    if ((await runGit(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`])) !== null) return candidate
  }
  return null
}

// Merge-base with the base branch. Prefers the remote copy (origin/<base>), so a
// stale local branch does not skew the count; falls back to the local branch.
async function gitBaseCommit(dir: string): Promise<string | null> {
  const base = await gitBaseBranch(dir)
  if (!base) return null
  let ref: string | null = null
  for (const candidate of [`refs/remotes/origin/${base}`, `refs/heads/${base}`]) {
    if ((await runGit(dir, ["rev-parse", "--verify", "--quiet", candidate])) !== null) {
      ref = candidate
      break
    }
  }
  if (!ref) return null
  const sha = ((await runGit(dir, ["merge-base", "HEAD", ref])) ?? "").trim()
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

// Feature inteira: do merge-base até a working tree (commits da branch + não commitado).
async function gitFeatureTotals(dir: string): Promise<{ add: number; del: number } | null> {
  const base = await gitBaseCommit(dir)
  if (!base) return null
  const tracked = await gitNumstat(dir, base)
  if (!tracked) return null
  const untracked = await gitUntrackedLines(dir)
  return { add: tracked.add + untracked, del: tracked.del }
}

function gitUntrackedLines(dir: string): Promise<number> {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        ["ls-files", "--others", "--exclude-standard", "-z"],
        { cwd: dir, timeout: 12_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve(0)
          let lines = 0
          for (const file of String(stdout).split("\0")) {
            if (!file) continue
            try {
              const buf: Buffer = readFileSync(join(dir, file))
              if (!buf.length) continue
              // binário (heurística do git: NUL no começo) → ignora, senão bytes
              // 0x0A no meio do binário viram "linhas" fantasmas
              if (buf.subarray(0, 8000).includes(0)) continue
              const text = buf.toString("utf8")
              lines += text.split("\n").length - (text.endsWith("\n") ? 1 : 0)
            } catch {
              // ilegível: ignora
            }
          }
          resolve(lines)
        },
      )
    } catch {
      resolve(0)
    }
  })
}

async function gitDiffTotals(dir: string): Promise<{ add: number; del: number } | null> {
  const base = await gitNumstat(dir)
  if (!base) return null
  const untracked = await gitUntrackedLines(dir)
  return { add: base.add + untracked, del: base.del }
}

// ---------------------------------------------------------------- component
// Providers cujo custo nao faz sentido na barra: abliteration usa credito pre-pago.
// Sessao claude-agent tem o custo trocado pelo uso do plano (5h/7d), nao escondido.
const HIDDEN_COST_PROVIDERS = ["abliteration-ai"]

function UsageBar(props: { context: any; sessionID: string; part: "plan" | "rest" }) {
  const ctx = props.context
  const theme = ctx.theme
  const client = ctx.client
  const part = props.part

  const muted = pick(theme, "text.muted", "#8f8f8f")
  const bright = pick(theme, "text.default", pick(theme, "text.primary", pick(theme, "text.normal", "#d0d0d0")))
  const danger = pick(theme, "error", "#f38b8b")
  // pickColor accepts the RGBA values newer themes resolve to; the local `pick`
  // only accepts strings and would fall back to the hex below.
  const warnColor = CONFIG.contextWarn.color || pickColor(theme, "border.base", "#e0a458")
  const [hover, setHover] = createSignal<"path" | "sep" | "branch" | "diff" | "plan" | "cost" | "context" | null>(null)

  const [official, setOfficial] = createSignal<OfficialUsage | null>(null)
  const [officialError, setOfficialError] = createSignal<{ failure: OfficialFailure; at: number } | null>(null)
  const [claude, setClaude] = createSignal<ClaudeUsage | null>(null)
  const [lastGood, setLastGood] = createSignal<{ percent: number; at: number } | null>(null)
  const [meters, setMeters] = createSignal<any[]>([])
  // `scope` is what was actually computed, not what was requested: a failed
  // feature count falls back to the working tree and must not show the marker.
  const [diff, setDiff] = createSignal<{ add: number; del: number; scope: DiffScope } | null>(null)
  const [now, setNow] = createSignal(Date.now())
  let lastFetch = 0
  let lastModelKey = ""
  let syncedDir = ""
  let generation = 0
  let inFlight = false
  let queued = false

  const model = createMemo(() => ctx.ui.model.current() ?? ctx.data.session.get(props.sessionID)?.model ?? null)
  const session = createMemo(() => ctx.data.session.get(props.sessionID))
  const providerID = createMemo(() => String(model()?.providerID ?? "").toLowerCase())
  const location = createMemo(() => session()?.location ?? ctx.location ?? null)

  const dirKey = createMemo(() => location()?.directory ?? "")

  const displayPath = createMemo(() => {
    const dir = location()?.directory
    if (!dir) return null
    try {
      return ctx.ui.format.path(dir)
    } catch {
      return dir
    }
  })

  const branch = createMemo(() => {
    try {
      const loc = location()
      if (!loc?.directory) return null
      return ctx.data.location.vcs.info(loc)?.branch?.current ?? null
    } catch {
      return null
    }
  })

  // Alimenta os keybinds e a memória de nível por pasta.
  createEffect(() => {
    lastDir = dirKey()
    lastDisplayPath = displayPath() ?? ""
    lastBranch = branch() ?? ""
  })

  const context = createMemo(() => {
    let msgs: any[] = []
    try {
      msgs = ctx.data.session.message.list(props.sessionID) ?? []
    } catch {
      msgs = []
    }
    let last: any = null
    for (const msg of msgs) if (msg?.type === "assistant" && msg?.tokens) last = msg
    if (!last) return null
    const tk = last.tokens
    const tokens = (tk.input ?? 0) + (tk.output ?? 0) + (tk.reasoning ?? 0) + (tk.cache?.read ?? 0) + (tk.cache?.write ?? 0)
    if (tokens <= 0) return null
    let pct: number | undefined
    let limit: number | undefined
    try {
      const models = ctx.data.location.model.list(session()?.location) ?? []
      const info = models.find((x: any) => sameModel(last.model, x))
      if (info?.limit?.context) {
        limit = info.limit.context
        pct = Math.round((tokens / info.limit.context) * 100)
      }
    } catch {
      pct = undefined
    }
    const modelID = last.model?.id ?? last.model?.modelID ?? null
    return { tokens, pct, limit, modelID, tk }
  })

  const planPct = createMemo(() => {
    const w = meters()[0]
    if (!w || w.percent === null || w.percent === undefined) return null
    return Math.round(w.percent * 100)
  })

  // Custo da sessão: o host grava o custo reportado pelo gateway. Em planos Go o
  // gateway reporta 0 porque a requisição está coberta pela assinatura (mudança
  // do 2.2.0, #58562) — não é erro. Quando a sessão inteira está sem preço,
  // estimamos pelos tokens. Quando o host gravou parte (sessão que atravessou a
  // atualização), somamos só a cauda sem preço, que está na janela de mensagens —
  // assim não reprecificamos tokens antigos com a tabela de hoje.

  function familyIDs(): string[] {
    try {
      const family = ctx.data.session.family(props.sessionID)
      if (Array.isArray(family) && family.length > 0) return family
    } catch {
      // sem família: fica só a sessão
    }
    return [props.sessionID]
  }

  function availableModels(): any[] {
    try {
      return ctx.data.location.model.list(location()) ?? []
    } catch {
      return []
    }
  }

  // A API entrega ~50 mensagens por chamada. Quando essa janela não cobre a
  // sessão, buscamos mais histórico (uma vez por minuto) para achar a fronteira
  // de preço e reduzir o trecho estimado. Falha silenciosa: segue com a janela.
  const [history, setHistory] = createSignal<any[] | null>(null)
  let historyAt = 0

  async function ensureHistory(): Promise<void> {
    if (typeof (client as any)?.message?.list !== "function") return
    const now = Date.now()
    if (now - historyAt < 60_000) return
    historyAt = now
    try {
      const res: any = await deadline(
        Promise.resolve((client as any).message.list({ sessionID: props.sessionID, limit: 200, order: "desc", type: "assistant" })),
        15_000,
      )
      const rows = res?.data ?? res?.messages ?? null
      if (Array.isArray(rows) && rows.length > 0) setHistory([...rows].reverse())
    } catch {
      // sem histórico extra: segue com a janela do host
    }
  }

  // Mensagens por sessão da família. A raiz usa o histórico extra quando existe
  // (mais passos = menos trecho estimado).
  function familyLists(): Array<{ id: string; msgs: any[] }> {
    const hist = history()
    return familyIDs().map((id) => {
      if (hist && id === props.sessionID) return { id, msgs: hist }
      try {
        return { id, msgs: ctx.data.session.message.list(id) ?? [] }
      } catch {
        return { id, msgs: [] }
      }
    })
  }

  function allMessages(): any[] {
    const out: any[] = []
    for (const { msgs } of familyLists()) out.push(...msgs)
    return out
  }

  // Live host list for this session. The extra history above is refreshed at most
  // once a minute, so the newest claude-agent snapshot may only be here.
  function liveMessages(): any[] {
    try {
      return ctx.data.session.message.list(props.sessionID) ?? []
    } catch {
      return []
    }
  }

  // Used by both footer parts to decide between the Claude plan windows and the
  // Go cost. The session's live list wins so a model switch is honoured before
  // the next refresh tick.
  function currentProvider(): string | null {
    return usageProvider(liveMessages(), model()?.providerID ?? session()?.model?.providerID ?? null)
  }

  let dbClaude: { usage: ClaudeUsage | null; limit: { window: string; at: number } | null } = {
    usage: null,
    limit: null,
  }
  let dbClaudeAt = 0

  // The local database is the only place that knows a request was refused for
  // the plan limit: the error carries no `native.rateLimit`, so the message
  // store alone keeps reporting the last good percentage. Read once, cached,
  // and used both as the fallback snapshot and as the "limit reached" proof.
  function dbClaudeSnapshot() {
    const now = Date.now()
    if (now - dbClaudeAt < 15_000) return dbClaude
    dbClaudeAt = now
    try {
      const read = readClaudeUsage({ daily: false })
      const snapshot = read?.snapshot
      if (!snapshot || snapshot.error || typeof snapshot.time !== "number") {
        dbClaude = { usage: null, limit: null }
        return dbClaude
      }
      dbClaude = {
        usage: claudeUsageFromMessages([
          { type: "assistant", time: snapshot.time, native: { rateLimit: { unifiedWindows: snapshot.windows } } },
        ]),
        limit: read?.limit ?? null,
      }
    } catch {
      dbClaude = { usage: null, limit: null }
    }
    return dbClaude
  }

  function claudeSnapshot(): ClaudeUsage | null {
    const db = dbClaudeSnapshot()
    // After `/compact` the host reloads the session and the provider payload
    // (`native.rateLimit`) may be missing from the store; the database read
    // covers that case and the limit bump.
    const usage = claudeUsageFromMessages([...allMessages(), ...liveMessages()]) ?? db.usage
    return applyClaudeLimit(usage, db.limit)
  }

  // Varre as mensagens visíveis e devolve o custo já precificado passo a passo,
  // os tokens vistos, o modelo mais antigo (pista do trecho escondido), o uso por
  // modelo (para ratear o resto) e se algum modelo ficou sem preço no catálogo.
  function visibleMessages() {
    const models = availableModels()
    const seen = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    const byModel = new Map<string, { tokens: number; info: any }>()
    let cost = 0
    let oldestModel: any = null
    let unknown = false
    for (const { msgs } of familyLists()) {
      for (const msg of msgs) {
        if (msg?.type !== "assistant" || !msg.tokens) continue
        const found = models.find((x: any) => sameModel(msg.model, x))
        if (!found) unknown = true
        cost += pricedCost(msg.tokens, found)
        seen.input += msg.tokens.input ?? 0
        seen.output += msg.tokens.output ?? 0
        seen.reasoning += msg.tokens.reasoning ?? 0
        seen.cache.read += msg.tokens.cache?.read ?? 0
        seen.cache.write += msg.tokens.cache?.write ?? 0
        const key = `${msg.model?.providerID}/${msg.model?.id}`
        const bucket = byModel.get(key) ?? { tokens: 0, info: found }
        bucket.tokens += totalTokens(msg.tokens)
        byModel.set(key, bucket)
        if (!oldestModel) oldestModel = msg.model
      }
    }
    return { cost, seen, oldestModel, byModel, unknown }
  }

  const totalTokens = (t: any) =>
    (t?.input ?? 0) + (t?.output ?? 0) + (t?.reasoning ?? 0) + (t?.cache?.read ?? 0) + (t?.cache?.write ?? 0)

  // A janela cobre a sessão inteira? Compara os tokens vistos com o agregado da
  // sessão. Só a falta de cobertura importa: se as mensagens somam mais que o
  // agregado (agregado atrás do streaming, ou revert — que não estorna o gasto),
  // a janela continua sendo a fonte mais fiel.
  function windowIsComplete(info: any, seen: any): boolean {
    const visible = totalTokens(seen)
    const aggregate = totalTokens(info?.tokens)
    if (aggregate <= 0) return visible <= 0
    return visible >= aggregate * 0.97
  }

  function scaleTokens(t: any, factor: number): any {
    return {
      input: (t.input ?? 0) * factor,
      output: (t.output ?? 0) * factor,
      reasoning: (t.reasoning ?? 0) * factor,
      cache: { read: (t.cache?.read ?? 0) * factor, write: (t.cache?.write ?? 0) * factor },
    }
  }

  // Estimativa quando a janela não cobre a sessão: a parte visível já vem exata
  // (passo a passo, com faixa de preço). O resto é rateado entre os modelos vistos
  // na proporção dos tokens deles, cada um pela faixa base — melhor palpite para o
  // trecho escondido do que assumir um único modelo.
  function estimateFrom(cover: any): number {
    const info = session()
    if (!info?.tokens) return 0
    const models = availableModels()
    const aggregate = info.tokens
    const rest = {
      input: Math.max(0, (aggregate.input ?? 0) - cover.seen.input),
      output: Math.max(0, (aggregate.output ?? 0) - cover.seen.output),
      reasoning: Math.max(0, (aggregate.reasoning ?? 0) - cover.seen.reasoning),
      cache: {
        read: Math.max(0, (aggregate.cache?.read ?? 0) - cover.seen.cache.read),
        write: Math.max(0, (aggregate.cache?.write ?? 0) - cover.seen.cache.write),
      },
    }
    // Viu mais tokens do que o agregado? A janela já é a fonte mais fiel (o
    // agregado pode estar atrás do streaming), então não há o que ratear.
    if (totalTokens(cover.seen) >= totalTokens(aggregate) * 0.97) return cover.cost
    let visited = 0
    for (const bucket of cover.byModel.values()) visited += bucket.tokens
    if (visited <= 0) {
      const found = models.find((x: any) => sameModel(cover.oldestModel ?? info.model ?? model(), x))
      return cover.cost + pricedCost(rest, found, 0)
    }
    let restCost = 0
    for (const bucket of cover.byModel.values()) {
      restCost += pricedCost(scaleTokens(rest, bucket.tokens / visited), bucket.info, 0)
    }
    return cover.cost + restCost
  }

  // Custo da cauda sem preço: anda de trás para frente até a primeira mensagem
  // precificada. `bounded` = achou a fronteira em toda sessão da família; se não,
  // a cauda pode continuar fora do que a API entregou (valor é piso).
  function unpriced(cover: any, complete: boolean) {
    const models = availableModels()
    let cost = 0
    let bounded = complete
    let unknown = cover.unknown
    for (const { msgs } of familyLists()) {
      if (msgs.length === 0) continue
      let found = false
      for (let i = msgs.length - 1; i >= 0; i--) {
        const msg = msgs[i]
        if (msg?.type !== "assistant") continue
        // precificação primeiro: uma mensagem com custo mas sem tokens (ex.:
        // compactação) também marca o fim da cauda sem preço.
        if (typeof msg.cost === "number" && msg.cost > 0) {
          found = true
          break
        }
        if (!msg.tokens) continue
        const found2 = models.find((x: any) => sameModel(msg.model, x))
        if (!found2) unknown = true
        cost += pricedCost(msg.tokens, found2)
      }
      if (!found) bounded = false
    }
    return { cost, bounded, unknown }
  }

  const sessionCost = createMemo(() => {
    const info = session()
    const cover = visibleMessages()
    const complete = windowIsComplete(info, cover.seen)
    let real: number | null = null
    try {
      const value = ctx.data.session.cost(props.sessionID)
      if (typeof value === "number" && Number.isFinite(value) && value > 0) real = value
    } catch {
      real = null
    }
    // Nada gravado: o host não precifica sessões Go, então estima a sessão toda.
    if (real === null) {
      return { value: complete ? cover.cost : estimateFrom(cover), estimated: true, partial: false, unknown: cover.unknown }
    }
    // Gravado: soma apenas a cauda que ficou sem preço.
    const tail = unpriced(cover, complete)
    if (tail.cost <= 0) return { value: real, estimated: false, partial: false, unknown: tail.unknown }
    return { value: real + tail.cost, estimated: true, partial: !tail.bounded, unknown: tail.unknown }
  })

  async function statsFor(m: any, from: number, to: number): Promise<any | null> {
    try {
      const res = await deadline(Promise.resolve(client.session.stats({ from, to, tools: "none" })), 15_000)
      return res?.data ?? res ?? null
    } catch {
      return null
    }
  }

  async function fetchWindow(m: any, w: WindowCfg, nowMs: number) {
    const from = CONFIG.cycle.mode === "rolling" ? nowMs - w.hours * 3_600_000 : cycleStart(CONFIG.cycle, nowMs)
    let cost: number | null = null
    if (CONFIG.source !== "local") cost = await consoleModelCost(m)
    if (cost === null && CONFIG.source !== "console") {
      const info = await statsFor(m, from, nowMs)
      if (info) {
        const usage = (info.models ?? []).find((u: any) => sameModel(u.model, m))
        cost = usage?.cost ?? 0
      }
    }
    if (cost === null) return null
    const limit = monthlyLimit(m)
    const allowance = limit != null ? limit * w.share : null
    const percent = allowance ? cost / allowance : null
    return { percent, cost }
  }

  async function computeDiff(): Promise<{ add: number; del: number; scope: DiffScope } | null> {
    const dir = location()?.directory
    if (!dir) return null
    const scope = diffScopeIndex.get(dir) ?? CONFIG.diff.defaultScope
    // Feature inteira (merge-base -> working tree), quando selecionada no clique.
    if (scope === "feature") {
      const feat = await deadline(gitFeatureTotals(dir), 20_000)
      if (feat) return { ...feat, scope: "feature" }
    }
    // 1) git direto: respeita a config do repo (a API do host força core.autocrlf=false
    //    e infla as contagens em worktrees CRLF no Windows — bug upstream).
    const viaGit = await deadline(gitDiffTotals(dir), 15_000)
    if (viaGit) return { ...viaGit, scope: "working" }
    // 2) fallback: API do host (sem git disponível, repo hg etc.)
    try {
      const res = await deadline(Promise.resolve(client.vcs.status({ location: { directory: dir } })), 15_000)
      const rows = res?.data ?? res ?? []
      if (!Array.isArray(rows)) return null
      let add = 0
      let del = 0
      for (const r of rows) {
        add += Number(r?.additions ?? 0)
        del += Number(r?.deletions ?? 0)
      }
      return { add, del, scope: "working" }
    } catch {
      return null
    }
  }

  async function refresh(force = false) {
    const nowMs = Date.now()
    const m = model()
    const key = m ? `${m.providerID}/${m.id ?? m.modelID}` : ""
    if (!force && key === lastModelKey && nowMs - lastFetch < CONFIG.refreshSeconds * 1000) return
    lastModelKey = key
    lastFetch = nowMs

    // Uma atualização por vez; se algo mudar durante a atualização, repete no fim.
    if (inFlight) {
      queued = true
      return
    }
    inFlight = true
    const gen = generation
    try {
      if (part === "rest") {
        // Uso do plano Claude também no slot do custo: o snapshot vem das mensagens,
        // sem rede, então cabe no refresh do rodapé.
        const isClaude = currentProvider() === "claude-agent"
        if (gen === generation) setClaude(isClaude && CONFIG.source !== "local" ? claudeSnapshot() : null)
        // A janela do host não cobre a sessão? Busca mais histórico (com throttle)
        // para reduzir o trecho estimado do custo.
        if (!windowIsComplete(session(), visibleMessages().seen)) void ensureHistory()
      }

      // The diff sits next to the branch, in the left part.
      if (part === "plan") {
        const d = await computeDiff()
        if (gen === generation) setDiff(d)
      }

      if (part === "plan" && CONFIG.show.plan) {
        // O provedor decide a fonte: claude-agent usa o rate limit da assinatura
        // gravado na própria resposta; todo o resto segue o fluxo da Go.
        const isClaude = currentProvider() === "claude-agent"
        if (isClaude && CONFIG.source !== "local") {
          setOfficial(null)
          setOfficialError(null)
          setMeters([])
          const usage = claudeSnapshot()
          if (gen === generation) setClaude(usage)
        } else {
          setClaude(null)
          let officialOk = false
          // O % oficial é do plano inteiro: busca sempre, mesmo sem modelo selecionado.
          if (CONFIG.source === "official" || CONFIG.source === "auto") {
            const r = await fetchOfficialUsage()
            if (gen !== generation) return
            if (r.ok) {
              officialOk = true
              setOfficial(r.usage)
              setOfficialError(null)
              setLastGood({ percent: r.usage.percent, at: r.usage.fetchedAt })
              setMeters([])
            } else {
              setOfficial(null)
              setOfficialError({ failure: { reason: r.reason, status: r.status, noKey: r.noKey }, at: Date.now() })
            }
          } else {
            setOfficial(null)
            setOfficialError(null)
          }

          const fallbackAllowed = !officialOk && CONFIG.source !== "official"
          if (fallbackAllowed && m) {
            const results = await Promise.all(CONFIG.windows.map((w) => fetchWindow(m, w, nowMs)))
            if (gen === generation) setMeters(results.filter((r) => r !== null))
          } else if (fallbackAllowed && gen === generation) {
            setMeters([])
          }
        }
      }
    } finally {
      inFlight = false
      if (queued) {
        queued = false
        // Só repete se o escopo (sessão/modelo/pasta) mudou durante a atualização.
        if (gen !== generation) void refresh(true)
      }
    }
  }

  // Escopo = sessão + pasta + modelo. Mudanças de custo/tokens durante o streaming
  // não invalidam a requisição em voo; trocas de escopo sim.
  let lastScope = ""
  let lastSession = ""
  createEffect(() => {
    const m = model()
    session()
    const scope = `${props.sessionID}\u0000${session()?.location?.directory ?? ""}\u0000${m?.providerID ?? ""}/${m?.id ?? m?.modelID ?? ""}`
    const changed = scope !== lastScope
    if (changed) {
      lastScope = scope
      generation++
    }
    // histórico extra é por sessão: trocou de sessão, descarta o anterior
    if (props.sessionID !== lastSession) {
      lastSession = props.sessionID
      setHistory(null)
      historyAt = 0
    }
    void refresh(changed)
  })

  if (part === "plan" && CONFIG.show.branch) {
    createEffect(() => {
      const loc = location()
      const dir = loc?.directory
      if (!dir || syncedDir === dir) return
      syncedDir = dir
      try {
        void Promise.resolve(ctx.data.location.vcs.sync(loc)).catch(() => {})
      } catch {
        // sem vcs disponível
      }
    })
  }

  const refreshTimer = setInterval(() => void refresh(true), CONFIG.refreshSeconds * 1000)
  onCleanup(() => clearInterval(refreshTimer))

  // A claude-agent response that finishes brings a new rate limit snapshot: apply
  // it right away instead of waiting for the refresh timer. Synchronous, so it
  // never collides with a refresh in flight.
  const liveClaudeKey = createMemo(() => {
    const msgs = liveMessages()
    const usage = claudeUsageFromMessages(msgs)
    // A plan-limit refusal arrives as an error with no payload, so it does not
    // move the snapshot key; including it refreshes the footer when the limit
    // is hit instead of waiting for the next timer tick.
    const errors = lastErrorAt(msgs)
    const tail = errors ? `|err:${errors}` : ""
    if (!usage) return tail ? `err:${errors}` : ""
    return `${usage.observedAt}|${usage.windows.map((w) => `${w.name}:${w.percent}:${w.resetsAt}`).join(",")}${tail}`
  })

  // Who owns the footer can change without a session/folder change (model switch,
  // first reply after a switch, a compaction). Refresh on the transition, but not
  // on mount: the scope effect already did that one.
  let lastProvider: string | undefined
  createEffect(() => {
    const provider = currentProvider() ?? ""
    if (lastProvider === undefined) {
      lastProvider = provider
      return
    }
    if (provider === lastProvider) return
    lastProvider = provider
    void refresh(true)
  })

  createEffect(() => {
    if (!liveClaudeKey() || CONFIG.source === "local") return
    if (currentProvider() !== "claude-agent") return
    const usage = untrack(claudeSnapshot)
    const cur = untrack(claude)
    if (!usage || (cur && cur.observedAt > usage.observedAt)) return
    if (part === "plan") {
      setOfficial(null)
      setOfficialError(null)
      setMeters([])
    }
    setClaude(usage)
  })

  const clock = setInterval(() => setNow(Date.now()), 15_000)
  onCleanup(() => clearInterval(clock))

  // ---------------------------------------------------------------- compact (clique)
  const pathText = createMemo(() => {
    compactTick()
    if (!CONFIG.show.path) return null
    const dir = dirKey()
    const display = displayPath()
    if (!dir || !display) return null
    const levels = pathLevelsFor(dir, display)
    return levelText(currentLevel(pathLevelIndex, dir, levels), dir, display)
  })

  const branchText = createMemo(() => {
    compactTick()
    if (!CONFIG.show.branch) return null
    const b = branch()
    if (!b) return null
    const levels = branchLevelsFor(b)
    // Level is kept per repo, so a new branch keeps the chosen form.
    return branchLevelText(currentLevel(branchLevelIndex, (dirKey() || b), levels), b)
  })

  // Branch and diff collapsed behind the marker for this repo (click on ":").
  const collapsed = createMemo(() => {
    compactTick()
    return !!CONFIG.show.branch && !!branch() && collapsedIndex.has(dirKey())
  })

  function toggleCollapsed(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    const dir = dirKey()
    if (!dir) return
    loadCompactState()
    if (collapsedIndex.has(dir)) collapsedIndex.delete(dir)
    else collapsedIndex.add(dir)
    saveCompactState()
    setCompactTick((x) => x + 1)
  }

  // Official fetch failed (source auto/official): the number becomes a clickable "!".
  // No credential at all is not a failure: keep the documented fallback (~NN%).
  const planFailed = createMemo(
    () =>
      !official() &&
      officialError() !== null &&
      !officialError()!.failure.noKey &&
      (CONFIG.source === "auto" || CONFIG.source === "official"),
  )

  const planText = createMemo(() => {
    if (!CONFIG.show.plan) return null
    // Sessao Claude: as janelas (5h/7d) ficam no slot do custo, a direita.
    if (claude()) return null
    const o = official()
    if (o) return `${Math.max(0, o.percent + (CONFIG.percentBias || 0))}%`
    if (planFailed()) return "!"
    const p = planPct()
    if (p === null) return null
    // Sem dado oficial, o percentual vem do fallback (aproximado): marca com "~".
    return `~${Math.max(0, p + (CONFIG.percentBias || 0))}%`
  })

  const resetText = createMemo(() => {
    if (!CONFIG.show.reset) return null
    const c = claude()
    const at = c?.resetsAt ?? official()?.resetsAt
    if (!at) return null
    return `\u21BB ${fmtDur(at - now())}`
  })

  function isLeftClick(e: any) {
    // `button` pode vir undefined/0/"left" (normal) ou 3 (release em algumas codificações de terminal).
    const b = e?.button
    return b === undefined || b === null || b === 0 || b === 3 || b === "left"
  }

  function clickPath(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    const dir = dirKey()
    const display = displayPath()
    if (!dir || !display || CONFIG.compact.click === "off") return
    const levels = pathLevelsFor(dir, display)
    if (e?.modifiers?.alt) cycleLevel(pathLevelIndex, dir, levels, -1)
    else if (e?.modifiers?.shift && CONFIG.compact.copy) copyText(display)
    else cycleLevel(pathLevelIndex, dir, levels, 1)
  }

  function clickBranch(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    const b = branch()
    if (!b || CONFIG.compact.click === "off") return
    const levels = branchLevelsFor(b)
    if (e?.modifiers?.alt) cycleLevel(branchLevelIndex, (dirKey() || b), levels, -1)
    else if (e?.modifiers?.shift && CONFIG.compact.copy) copyText(b)
    else cycleLevel(branchLevelIndex, (dirKey() || b), levels, 1)
  }

  // ---------------------------------------------------------------- diff scope (clique)
  const diffScope = createMemo(() => {
    compactTick()
    const dir = dirKey()
    if (!dir) return CONFIG.diff.defaultScope
    return diffScopeIndex.get(dir) ?? CONFIG.diff.defaultScope
  })

  function toggleDiffScope(dir: string): void {
    if (!dir) return
    loadCompactState()
    const next = (diffScopeIndex.get(dir) ?? CONFIG.diff.defaultScope) === "feature" ? "working" : "feature"
    diffScopeIndex.set(dir, next)
    saveCompactState()
    setCompactTick((t) => t + 1)
    void refresh(true)
  }

  function clickDiff(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    const dir = dirKey()
    if (!dir) return
    if (e?.modifiers?.shift && CONFIG.compact.copy && diffText()) copyText(diffText()!)
    else toggleDiffScope(dir)
  }

  // Click on the Claude windows in the cost slot: opens the `/claude-usage` dialog.
  function clickClaudeUsage(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    if (!claudeSlotText()) return
    openClaudeUsage(ctx, props.sessionID)
  }

  // Cost of the turn that produced the last completed final answer in this
  // session: every assistant step after the last user message up to the final
  // `finish: "stop"` reply. Recorded cost wins when present; Go sessions record
  // 0, so those steps are priced from the catalog like the footer estimate.
  function lastFinalAnswerUsage(sessionID: string, loc: any): LastAnswerView | null {
    let msgs: any[] = []
    try {
      msgs = ctx.data.session.message.list(sessionID) ?? []
    } catch {
      return null
    }
    let finalIdx = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]
      if (m?.type === "assistant" && m.finish === "stop" && m.tokens) {
        finalIdx = i
        break
      }
    }
    if (finalIdx < 0) return null
    let startIdx = 0
    for (let i = finalIdx - 1; i >= 0; i--) {
      if (msgs[i]?.type === "user") {
        startIdx = i + 1
        break
      }
    }
    let models: any[] = []
    try {
      models = ctx.data.location.model.list(loc) ?? []
    } catch {
      models = []
    }
    let cost = 0
    let estimated = false
    let unknown = false
    let steps = 0
    for (let i = startIdx; i <= finalIdx; i++) {
      const m = msgs[i]
      if (m?.type !== "assistant" || !m.tokens) continue
      steps++
      const real = typeof m.cost === "number" && Number.isFinite(m.cost) && m.cost > 0 ? m.cost : null
      if (real !== null) {
        cost += real
        continue
      }
      estimated = true
      const info = models.find((x: any) => sameModel(m.model, x))
      if (!info) {
        unknown = true
        continue
      }
      cost += pricedCost(m.tokens, info)
    }
    if (steps === 0) return null
    const final = msgs[finalIdx]
    const atRaw = typeof final.time === "number" ? final.time : Number(final.time?.completed ?? final.time?.created ?? 0)
    return {
      cost,
      estimated,
      unknown,
      steps,
      model: final.model?.id ?? final.model?.modelID ?? null,
      at: Number.isFinite(atRaw) && atRaw > 0 ? atRaw : null,
    }
  }

  // Monthly plan dialog: reads the live official signal so it keeps updating
  // while the footer refresh timer runs.
  function goUsageView(): GoUsageView | null {
    const o = official()
    if (!o) return null
    return {
      plan: CONFIG.plan === "go_plus" ? "Go Plus" : "Go",
      percent: o.percent,
      bias: CONFIG.percentBias || 0,
      resetsAt: o.resetsAt,
      sampledAt: o.fetchedAt,
      lastAnswer: lastFinalAnswerUsage(props.sessionID, location()),
    }
  }

  function clickGoUsage(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    const initial = goUsageView()
    if (!initial) return
    openGoUsage(ctx, goUsageView, initial)
  }

  // Click on "!": explains why the official % stopped updating.
  function clickPlanError(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    const err = officialError()
    if (!err) return
    const bias = CONFIG.percentBias || 0
    const lines = [`Reason: ${err.failure.reason}`]
    if (err.failure.status) lines.push(`HTTP: ${err.failure.status}`)
    lines.push(`Credential: ${consoleKeySource()}`)
    lines.push(`Failed at: ${new Date(err.at).toLocaleTimeString()}`)
    const good = lastGood()
    lines.push(
      good
        ? `Last official value: ${Math.max(0, good.percent + bias)}% (${new Date(good.at).toLocaleTimeString()})`
        : "Last official value: none since the plugin loaded",
    )
    const local = planPct()
    if (local !== null) lines.push(`Local estimate: ~${Math.max(0, local + bias)}%`)
    lines.push("")
    lines.push(
      "Fix: create a new API key in OpenCode Console and update the credential (env USAGE_BAR_CONSOLE_KEY, console.key or auth.json).",
    )
    const message = lines.join("\n")
    try {
      void ctx.ui.dialog.alert({ title: "usage-bar: plan % unavailable", message })
    } catch {
      ctx.ui.toast.show({ message, variant: "error" })
    }
  }

  // Switching sessions closes the balloon opened in another one.
  createEffect(() => closeContextTipUnless(props.sessionID))

  const contextWarnOn = createMemo(() => {
    const c = context()
    const limit = CONFIG.contextWarn.tokens
    return !!c && limit > 0 && c.tokens >= limit
  })

  let contextRow: any = null

  // Click on the "!": toggles the small compact/handoff balloon above it.
  function clickContextWarn(e: any) {
    if (!isLeftClick(e)) return
    e?.stopPropagation?.()
    // Anchor on the rendered "!" + number row, not on the mouse: the balloon's
    // right edge lines up with the end of the number, one row above it.
    const row = contextRow
    const right = row ? Number(row.screenX ?? row.x) + Number(row.width) : Number(e?.x ?? 0) + 1
    const y = row ? Number(row.screenY ?? row.y) : Number(e?.y ?? 0)
    toggleContextTip(right, y, props.sessionID, ctx.renderer)
  }

  const contextText = createMemo(() => {
    if (!CONFIG.show.context || !context()) return null
    const c = context()!
    return `${fmtTokens(c.tokens)}${c.pct !== undefined ? ` (${c.pct}%)` : ""}`
  })

  const diffText = createMemo(() => {
    if (!CONFIG.show.diff || !diff()) return null
    const d = diff()!
    const marker = d.scope === "feature" && CONFIG.diff.marker ? ` ${CONFIG.diff.marker}` : ""
    return `(+${d.add} -${d.del}${marker})`
  })

  // Sessao Claude: as janelas do plano ocupam o lugar do custo (`5h 74% · 7d 44%`).
  const claudeSlotText = createMemo(() => {
    const c = claude()
    if (!c || c.windows.length === 0) return null
    const at = now()
    return c.windows
      .map((w: any) => {
        // A window that already reset reads 0% even before the next response
        // replaces the snapshot, the same rule the dialog applies.
        const expired = typeof w.resetsAt === "number" && w.resetsAt <= at
        return `${claudeWindowLabel(w.name)} ${expired ? 0 : w.percent}%`
      })
      .join(" · ")
  })

  const costText = createMemo(() => {
    if (!CONFIG.show.cost) return null
    // Assinatura Claude: sem preco por token, o slot mostra as janelas do plano.
    const claudeText = claudeSlotText()
    if (claudeText) return claudeText
    // Credito pre-pago (abliteration): nenhum custo a mostrar.
    if (HIDDEN_COST_PROVIDERS.includes(providerID())) return null
    // Valor real gravado pelo host; em sessões Go ele é 0 (o gateway reporta 0
    // porque a assinatura cobre a requisição — #58562), então exibimos a
    // estimativa pelo catálogo, marcada com "~". "+" = piso (cauda maior que o
    // histórico disponível), "*" = algum modelo sem preço no catálogo.
    const c = sessionCost()
    const suffix = `${c.partial ? "+" : ""}${c.unknown ? "*" : ""}`
    return `${c.estimated ? "~" : ""}${fmtCost(c.value)}${suffix}`
  })

  const hot = (kind: "path" | "sep" | "branch" | "diff" | "cost") =>
    CONFIG.compact.hover && hover() === kind ? bright : muted

  if (part === "plan") {
    // `/claude-usage`: registered here, not in setup, so the command carries the
    // footer's session id for the context/token line. The layer lives as long as
    // this footer component.
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "usage-bar.claude-usage",
          title: "usage-bar: uso do plano Claude",
          group: "usage-bar",
          palette: true,
          slash: { name: "claude-usage" },
          run: () => openClaudeUsage(ctx, props.sessionID),
        },
      ],
    }))

    return (
      <ErrorBoundary fallback={<text fg={muted} />}>
        <box flexDirection="row">
          {pathText() ? (
            <box
              onMouseOver={() => CONFIG.compact.hover && setHover("path")}
              onMouseOut={() => hover() === "path" && setHover(null)}
              onMouseUp={clickPath}
            >
              <text fg={hot("path")}>{pathText()}</text>
            </box>
          ) : null}
          {/* "folder:branch (diff)". Clicking ":" collapses branch and diff behind
              the marker; clicking the marker expands them again. */}
          {collapsed() ? (
            <box
              onMouseOver={() => CONFIG.compact.hover && setHover("sep")}
              onMouseOut={() => hover() === "sep" && setHover(null)}
              onMouseUp={toggleCollapsed}
            >
              <text fg={hover() === "sep" ? hot("sep") : muted}>{CONFIG.compact.hiddenBranchMarker}</text>
            </box>
          ) : null}
          {!collapsed() && pathText() && branchText() ? (
            <box
              onMouseOver={() => CONFIG.compact.hover && setHover("sep")}
              onMouseOut={() => hover() === "sep" && setHover(null)}
              onMouseUp={toggleCollapsed}
            >
              <text fg={hover() === "sep" ? hot("sep") : muted}>:</text>
            </box>
          ) : null}
          {!collapsed() && branchText() ? (
            <box
              onMouseOver={() => CONFIG.compact.hover && setHover("branch")}
              onMouseOut={() => hover() === "branch" && setHover(null)}
              onMouseUp={clickBranch}
            >
              <text fg={hot("branch")}>{branchText()}</text>
            </box>
          ) : null}
          {!collapsed() && diffText() ? <text fg={muted}> </text> : null}
          {!collapsed() && diffText() ? (
            <box
              onMouseOver={() => CONFIG.compact.hover && setHover("diff")}
              onMouseOut={() => hover() === "diff" && setHover(null)}
              onMouseUp={clickDiff}
            >
              <text fg={hot("diff")}>{diffText()}</text>
            </box>
          ) : null}
          {(pathText() || branchText() || collapsed()) && planText() ? <text fg={muted}>{"  "}</text> : null}
          {planText() ? (
            planFailed() ? (
              <box
                onMouseOver={() => CONFIG.compact.hover && setHover("plan")}
                onMouseOut={() => hover() === "plan" && setHover(null)}
                onMouseUp={clickPlanError}
              >
                <text fg={hover() === "plan" && CONFIG.compact.hover ? bright : danger}>{planText()}</text>
              </box>
            ) : official() ? (
              <box
                onMouseOver={() => CONFIG.compact.hover && setHover("plan")}
                onMouseOut={() => hover() === "plan" && setHover(null)}
                onMouseUp={clickGoUsage}
              >
                <text fg={hover() === "plan" && CONFIG.compact.hover ? bright : muted}>{planText()}</text>
              </box>
            ) : (
              <text fg={muted}>{planText()}</text>
            )
          ) : null}
          {resetText() ? <text fg={muted}>{"  "}</text> : null}
          {resetText() ? <text fg={muted}>{resetText()}</text> : null}
        </box>
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary fallback={<text fg={muted} />}>
      <box flexDirection="row">
        {contextText() ? (
          <box flexDirection="row" ref={(r: any) => (contextRow = r)}>
            {contextWarnOn() ? (
              <box
                onMouseOver={() => CONFIG.compact.hover && setHover("context")}
                onMouseOut={() => hover() === "context" && setHover(null)}
                onMouseUp={clickContextWarn}
              >
                <text fg={hover() === "context" && CONFIG.compact.hover ? bright : warnColor}>!</text>
              </box>
            ) : null}
            <text fg={muted}>{contextText()}</text>
          </box>
        ) : null}
        {contextText() && costText() ? <text fg={muted}>{"  "}</text> : null}
        {costText() ? (
          claudeSlotText() ? (
            <box
              onMouseOver={() => CONFIG.compact.hover && setHover("cost")}
              onMouseOut={() => hover() === "cost" && setHover(null)}
              onMouseUp={clickClaudeUsage}
            >
              <text fg={hover() === "cost" && CONFIG.compact.hover ? bright : muted}>{costText()}</text>
            </box>
          ) : (
            <text fg={muted}>{costText()}</text>
          )
        ) : null}
      </box>
    </ErrorBoundary>
  )
}

// ---------------------------------------------------------------- host fix
// O rodapé nativo do host renderiza "pasta:branch" num <text id="prompt.footer.location">
// dentro de prompt.footer.status. O plugin é dono da linha (pasta/branch no grupo da
// esquerda), então escondemos o elemento nativo (visible=false remove do layout via yoga).
// O host remonta o elemento de tempos em tempos (dica ativa, troca de sessão), por isso
// reaplicamos periodicamente. Se a API interna mudar, o plugin simplesmente não esconde.
function hideBuiltinLocation(context: any): void {
  try {
    const el = context.renderer?.root?.findDescendantById?.("prompt.footer.location")
    if (el && el.visible !== false) el.visible = false
  } catch {
    // API interna do host; falha silenciosa
  }
}

// ---------------------------------------------------------------- plugin
export default Plugin.define({
  id: "opencode.usage-bar",
  setup(context) {
    hideBuiltinLocation(context)
    const hostFixTimer = setInterval(() => hideBuiltinLocation(context), 1000)

    // % do plano no extremo esquerdo da linha
    context.ui.slot({
      prepend: "prompt.footer",
      render: (props) => <UsageBar context={context} sessionID={props.sessionID} part="plan" />,
    })
    // contexto, diff e custo à direita
    context.ui.slot({
      append: "prompt.footer",
      render: (props) => <UsageBar context={context} sessionID={props.sessionID} part="rest" />,
    })

    // Balloon over the "!" context warning, drawn above everything else.
    context.ui.slot({
      append: "app",
      render: () => <ContextTip context={context} />,
    })

    // `/claude-usage` opens a native dialog (see claude-usage-panel.tsx).

    // Fallback de teclado caso o clique não chegue no rodapé (compact.keybinds; null desliga).
    const keys = CONFIG.compact.keybinds
    if (keys.path || keys.branch) {
      context.keymap.layer(() => ({
        commands: [
          ...(keys.path
            ? [
                {
                  id: "usage-bar.compact.path",
                  title: "usage-bar: pasta compacta/expandida",
                  group: "usage-bar",
                  bind: keys.path,
                  run: () => cycleFromKey("path"),
                },
              ]
            : []),
          ...(keys.branch
            ? [
                {
                  id: "usage-bar.compact.branch",
                  title: "usage-bar: branch compacta/expandida",
                  group: "usage-bar",
                  bind: keys.branch,
                  run: () => cycleFromKey("branch"),
                },
              ]
            : []),
          ...(keys.diff
            ? [
                {
                  id: "usage-bar.diff.scope",
                  title: "usage-bar: diff working/feature",
                  group: "usage-bar",
                  bind: keys.diff,
                  run: () => cycleFromKey("diff"),
                },
              ]
            : []),
        ],
      }))
    }

    return () => clearInterval(hostFixTimer)
  },
})
