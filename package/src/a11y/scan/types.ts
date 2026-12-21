/** The v1 rules (A11Y-2.8), as named in the shared wire contract. */
export const RULE_IDS = [
  'name-missing',
  'role-missing',
  'image-alt',
  'touch-target',
  'text-scaling',
  'state-missing',
  'label-generic',
  'label-duplicate',
  'contrast',
] as const

export type RuleId = (typeof RULE_IDS)[number]

export type Severity = 'error' | 'warning' | 'needs_review'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface SourceLocation {
  file: string
  line: number
  column?: number
}

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

/** What a host element is, for the rules. */
export type HostKind = 'view' | 'text' | 'image' | 'input' | 'switch' | 'other'

/** Text style facts the text and contrast rules read. */
export interface TextFacts {
  /** Explicit colour on the text or inherited from an outer Text. */
  color: string | null
  fontSize: number | null
  fontWeight: string | null
  allowFontScaling: boolean | null
  maxFontSizeMultiplier: number | null
}

/**
 * The background behind an element: an opaque colour, `unresolved` when an
 * image or a translucent layer sits behind it, or null when nothing in the
 * React tree sets one.
 */
export type Background = { color: string } | 'unresolved' | null

/** The accessibility props a host element really has. */
export interface A11yProps {
  accessible?: boolean
  accessibilityLabel?: string
  'aria-label'?: string
  accessibilityLabelledBy?: string | string[]
  'aria-labelledby'?: string
  alt?: string
  accessibilityRole?: string
  role?: string
  accessibilityHint?: string
  accessibilityState?: Record<string, JsonValue>
  'aria-checked'?: boolean | 'mixed'
  'aria-selected'?: boolean
  'aria-disabled'?: boolean
  importantForAccessibility?: string
  accessibilityElementsHidden?: boolean
  'aria-hidden'?: boolean
  /** A native switch's own value, which it announces as its state. */
  value?: boolean
}

export interface Suppression {
  rule: RuleId
  reason: string
}

/**
 * One host element on screen, as the rules see it. Plain data, so rules are
 * pure functions and tests need no device.
 */
export interface A11yNode {
  index: number
  kind: HostKind
  /** The element the developer wrote, such as "Pressable" or "Image". */
  element: string
  /** Owner chain, such as "CheckoutScreen > CartRow > Pressable". */
  componentPath: string
  /** Nearest named app component, such as "CartRow". */
  displayName: string | null
  /** Where the element was written, when the dev build exposes it. */
  source: SourceLocation | null
  /** Raw stack frame for `source`, symbolicated before upload. */
  frame: string | null
  props: A11yProps
  /** Press handler prop names, such as ["onPress"]. */
  handlers: string[]
  /**
   * Same number for elements that share a press handler function, so two
   * buttons that do the same thing are not called duplicates.
   */
  actionId: number | null
  interactive: boolean
  /** Hidden from assistive tech, on itself or by an ancestor. */
  hidden: boolean
  /** Inside an interactive element, which speaks for it. */
  insideInteractive: boolean
  /** A Text inside another Text. Its scaling and colour come from the outer one. */
  nestedText: boolean
  /** Text and labels of the element and everything inside it. */
  content: string
  text: TextFacts | null
  background: Background
  hitSlop: { top: number; bottom: number; left: number; right: number } | null
  suppressions: Suppression[]
  rect: Rect | null
}

export interface RuleFinding {
  ruleId: RuleId
  severity: Severity
  node: A11yNode
  detail?: string
}

/** `accessibilityScan.rules`: turn a rule off by id. */
export type RuleOverrides = Partial<Record<RuleId, 'off' | 'on'>>

/** One finding, as `POST /api/v1/accessibility/scans` takes it. */
export interface ScanFindingWire {
  rule_id: RuleId
  severity: Severity
  component_path: string
  display_name: string | null
  source: SourceLocation | null
  props: Record<string, JsonValue>
  rect: Rect | null
  detail?: string
  suppressed_reason?: string
}

/** The body of `POST /api/v1/accessibility/scans`. */
export interface ScanPayload {
  screen: string
  platform: 'ios' | 'android'
  app_version?: string
  started_at: number
  duration_ms: number
  node_count: number
  rules_run: RuleId[]
  screenshot_storage_id?: string
  /** App window in points, so the dashboard can outline a rect on the screenshot. */
  viewport?: { width: number; height: number }
  findings: ScanFindingWire[]
}

export interface ScanResponse {
  scan_id: string
  findings: Array<{ id: string; status: string }>
  resolved: number
}
