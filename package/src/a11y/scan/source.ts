import type { SourceLocation } from './types'

/**
 * Parse one stack frame line from V8 ("at Fn (file:1:2)"), Hermes (same
 * shape) or JavaScriptCore ("Fn@file:1:2").
 */
export function parseFrame(frame: string): SourceLocation | null {
  const match =
    /\(?((?:https?:\/\/|file:\/\/|\/|[A-Za-z]:\\)[^()\s]*?):(\d+):(\d+)\)?\s*$/.exec(
      frame,
    ) ?? /@(.*?):(\d+):(\d+)\s*$/.exec(frame)
  if (!match) return null
  const [, file, line, column] = match
  if (!file || !line) return null
  return {
    file: file.replace(/^file:\/\//, ''),
    line: Number(line),
    ...(column ? { column: Number(column) } : {}),
  }
}

interface MetroFrame {
  file?: string
  lineNumber?: number
  column?: number
  methodName?: string
}

type Symbolicate = (
  stack: MetroFrame[],
) => Promise<{ stack: MetroFrame[] } | MetroFrame[]>

function loadSymbolicate(): Symbolicate | null {
  try {
    const mod = require('react-native/Libraries/Core/Devtools/symbolicateStackTrace') as
      | { default?: Symbolicate }
      | Symbolicate
    const fn = typeof mod === 'function' ? mod : mod.default
    return typeof fn === 'function' ? fn : null
  } catch {
    return null
  }
}

let projectRoot: Promise<string | null> | undefined

/** The folder Metro serves, from its status page. */
async function fetchProjectRoot(): Promise<string | null> {
  try {
    const mod = require('react-native/Libraries/Core/Devtools/getDevServer') as {
      default?: () => { url?: string }
    }
    const url = mod.default?.().url
    if (!url) return null
    const response = await fetch(`${url}status`)
    const root = response.headers.get('X-React-Native-Project-Root')
    return root ? decodeURI(root) : null
  } catch {
    return null
  }
}

/** `to` as seen from the folder `from`. Unchanged across Windows drives. */
export function relativePath(from: string, to: string): string {
  const base = from.split(/[\\/]/).filter(Boolean)
  const target = to.split(/[\\/]/).filter(Boolean)
  let shared = 0
  while (shared < base.length && base[shared] === target[shared]) shared++
  if (shared === 0) return to
  return [...base.slice(shared).map(() => '..'), ...target.slice(shared)].join('/')
}

/**
 * Map bundle frames (Metro dev server URLs) to source files and lines, the
 * same way LogBox does. Files are relative to the project, so a finding does
 * not carry the developer's home folder. Frames that are already file paths pass through.
 * Best effort: a frame that cannot be resolved maps to null.
 */
export async function resolveSources(
  frames: Array<string | null>,
): Promise<Array<SourceLocation | null>> {
  const parsed = frames.map(frame => (frame ? parseFrame(frame) : null))
  const remote = parsed
    .map((location, i) => ({ location, i }))
    .filter(({ location }) => location && /^https?:/.test(location.file))
  if (remote.length === 0) {
    return parsed.map(location =>
      location && !/^https?:/.test(location.file) ? location : null,
    )
  }

  const out = parsed.map(location =>
    location && !/^https?:/.test(location.file) ? location : null,
  )
  const symbolicate = loadSymbolicate()
  if (!symbolicate) return out
  try {
    const result = await symbolicate(
      remote.map(({ location }) => ({
        file: location?.file,
        lineNumber: location?.line,
        column: location?.column,
        methodName: '<unknown>',
      })),
    )
    const stack = Array.isArray(result) ? result : result.stack
    projectRoot ??= fetchProjectRoot()
    const root = await projectRoot
    remote.forEach(({ i }, k) => {
      const frame = stack[k]
      if (
        frame?.file &&
        typeof frame.lineNumber === 'number' &&
        !/^https?:/.test(frame.file)
      ) {
        out[i] = {
          file: root ? relativePath(root, frame.file) : frame.file,
          line: frame.lineNumber,
          ...(typeof frame.column === 'number' ? { column: frame.column } : {}),
        }
      }
    })
  } catch {
    // Metro is unreachable, as in a preview build. Findings keep the
    // component path, which agents can search for.
  }
  return out
}
