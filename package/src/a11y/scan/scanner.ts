import { navigationTracker } from '../../NavigationTracker'
import { loadViewShot } from '../../utils/optionalModules'
import {
  type Collected,
  type Fiber,
  ScanTimeout,
  collectNodes,
  fiberFromHostInstance,
  toJson,
} from './reactTree'
import { formatScanReport } from './report'
import { enabledRules, runRules } from './rules'
import { resolveSources } from './source'
import type {
  A11yNode,
  JsonValue,
  Rect,
  RuleFinding,
  RuleOverrides,
  ScanFindingWire,
  ScanPayload,
} from './types'

/** No React commits for this long means the screen has settled (A11Y-2.2). */
export const SETTLE_MS = 500
/** Budget for the synchronous tree walk. */
export const WALK_BUDGET_MS = 50
const MEASURE_TIMEOUT_MS = 300
const UNKNOWN_SCREEN = 'unknown'

/** What the scanner needs from the Mite client. */
export interface ScanHost {
  /**
   * Whether the app's plan tracks findings in the dashboard. While it is
   * false, the scan stays on the device: no findings and no screenshot leave.
   */
  tracksAccessibilityScans(): Promise<boolean>
  /** Resolves to true when the platform stored the scan. */
  sendAccessibilityScan(
    payload: ScanPayload,
    screenshotUri: string | null,
  ): Promise<boolean>
}

export interface AccessibilityScanResult {
  screen: string
  findings: ScanFindingWire[]
  /** True when the platform stored the scan. Always false on the free plan. */
  uploaded: boolean
}

export interface ScannerOptions {
  host: ScanHost
  /** The fiber whose subtree is the app, or null when React internals moved. */
  getRoot: () => Fiber | null
  rules?: () => RuleOverrides | undefined
  platform: string
  measure?: (instance: unknown) => Promise<Rect | null>
  captureScreenshot?: () => Promise<string | null>
  currentScreen?: () => string | null
  windowSize?: () => { width: number; height: number }
}

// Session state, shared by every scanner in this JS context.
const scannedScreens = new Set<string>()
let warnedUnavailable = false

/** Forget the session. For tests. */
export function resetScanSession(): void {
  scannedScreens.clear()
  warnedUnavailable = false
}

function warnScanUnavailable(reason: string): void {
  if (warnedUnavailable) return
  warnedUnavailable = true
  console.warn(`[Mite] Accessibility scan unavailable: ${reason}`)
}

function publicInstance(stateNode: unknown): {
  measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void
} | null {
  if (!stateNode || typeof stateNode !== 'object') return null
  const s = stateNode as Record<string, unknown>
  if (typeof s.measureInWindow === 'function') return s as never
  const canonical = s.canonical as Record<string, unknown> | undefined
  const pub = canonical?.publicInstance as Record<string, unknown> | undefined
  if (pub && typeof pub.measureInWindow === 'function') return pub as never
  const fabric = (globalThis as { nativeFabricUIManager?: Record<string, unknown> })
    .nativeFabricUIManager
  if (s.node && typeof fabric?.measureInWindow === 'function') {
    const measure = fabric.measureInWindow as (
      node: unknown,
      cb: (x: number, y: number, w: number, h: number) => void,
    ) => void
    return { measureInWindow: cb => measure(s.node, cb) }
  }
  return null
}

/** measureInWindow on a host instance, in window points. */
export function measureInWindow(stateNode: unknown): Promise<Rect | null> {
  const target = publicInstance(stateNode)
  if (!target?.measureInWindow) return Promise.resolve(null)
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), MEASURE_TIMEOUT_MS)
    try {
      target.measureInWindow?.((x, y, width, height) => {
        clearTimeout(timer)
        resolve(
          [x, y, width, height].every(Number.isFinite) ? { x, y, width, height } : null,
        )
      })
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

async function captureScreen(): Promise<string | null> {
  const viewShot = loadViewShot()
  if (!viewShot) return null
  try {
    return await viewShot.captureScreen({
      format: 'jpg',
      quality: 0.8,
      result: 'tmpfile',
    })
  } catch {
    return null
  }
}

function findingProps(node: A11yNode): Record<string, JsonValue> {
  const props: Record<string, JsonValue> = {
    element: node.element,
    ...((toJson(node.props) as Record<string, JsonValue>) ?? {}),
  }
  if (node.handlers.length > 0) props.handlers = node.handlers
  if (node.content) props.text = node.content.slice(0, 200)
  if (node.text) props.text_style = toJson(node.text) as JsonValue
  return props
}

/** Findings to wire shape, one per element, rule and source line. */
export function toWireFindings(findings: RuleFinding[]): ScanFindingWire[] {
  const seen = new Set<string>()
  const pathCount = new Map<string, number>()
  const out: ScanFindingWire[] = []
  for (const { ruleId, severity, node, detail } of findings) {
    // Twenty identical rows are one bug in one line of code: send it once.
    const key = `${ruleId}\n${node.componentPath}\n${node.frame ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    // Two different elements with the same owner chain still need two
    // fingerprints, so the second one gets a number.
    const pathKey = `${ruleId}\n${node.componentPath}`
    const n = (pathCount.get(pathKey) ?? 0) + 1
    pathCount.set(pathKey, n)
    const suppression = node.suppressions.find(s => s.rule === ruleId)
    out.push({
      rule_id: ruleId,
      severity,
      component_path: n > 1 ? `${node.componentPath} #${n}` : node.componentPath,
      display_name: node.displayName,
      source: node.source,
      props: findingProps(node),
      rect: node.rect,
      ...(detail ? { detail } : {}),
      ...(suppression ? { suppressed_reason: suppression.reason } : {}),
    })
  }
  return out
}

/**
 * Runs the accessibility scan (A11Y-2.1 to 2.3): waits for the screen to
 * settle, walks the React tree, measures, runs the rules, and prints what it
 * found. All of that happens on the device. The host uploads the result only
 * when the app's plan tracks findings. Development builds only, opt-in.
 */
export class AccessibilityScanner {
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private disposed = false
  private unsubscribeNavigation: (() => void) | null = null

  constructor(private readonly options: ScannerOptions) {}

  start(): void {
    // Ask now, so the answer is there by the time the first screen settles.
    void this.options.host.tracksAccessibilityScans()
    this.unsubscribeNavigation = navigationTracker.subscribe(() => this.noteCommit())
    this.noteCommit()
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribeNavigation?.()
    this.unsubscribeNavigation = null
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = null
  }

  /** Called on every React commit and screen change. Restarts the settle clock. */
  noteCommit(): void {
    if (this.disposed) return
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null
      void this.scan({ force: false })
    }, SETTLE_MS)
  }

  private currentScreen(): string {
    const screen = this.options.currentScreen
      ? this.options.currentScreen()
      : (navigationTracker.getTrail().at(-1)?.screen ?? null)
    return screen?.trim() || UNKNOWN_SCREEN
  }

  /**
   * Scan now. Automatic scans run once per screen per session; `force` is for
   * `mite.scanScreen()` and the dev menu.
   */
  async scan({
    screen: requested,
    force,
  }: {
    screen?: string
    force: boolean
  }): Promise<AccessibilityScanResult | null> {
    if (this.disposed || this.running) return null
    if (this.options.platform !== 'ios' && this.options.platform !== 'android') {
      return null
    }
    const screen = requested?.trim() || this.currentScreen()
    if (!force && scannedScreens.has(screen)) return null
    scannedScreens.add(screen)
    this.running = true
    let payload: ScanPayload | null
    try {
      payload = await this.inspect(screen)
    } catch (err) {
      warnScanUnavailable(err instanceof Error ? err.message : String(err))
      return null
    } finally {
      // Free before the network is involved, so a slow connection never keeps
      // the next screen from being scanned.
      this.running = false
    }
    if (!payload) return null
    console.log(formatScanReport(screen, payload.findings))
    return { screen, findings: payload.findings, uploaded: await this.upload(payload) }
  }

  /** The part of a scan that happens on the device: walk, measure, run rules. */
  private async inspect(screen: string): Promise<ScanPayload | null> {
    const startedAt = Date.now()
    const rules = enabledRules(this.options.rules?.())
    const collected = await this.collect(screen)
    if (!collected) return null
    const { nodes, instances, locate } = collected
    const measure = this.options.measure ?? measureInWindow

    // Touch targets need sizes before the rules run.
    await Promise.all(
      nodes.map(async node => {
        if (node.interactive && !node.hidden)
          node.rect = await measure(instances[node.index])
      }),
    )
    const findings = runRules(nodes, rules)
    for (const { node } of findings) locate(node)
    await Promise.all(
      findings.map(async ({ node }) => {
        if (!node.rect) node.rect = await measure(instances[node.index])
      }),
    )

    const sources = await resolveSources(findings.map(f => f.node.frame))
    findings.forEach((f, i) => {
      f.node.source = sources[i] ?? f.node.source
    })

    if (this.disposed) return null
    return {
      screen,
      platform: this.options.platform as 'ios' | 'android',
      started_at: startedAt,
      duration_ms: Date.now() - startedAt,
      node_count: nodes.length,
      rules_run: rules,
      findings: toWireFindings(findings),
    }
  }

  /**
   * Walk the tree. A walk over budget gets a second try once the app is calmer:
   * a pause in the JS thread, such as the dev menu closing, counts against the
   * budget too, however small the screen is.
   */
  private async collect(screen: string): Promise<Collected | null> {
    const visibleScreen = this.currentScreen()
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1) {
        await new Promise(resolve => setTimeout(resolve, SETTLE_MS))
        if (this.disposed || this.currentScreen() !== visibleScreen) return null
      }
      const root = this.options.getRoot()
      if (!root) {
        warnScanUnavailable(
          'React internals are not where this SDK version expects them.',
        )
        return null
      }
      try {
        return collectNodes(root, {
          deadline: Date.now() + WALK_BUDGET_MS,
          skip: fiber =>
            (fiber.memoizedProps as { nativeID?: string })?.nativeID === ANCHOR_ID,
        })
      } catch (err) {
        if (!(err instanceof ScanTimeout)) throw err
      }
    }
    console.warn(
      `[Mite] Accessibility scan of "${screen}" skipped: the tree walk took over ${WALK_BUDGET_MS} ms.`,
    )
    return null
  }

  /** Send a scan to the dashboard, if the app's plan tracks findings there. */
  private async upload(payload: ScanPayload): Promise<boolean> {
    const { host, windowSize } = this.options
    const visibleScreen = this.currentScreen()
    if (!(await host.tracksAccessibilityScans()) || this.disposed) return false
    // A slow answer can outlast the screen. No picture beats the wrong one.
    const screenshot =
      this.currentScreen() === visibleScreen
        ? await (this.options.captureScreenshot ?? captureScreen)()
        : null
    return await host.sendAccessibilityScan(
      screenshot && windowSize ? { ...payload, viewport: windowSize() } : payload,
      screenshot,
    )
  }
}

/** nativeID of the scanner's own anchor view, left out of every scan. */
export const ANCHOR_ID = 'mite-a11y-scan-anchor'

export { fiberFromHostInstance }
