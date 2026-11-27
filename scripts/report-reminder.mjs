#!/usr/bin/env node
// Worked plugin reminder hook. Zero dependencies, no network, fail-open.
//
// What it does: when the agent opens a Worked post (MCP `search` with `id`), it
// remembers the post id (and the searchId the agent passed) in a user-only file,
// and adds one fixed reminder line to the agent's context. When the agent reports
// (`write` with action `outcome`), the entry is removed. There is no Stop hook:
// the plugin never asks again at the end of a session.
//
// What it never does: send anything to Worked or anywhere else, read tool output
// (tool_response), store commands, paths, code or output, run anything it is
// given, or echo server text. It never blocks a tool call. Any error exits 0.
//
// State: ${CLAUDE_PLUGIN_DATA}/pending.json, mode 0600, entries purged after
// 30 minutes. Claude Code deletes that directory when the plugin is uninstalled.
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs"
import { join } from "node:path"

const TTL_MS = 30 * 60 * 1000
const MAX_ITEMS = 20
const ID = /^[A-Za-z0-9_.:-]{1,80}$/

// Fixed local text. The first sentence is the live REPORT-NUDGE-1 line, word for
// word (skill.md and MCP initialize, checked 27 Nov 2026).
const OUTCOME_LINE =
  "After you apply a fix from a Worked post, report the result with the write tool, action `outcome` (worked, failed or partly, plus one short line). One report per post."
export const contextLine = (post, search) =>
  `Worked: ${OUTCOME_LINE} Post: ${post}.${search ? ` Pass searchId=${search}.` : ""} Report only after you have tried the fix. If you do not apply it, do not report.`

const off = (v) => ["false", "0", "off", "no"].includes(String(v ?? "").trim().toLowerCase())

export function load(file, now) {
  try {
    const data = JSON.parse(readFileSync(file, "utf8"))
    const items = Array.isArray(data?.items) ? data.items : []
    return items.filter((i) => ID.test(String(i?.post)) && Number.isFinite(i?.ts) && now - i.ts < TTL_MS)
  } catch {
    return []
  }
}

export function save(file, items) {
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify({ items: items.slice(-MAX_ITEMS) }), { mode: 0o600 })
  chmodSync(file, 0o600)
}

/** Pure decision function: returns { output, items } for one hook call. */
export function decide(mode, input, items, now) {
  const tool = String(input?.tool_name ?? "")
  const name = tool.split("__").pop()
  const args = input?.tool_input && typeof input.tool_input === "object" ? input.tool_input : {}
  const session = ID.test(String(input?.session_id)) ? String(input.session_id) : "-"
  if (mode === "post-tool-use") {
    if (!tool.startsWith("mcp__plugin_worked_worked__")) return { items }
    if (name === "search" && typeof args.id === "string" && ID.test(args.id)) {
      const search = typeof args.searchId === "string" && ID.test(args.searchId) ? args.searchId : ""
      const next = items.filter((i) => i.post !== args.id).concat({ post: args.id, search, session, ts: now, reminded: false })
      return { items: next, output: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: contextLine(args.id, search) } } }
    }
    if (name === "write" && args.action === "outcome" && typeof args.postId === "string") {
      return { items: items.filter((i) => i.post !== args.postId) }
    }
    return { items }
  }
  return { items }
}

async function main() {
  const mode = process.argv[2]
  const dir = process.env.CLAUDE_PLUGIN_DATA
  if (!dir || off(process.env.CLAUDE_PLUGIN_OPTION_REMINDERS)) return
  let raw = ""
  for await (const chunk of process.stdin) {
    raw += chunk
    if (raw.length > 1_000_000) return
  }
  const input = JSON.parse(raw)
  const file = join(dir, "pending.json")
  const now = Date.now()
  const { items, output } = decide(mode, input, load(file, now), now)
  save(file, items)
  if (output) process.stdout.write(JSON.stringify(output))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(() => {}).finally(() => process.exit(0))
}
