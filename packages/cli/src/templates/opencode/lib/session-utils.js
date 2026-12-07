import { createRequire } from "node:module"
/* global process */
import { existsSync, readFileSync, readdirSync, statSync } from "fs"
import { join } from "path"
import { execFileSync } from "child_process"
import { platform } from "os"
import { debugLog } from "./trellis-context.js"

const PYTHON_CMD = platform() === "win32" ? "python" : "python3"

const MAX_CONTEXT_CHARS = 4000

function loadTrellisConfig(directory, contextKey = null) {
  const scriptPath = join(directory, ".trellis", "scripts", "get_context.py")
  if (!existsSync(scriptPath)) {
    return { isMonorepo: false, packages: {}, specScope: null, activeTaskPackage: null, defaultPackage: null }
  }
  try {
    const output = execFileSync(PYTHON_CMD, [scriptPath, "--mode", "packages", "--json"], {
      cwd: directory,
      timeout: 5000,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...(contextKey ? { TRELLIS_CONTEXT_ID: contextKey } : {}),
      },
    })
    const data = JSON.parse(output)
    if (data.mode !== "monorepo") {
      return { isMonorepo: false, packages: {}, specScope: null, activeTaskPackage: null, defaultPackage: null }
    }
    const pkgDict = {}
    for (const pkg of (data.packages || [])) {
      pkgDict[pkg.name] = pkg
    }
    return {
      isMonorepo: true,
      packages: pkgDict,
      specScope: data.specScope || null,
      activeTaskPackage: data.activeTaskPackage || null,
      defaultPackage: data.defaultPackage || null,
    }
  } catch (e) {
    debugLog("session", "loadTrellisConfig error:", e.message)
    return { isMonorepo: false, packages: {}, specScope: null, activeTaskPackage: null, defaultPackage: null }
  }
}

function checkLegacySpec(directory, config) {
  if (!config.isMonorepo || Object.keys(config.packages).length === 0) {
    return null
  }

  const specDir = join(directory, ".trellis", "spec")
  if (!existsSync(specDir)) return null

  let hasLegacy = false
  for (const name of ["backend", "frontend"]) {
    if (existsSync(join(specDir, name, "index.md"))) {
      hasLegacy = true
      break
    }
  }
  if (!hasLegacy) return null

  const pkgNames = Object.keys(config.packages).sort()
  const missing = pkgNames.filter(name => !existsSync(join(specDir, name)))

  if (missing.length === 0) return null

  if (missing.length === pkgNames.length) {
    return (
      `[!] Legacy spec structure detected: found \`spec/backend/\` or \`spec/frontend/\` ` +
      `but no package-scoped \`spec/<package>/\` directories.\n` +
      `Monorepo packages: ${pkgNames.join(", ")}\n` +
      `Please reorganize: \`spec/backend/\` -> \`spec/<package>/backend/\``
    )
  }
  return (
    `[!] Partial spec migration detected: packages ${missing.join(", ")} ` +
    `still missing \`spec/<pkg>/\` directory.\n` +
    `Please complete migration for all packages.`
  )
}

function resolveSpecScope(config) {
  if (!config.isMonorepo || Object.keys(config.packages).length === 0) {
    return null
  }

  const { specScope, activeTaskPackage, defaultPackage, packages } = config
  if (specScope == null) return null

  if (specScope === "active_task") {
    if (activeTaskPackage && activeTaskPackage in packages) return new Set([activeTaskPackage])
    if (defaultPackage && defaultPackage in packages) return new Set([defaultPackage])
    return null
  }

  if (Array.isArray(specScope)) {
    const valid = new Set()
    for (const entry of specScope) {
      if (entry in packages) {
        valid.add(entry)
      }
    }
    if (valid.size > 0) return valid
    if (activeTaskPackage && activeTaskPackage in packages) return new Set([activeTaskPackage])
    if (defaultPackage && defaultPackage in packages) return new Set([defaultPackage])
    return null
  }

  return null
}

function collectSpecIndexPaths(directory, allowedPkgs) {
  const specDir = join(directory, ".trellis", "spec")
  const paths = []

  const guidesIndex = join(specDir, "guides", "index.md")
  if (existsSync(guidesIndex)) {
    paths.push(".trellis/spec/guides/index.md")
  }

  if (!existsSync(specDir)) return paths

  try {
    const subs = readdirSync(specDir).filter(name => {
      if (name.startsWith(".") || name === "guides") return false
      try {
        return statSync(join(specDir, name)).isDirectory()
      } catch {
        return false
      }
    }).sort()

    for (const sub of subs) {
      const indexFile = join(specDir, sub, "index.md")
      if (existsSync(indexFile)) {
        paths.push(`.trellis/spec/${sub}/index.md`)
      } else {
        if (allowedPkgs !== null && !allowedPkgs.has(sub)) continue
        try {
          const nested = readdirSync(join(specDir, sub)).filter(name => {
            try {
              return statSync(join(specDir, sub, name)).isDirectory()
            } catch {
              return false
            }
          }).sort()
          for (const layer of nested) {
            const nestedIndex = join(specDir, sub, layer, "index.md")
            if (existsSync(nestedIndex)) {
              paths.push(`.trellis/spec/${sub}/${layer}/index.md`)
            }
          }
        } catch {
          // Ignore directory read errors
        }
      }
    }
  } catch {
    // Ignore spec directory read errors
  }

  return paths
}

function readDeveloper(directory) {
  try {
    const content = readFileSync(join(directory, ".trellis", ".developer"), "utf-8")
    for (const line of content.split(/\r?\n/)) {
      if (line.startsWith("name=")) return line.slice("name=".length).trim()
    }
  } catch {
    // Ignore missing developer file
  }
  return "(not initialized)"
}

function runGit(directory, args) {
  try {
    return execFileSync("git", args, {
      cwd: directory,
      timeout: 3000,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    }).trim()
  } catch {
    return ""
  }
}

function buildStateHeaderLines(ctx) {
  const directory = ctx.directory
  const lines = []
  lines.push(`Developer: ${readDeveloper(directory)}`)

  const branch = runGit(directory, ["branch", "--show-current"]) || "(detached)"
  const dirtyCount = runGit(directory, ["status", "--porcelain"])
    .split(/\r?\n/)
    .filter(line => line.trim()).length
  lines.push(`Git: branch ${branch}; ${dirtyCount === 0 ? "clean" : `dirty ${dirtyCount} paths`}.`)
  return lines
}

function loadKnowledgeCatalog(directory, specIndexPaths) {
  try {
    const script = join(directory, ".trellis", "scripts", "common", "knowledge_catalog.py")
    return execFileSync(PYTHON_CMD, ["-I", "-X", "utf8", script], {
      cwd: directory,
      input: specIndexPaths.join("\n"),
      encoding: "utf8",
      timeout: 3000,
      stdio: ["pipe", "pipe", "pipe"],
    }).trim()
  } catch {
    return "Open .trellis/index.md if present, or the relevant .trellis/spec/ index."
  }
}

function fitLinesWithin(text, limit) {
  if (limit <= 0 || !text) return ""
  if (text.length <= limit) return text
  const kept = []
  let used = 0
  for (const line of text.split("\n")) {
    const extra = line.length + (kept.length ? 1 : 0)
    if (used + extra > limit) break
    kept.push(line)
    used += extra
  }
  return kept.join("\n")
}

function readTaskContext(directory) {
  if (!existsSync(join(directory, ".trellis", ".current-task"))) return null
  try {
    const file = join(directory, ".trellis", "scripts", "task-record.cjs")
    const text = createRequire(file)(file).startupContext(directory)
    return text || null
  } catch (error) {
    debugLog("session", "task restore error:", error.message)
    return "Task recovery failed. Stop affected work; refresh the project and check the task record."
  }
}

export function buildSessionContext(ctx, platformInput = null) {
  const directory = ctx.directory
  const contextKey = typeof ctx.getContextKey === "function"
    ? ctx.getContextKey(platformInput)
    : null

  const config = loadTrellisConfig(directory, contextKey)
  const allowedPkgs = resolveSpecScope(config)
  const specIndexPaths = collectSpecIndexPaths(directory, allowedPkgs)

  const sessionBlock = `<session-context>
mini-trellis SessionStart context. Reuse the supplied summary and selected current task. Read project files only when the current request needs a missing fact.
</session-context>`

  const legacyWarning = checkLegacySpec(directory, config)
  const stateHeader = buildStateHeaderLines(ctx)
  const catalogEntry = loadKnowledgeCatalog(directory, specIndexPaths)
  const taskBody = readTaskContext(directory)

  const guidelinesBlock = [
    "<guidelines>",
    "Memory: read current referenced files first; use `mini-trellis mem docs <query>` for project " +
      "notes. Use `mini-trellis mem search <keyword>` only for a specific missing dialogue fact. If the excerpt answers the question with its " +
      "source and conditions, cite it and stop; use `mini-trellis mem read <ref>` " +
      "only for missing context. Do not repeat a sufficient lookup.\n" +
      "Research and durable rules are read on demand for the current request.\n" +
      "Record a confirmed decision, a rejected approach worth not retrying, or a useful " +
      "handoff with `/mini-trellis:remember` or `python3 ./.trellis/scripts/add_session.py`. " +
      "Do not record every turn, and do not create a git commit unless the user asks.",
    "</guidelines>",
  ].join("\n")

  const readyBlock = `<ready>
Context loaded. Use the supplied summary and current task. Read project knowledge only when the current request needs a missing fact; save only a confirmed decision or a needed handoff.
</ready>`

  const fullState = `<current-state>\n${[...stateHeader, ...(catalogEntry ? [catalogEntry] : [])].join("\n")}\n</current-state>`
  let taskBlock = taskBody ? `<current-task>\n${taskBody}\n</current-task>` : null

  const fullParts = [sessionBlock]
  if (legacyWarning) fullParts.push(`<migration-warning>\n${legacyWarning}\n</migration-warning>`)
  fullParts.push(fullState)
  if (taskBlock) fullParts.push(taskBlock)
  fullParts.push(guidelinesBlock, readyBlock)

  const fullContext = fullParts.join("\n\n")
  if (fullContext.length <= MAX_CONTEXT_CHARS) return fullContext

  const marker = "[mini-trellis context truncated; open .trellis/index.md or .trellis/spec/]"
  const boundedHeader = stateHeader.map(line => (line.length <= 160 ? line : `${line.slice(0, 159)}…`))
  const baseState = `<current-state>\n${boundedHeader.join("\n")}\n</current-state>`
  const joinRequired = (stateText, activeTask) => {
    const blocks = [sessionBlock, stateText]
    if (activeTask) blocks.push(activeTask)
    blocks.push(guidelinesBlock, marker, readyBlock)
    return blocks.join("\n\n")
  }

  // Reserve complete required blocks first so tags and recovery instructions stay intact.
  if (taskBody && joinRequired(baseState, taskBlock).length > MAX_CONTEXT_CHARS) {
    const shellLen = joinRequired(baseState, "<current-task>\n\n</current-task>").length
    const maxBody = Math.max(0, MAX_CONTEXT_CHARS - shellLen)
    let trimmedTask = fitLinesWithin(taskBody, maxBody)
    if (!trimmedTask && maxBody > 0) {
      trimmedTask = taskBody.slice(0, maxBody).trimEnd()
    }
    taskBlock = `<current-task>\n${trimmedTask}\n</current-task>`
  }

  const baseText = joinRequired(baseState, taskBlock)
  const remaining = MAX_CONTEXT_CHARS - baseText.length
  if (remaining > 1 && catalogEntry) {
    const fittedCatalog = fitLinesWithin(catalogEntry, remaining - 1)
    if (fittedCatalog) {
      const stateWithCatalog = `<current-state>\n${[...boundedHeader, fittedCatalog].join("\n")}\n</current-state>`
      return joinRequired(stateWithCatalog, taskBlock)
    }
  }
  if (baseText.length <= MAX_CONTEXT_CHARS) return baseText
  return [sessionBlock, guidelinesBlock, marker, readyBlock].join("\n\n").slice(0, MAX_CONTEXT_CHARS)
}

function getTrellisMetadata(metadata) {
  if (!metadata || typeof metadata !== "object") {
    return {}
  }

  const trellis = metadata.trellis
  if (!trellis || typeof trellis !== "object") {
    return {}
  }

  return trellis
}

function markPartAsSessionStart(part) {
  const metadata = part.metadata && typeof part.metadata === "object"
    ? part.metadata
    : {}
  part.metadata = {
    ...metadata,
    trellis: {
      ...getTrellisMetadata(metadata),
      sessionStart: true,
    },
  }
}

function hasSessionStartMarker(part) {
  if (!part || part.type !== "text" || typeof part.text !== "string") {
    return false
  }

  return getTrellisMetadata(part.metadata).sessionStart === true
}

export function hasInjectedTrellisContext(messages) {
  if (!Array.isArray(messages)) {
    return false
  }

  return messages.some(message => {
    if (!message?.info || message.info.role !== "user" || !Array.isArray(message.parts)) {
      return false
    }

    return message.parts.some(hasSessionStartMarker)
  })
}

export async function hasPersistedInjectedContext(client, directory, sessionID) {
  try {
    const response = await client.session.messages({
      path: { id: sessionID },
      query: { directory },
      throwOnError: true,
    })
    return hasInjectedTrellisContext(response.data || [])
  } catch (error) {
    debugLog(
      "session",
      "Failed to read session history for dedupe:",
      error instanceof Error ? error.message : String(error),
    )
    return false
  }
}

export function markContextInjected(part) {
  markPartAsSessionStart(part)
}
