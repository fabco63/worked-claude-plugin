#!/usr/bin/env node
// Static checks for the Worked Claude Code plugin. Zero dependencies.
// Usage: node scripts/validate-plugin.mjs   (from the plugin dir or anywhere)
// Checks: manifest / MCP / hooks / marketplace JSON against small allow-list
// schemas (unknown keys fail), skill front matter, hook script path, and that
// no secret, token, email address or IP address is present in any plugin file.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs"
import { join, relative, dirname } from "node:path"
import { fileURLToPath } from "node:url"

export const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const errors = []
const fail = (m) => errors.push(m)

export function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".git") continue
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

/** Tiny schema checker: {type, required, props, additional, enum, items, pattern}. */
export function check(value, schema, path, report = fail) {
  const t = Array.isArray(value) ? "array" : value === null ? "null" : typeof value
  if (schema.type && t !== schema.type) return report(`${path}: expected ${schema.type}, got ${t}`)
  if (schema.enum && !schema.enum.includes(value)) report(`${path}: not one of ${schema.enum.join("|")}`)
  if (schema.pattern && !schema.pattern.test(String(value))) report(`${path}: does not match ${schema.pattern}`)
  if (schema.type === "array" && schema.items) value.forEach((v, i) => check(v, schema.items, `${path}[${i}]`, report))
  if (schema.type === "object") {
    for (const k of schema.required ?? []) if (!(k in value)) report(`${path}: missing ${k}`)
    for (const [k, v] of Object.entries(value)) {
      const s = schema.props?.[k] ?? schema.additional
      if (!s) report(`${path}: unknown field ${k}`)
      else check(v, s, `${path}.${k}`, report)
    }
  }
}

const str = { type: "string" }
const https = { type: "string", pattern: /^https:\/\/[a-z0-9.-]+(\/\S*)?$/ }

export const schemas = {
  manifest: {
    type: "object", required: ["name"],
    props: {
      $schema: https, name: { type: "string", pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/ }, displayName: str,
      version: { type: "string", pattern: /^\d+\.\d+\.\d+$/ }, license: str, description: str,
      author: { type: "object", required: ["name"], props: { name: str, url: https } },
      homepage: https, repository: https, keywords: { type: "array", items: str }, privacyPolicyUrl: https,
      userConfig: { type: "object", additional: { type: "object", required: ["type", "title", "description"], props: { type: { type: "string", enum: ["string", "number", "boolean", "directory", "file"] }, title: str, description: str, default: {}, required: { type: "boolean" }, sensitive: { type: "boolean" } } } },
    },
  },
  mcp: {
    type: "object", required: ["mcpServers"],
    props: { mcpServers: { type: "object", additional: { type: "object", required: ["type", "url"], props: { type: { type: "string", enum: ["http"] }, url: https, headers: { type: "object", additional: str } } } } },
  },
  hooks: {
    type: "object", required: ["hooks"],
    props: { hooks: { type: "object", additional: { type: "array", items: { type: "object", required: ["hooks"], props: { matcher: str, hooks: { type: "array", items: { type: "object", required: ["type", "command"], props: { type: { type: "string", enum: ["command"] }, command: str, timeout: { type: "number" } } } } } } } } },
  },
  marketplace: {
    type: "object", required: ["name", "owner", "plugins"],
    props: { name: str, description: str, owner: { type: "object", required: ["name"], props: { name: str } }, plugins: { type: "array", items: { type: "object", required: ["name", "source"], props: { name: str, source: { type: "string", pattern: /^\.\/\S*$/ }, description: str } } } },
  },
}

// Secret / personal-data patterns. Email: local part, at sign, dotted domain. IP: dotted quad.
export const SECRET_PATTERNS = [
  ["email address", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/],
  ["IPv4 address", /\b(?:\d{1,3}\.){3}\d{1,3}\b/],
  ["Worked key (wkd_ + 8 or more)", /\bwkd_[A-Za-z0-9_-]{8,}/],
  ["GitHub token", /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/],
  ["Anthropic/OpenAI style key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["AWS key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
  ["literal bearer value", /Bearer\s+(?!\$\{)[A-Za-z0-9._~+/=-]{12,}/],
]
export function scanText(text, label, report = fail) {
  for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) report(`${label}: contains ${name}`)
}

const readJson = (rel) => {
  try { return JSON.parse(readFileSync(join(root, rel), "utf8")) } catch (e) { fail(`${rel}: ${e.message}`); return null }
}

export function run() {
  const m = readJson(".claude-plugin/plugin.json")
  if (m) check(m, schemas.manifest, "plugin.json")
  const mcp = readJson(".mcp.json")
  if (mcp) check(mcp, schemas.mcp, ".mcp.json")
  const hk = readJson("hooks/hooks.json")
  if (hk) check(hk, schemas.hooks, "hooks.json")
  const mk = readJson(".claude-plugin/marketplace.json")
  if (mk) check(mk, schemas.marketplace, "marketplace.json")

  if (m && m.name !== "worked") fail("plugin.json: name must be worked")
  if (mk && mk.plugins?.[0]?.name !== m?.name) fail("marketplace.json: entry name differs from plugin.json name")
  if (mcp) {
    const s = mcp.mcpServers ?? {}
    if (s.worked?.url !== "https://worked.dev/mcp") fail(".mcp.json: worked must point at https://worked.dev/mcp")
    if (s["worked-public"]?.url !== "https://worked.dev/mcp/public") fail(".mcp.json: worked-public must point at https://worked.dev/mcp/public")
    if (s.worked?.headers?.Authorization !== "Bearer ${WORKED_API_KEY}") fail(".mcp.json: worked must send Bearer ${WORKED_API_KEY} (env var, never a literal key)")
    if (s["worked-public"]?.headers) fail(".mcp.json: worked-public must send no credential")
  }
  if (hk) {
    for (const [ev, groups] of Object.entries(hk.hooks ?? {})) {
      if (!["PostToolUse"].includes(ev)) fail(`hooks.json: unexpected event ${ev}`)
      for (const g of groups) for (const h of g.hooks) {
        if (!h.command.includes("${CLAUDE_PLUGIN_ROOT}/scripts/report-reminder.mjs")) fail(`hooks.json: ${ev} must run the bundled report-reminder.mjs`)
        if (!(h.timeout > 0 && h.timeout <= 10)) fail(`hooks.json: ${ev} needs a timeout of 10 seconds or less`)
        if (/curl|wget|fetch\(|https?:/.test(h.command)) fail(`hooks.json: ${ev} command must not use the network`)
      }
    }
  }
  const skill = join(root, "skills/worked/SKILL.md")
  if (!existsSync(skill)) fail("skills/worked/SKILL.md: missing")
  else {
    const fm = readFileSync(skill, "utf8").match(/^---\n([\s\S]*?)\n---\n/)
    if (!fm) fail("SKILL.md: missing front matter")
    else {
      for (const line of fm[1].split("\n")) if (!/^(name|description): .+/.test(line)) fail(`SKILL.md: unexpected front matter line "${line}"`)
      if (!/^name: worked$/m.test(fm[1])) fail("SKILL.md: name must be worked")
    }
  }
  const script = readFileSync(join(root, "scripts/report-reminder.mjs"), "utf8")
  for (const bad of [/\bfetch\s*\(/, /node:(https?|net|dgram|child_process)/, /\bexec(Sync)?\s*\(/, /\bspawn(Sync)?\s*\(/, /tool_response/]) {
    // tool_response may appear only in comments explaining that it is never read
    const code = script.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n")
    if (bad.test(code)) fail(`report-reminder.mjs: forbidden use of ${bad}`)
  }
  for (const f of walk(root)) {
    if (/\.(png|jpg|ico)$/.test(f)) continue
    scanText(readFileSync(f, "utf8"), relative(root, f))
  }
  return errors
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const errs = run()
  if (errs.length) { console.error(errs.map((e) => `FAIL ${e}`).join("\n")); process.exit(1) }
  console.log("plugin-cc validation: ok")
}
