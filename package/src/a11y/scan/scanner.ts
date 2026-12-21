import { navigationTracker } from '../../NavigationTracker'
import { loadViewShot } from '../../utils/optionalModules'
import {
  type Fiber,
  ScanTimeout,
  collectNodes,
  fiberFromHostInstance,
  toJson,
} from './reactTree'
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

/** `unavailable`: this account cannot use the scanner, so stop for the session. */
export type ScanUploadOutcome = 'sent' | 'unavailable' | 'failed'

/** What the scanner needs from the Mite client. */
export interface ScanHost {
  sendAccessibilityScan(
    payload: ScanPayload,
    screenshotUri: string | null,
  ): Promise<ScanUploadOutcome>
  /** False until the platform has accepted a scan, so no screenshot is wasted. */
  wantsScanScreenshot(): boolean
}

export interface AccessibilityScanResult {
  screen: string
  findings: ScanFindingWire[]
  /** True when the platform stored the scan. */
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
let featureUnavailable = false
let warnedUnavailable = false

/** Forget the session. For tests. */
export function resetScanSession(): void {
  scannedScreens.clear()
  featureUnavailable = false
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
 * settle, walks the React tree, measures, runs the rules, and hands the
 * result to the host for upload. Development builds only, opt-in.
 */
export class AccessibilityScanner {
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private disposed = false
  private unsubscribeNavigation: (() => void) | null = null

  constructor(private readonly options: ScannerOptions) {}

  start(): void {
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
    if (this.disposed || featureUnavailable) return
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
    if (this.disposed || featureUnavailable || this.running) return null
    if (this.options.platform !== 'ios' && this.options.platform !== 'android') {
      return null
    }
    const screen = requested?.trim() || this.currentScreen()
    if (!force && scannedScreens.has(screen)) return null
    scannedScreens.add(screen)
    this.running = true
    try {
      return await this.runScan(screen)
    } catch (err) {
      warnScanUnavailable(err instanceof Error ? err.message : String(err))
      return null
    } finally {
      this.running = false
    }
  }

  private async runScan(screen: string): Promise<AccessibilityScanResult | null> {
    const startedAt = Date.now()
    const root = this.options.getRoot()
    if (!root) {
      warnScanUnavailable('React internals are not where this SDK version expects them.')
      return null
    }

    const rules = enabledRules(this.options.rules?.())
    let collected: ReturnType<typeof collectNodes>
    try {
      collected = collectNodes(root, {
        deadline: Date.now() + WALK_BUDGET_MS,
        skip: fiber =>
          (fiber.memoizedProps as { nativeID?: string })?.nativeID === ANCHOR_ID,
      })
    } catch (err) {
      if (!(err instanceof ScanTimeout)) throw err
      console.warn(
        `[Mite] Accessibility scan of "${screen}" skipped: the tree walk took over ${WALK_BUDGET_MS} ms.`,
      )
      return null
    }
    const { nodes, instances } = collected
    const measure = this.options.measure ?? measureInWindow

    // Touch targets need sizes before the rules run.
    await Promise.all(
      nodes.map(async node => {
        if (node.interactive && !node.hidden)
          node.rect = await measure(instances[node.index])
      }),
    )
    const findings = runRules(nodes, rules)
    await Promise.all(
      findings.map(async ({ node }) => {
        if (!node.rect) node.rect = await measure(instances[node.index])
      }),
    )

    const sources = await resolveSources(findings.map(f => f.node.frame))
    findings.forEach((f, i) => {
      f.node.source = sources[i] ?? f.node.source
    })

    const wire = toWireFindings(findings)
    if (this.disposed) return null
    const rules_run = rules
    const host = this.options.host
    const screenshot = host.wantsScanScreenshot()
      ? await (this.options.captureScreenshot ?? captureScreen)()
      : null
    const payload: ScanPayload = {
      screen,
      platform: this.options.platform as 'ios' | 'android',
      started_at: startedAt,
      duration_ms: Date.now() - startedAt,
      node_count: nodes.length,
      rules_run,
      ...(screenshot && this.options.windowSize
        ? { viewport: this.options.windowSize() }
        : {}),
      findings: wire,
    }
    const outcome = await host.sendAccessibilityScan(payload, screenshot)
    if (outcome === 'unavailable') {
      // The account does not have the feature. Stay quiet for the session.
      featureUnavailable = true
      this.dispose()
    }
    return { screen, findings: wire, uploaded: outcome === 'sent' }
  }
}

/** nativeID of the scanner's own anchor view, left out of every scan. */
export const ANCHOR_ID = 'mite-a11y-scan-anchor'

export { fiberFromHostInstance }
