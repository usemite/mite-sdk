import { MiteA11yIgnore, type MiteA11yIgnoreProps } from '../MiteA11yIgnore'
import { parseColor } from './color'
import { parseFrame } from './source'
import type {
  A11yNode,
  A11yProps,
  Background,
  HostKind,
  JsonValue,
  Suppression,
  TextFacts,
} from './types'

/**
 * The one place that knows React internals (fibers). Everything past this
 * module works on plain `A11yNode` data. React changes these internals between
 * versions, so every read here is defensive and a failure means "scan
 * unavailable", never a crash.
 */

export interface Fiber {
  tag: number
  type: unknown
  memoizedProps: unknown
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
  stateNode: unknown
  _debugOwner?: Fiber | null
  _debugStack?: { stack?: string } | string | null
  _debugSource?: { fileName?: string; lineNumber?: number; columnNumber?: number } | null
}

// React's work tags. Stable since React 16, checked against React 19.2.
const FUNCTION_COMPONENT = 0
const CLASS_COMPONENT = 1
const HOST_COMPONENT = 5
const HOST_TEXT = 6
const FORWARD_REF = 11
const MEMO_COMPONENT = 14
const SIMPLE_MEMO_COMPONENT = 15
const OFFSCREEN_COMPONENT = 22
const COMPOSITE_TAGS = new Set([
  FUNCTION_COMPONENT,
  CLASS_COMPONENT,
  FORWARD_REF,
  MEMO_COMPONENT,
  SIMPLE_MEMO_COMPONENT,
])

// React Native's own components. An element they render is attributed to the
// app component that rendered them, which is where a fix goes.
const INTERNAL_COMPONENTS = new Set([
  'View',
  'Text',
  'TextImpl',
  'TextAncestorContext',
  'Image',
  'ImageBackground',
  'Pressable',
  'TouchableOpacity',
  'TouchableHighlight',
  'TouchableWithoutFeedback',
  'TouchableNativeFeedback',
  'Button',
  'Switch',
  'TextInput',
  'InternalTextInput',
  'ScrollView',
  'ScrollViewBase',
  'FlatList',
  'SectionList',
  'VirtualizedList',
  'VirtualizedSectionList',
  'CellRenderer',
  'Modal',
  'SafeAreaView',
  'KeyboardAvoidingView',
  'ActivityIndicator',
  'RefreshControl',
  'StatusBar',
  'AnimatedComponent',
  'MiteA11yIgnore',
])

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'switch',
  'checkbox',
  'radio',
  'tab',
  'togglebutton',
  'menuitem',
  'combobox',
  'adjustable',
  'slider',
  'spinbutton',
  'imagebutton',
])

const A11Y_PROP_KEYS: Array<keyof A11yProps> = [
  'accessible',
  'accessibilityLabel',
  'aria-label',
  'accessibilityLabelledBy',
  'aria-labelledby',
  'alt',
  'accessibilityRole',
  'role',
  'accessibilityHint',
  'accessibilityState',
  'aria-checked',
  'aria-selected',
  'aria-disabled',
  'importantForAccessibility',
  'accessibilityElementsHidden',
  'aria-hidden',
]

const HANDLER_KEYS = ['onPress', 'onLongPress'] as const
// Props a host element gets from React Native's touchables. Without one the
// element cannot be pressed, whatever handler its parent component received.
const TOUCH_HOST_KEYS = ['onClick', 'onResponderRelease', 'onStartShouldSetResponder']

type Props = Record<string, unknown>

export function nameOf(type: unknown): string | null {
  if (typeof type === 'string') return type
  if (!type || (typeof type !== 'function' && typeof type !== 'object')) return null
  const t = type as {
    displayName?: string
    name?: string
    render?: { displayName?: string; name?: string }
    type?: unknown
  }
  if (t.displayName) return t.displayName
  if (t.render) return t.render.displayName || t.render.name || null
  if (t.type) return nameOf(t.type)
  return t.name || null
}

function isInternal(fiber: Fiber): boolean {
  const name = nameOf(fiber.type)
  if (!name) return true
  if (typeof fiber.type === 'string') return true
  if (INTERNAL_COMPONENTS.has(name) || name.startsWith('Animated')) return true
  const file = fiber._debugSource?.fileName
  return typeof file === 'string' && file.includes('/node_modules/')
}

function flattenStyle(style: unknown, out: Props = {}): Props {
  if (Array.isArray(style)) {
    for (const item of style) flattenStyle(item, out)
  } else if (style && typeof style === 'object') {
    Object.assign(out, style)
  }
  return out
}

function hostKind(type: string, props: Props): HostKind {
  if (/TextInput/i.test(type)) return 'input'
  if (/Switch/i.test(type)) return 'switch'
  if (/Text$/.test(type)) return 'text'
  if (/Image/.test(type) || /^RNSVGSvg/.test(type)) return 'image'
  if (type === 'RCTView' || type === 'View') return 'view'
  return typeof props.source === 'object' ? 'image' : 'other'
}

function pickA11yProps(props: Props): A11yProps {
  const out: Record<string, unknown> = {}
  for (const key of A11Y_PROP_KEYS) {
    if (props[key] !== undefined) out[key] = props[key]
  }
  // React Native passes a switch's state as `value` on iOS and `on` on Android.
  const state = props.value ?? props.on
  if (typeof state === 'boolean') out.value = state
  return out as A11yProps
}

function hidesSubtree(props: Props): boolean {
  return (
    props.accessibilityElementsHidden === true ||
    props['aria-hidden'] === true ||
    props.importantForAccessibility === 'no-hide-descendants'
  )
}

function readHitSlop(value: unknown): A11yNode['hitSlop'] {
  if (typeof value === 'number') {
    return { top: value, bottom: value, left: value, right: value }
  }
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const n = (key: string) => (typeof v[key] === 'number' ? (v[key] as number) : 0)
  return { top: n('top'), bottom: n('bottom'), left: n('left'), right: n('right') }
}

function debugFrame(fiber: Fiber): string | null {
  const stack = fiber._debugStack
  const text = typeof stack === 'string' ? stack : stack?.stack
  if (typeof text !== 'string') return null
  const lines = text.split('\n')
  if (/^Error\b/.test(lines[0] ?? '')) lines.shift()
  // The first frame is always the JSX function that made the element. Skip it
  // by position, as React does: Hermes names it "anonymous". The next one is
  // the line in the component that wrote the element.
  for (const line of lines.slice(1)) {
    if (/react-stack-top-frame|jsxDEV|jsxs?\b|createElement|react-jsx/i.test(line)) {
      continue
    }
    if (/node_modules[\\/](react|react-native)[\\/]/.test(line)) continue
    if (line.trim().startsWith('at ') || line.includes('@')) return line.trim()
  }
  return null
}

/** The nearest host elements below `fiber` whose type matches. */
function nearestHosts(fiber: Fiber, type: RegExp, out: Fiber[] = []): Fiber[] {
  for (let child = fiber.child; child; child = child.sibling) {
    if (child.tag !== HOST_COMPONENT) nearestHosts(child, type, out)
    else if (type.test(String(child.type))) out.push(child)
  }
  return out
}

/**
 * The screens a navigator keeps mounted but does not show. Reads the native
 * elements of react-native-screens, which React Navigation and Expo Router
 * both render.
 */
function coveredScreens(navigator: Fiber): Fiber[] {
  const type = String(navigator.type)
  if (/^RNSTabsHost/.test(type)) {
    const { navStateRequest } = navigator.memoizedProps as {
      navStateRequest?: { selectedScreenKey?: string }
    }
    const selected = navStateRequest?.selectedScreenKey
    if (!selected) return []
    return nearestHosts(navigator, /^RNSTabsScreen/).filter(
      tab => (tab.memoizedProps as Props).screenKey !== selected,
    )
  }
  if (!/^RNSScreen(Stack|Container|NavigationContainer)$/.test(type)) return []
  const screens = nearestHosts(navigator, /^RNS(Modal)?Screen$/)
  // 0 is inactive, 1 is below the top or moving, 2 is on top.
  const activity = (screen: Fiber) => {
    const state = (screen.memoizedProps as Props).activityState
    return typeof state === 'number' && state >= 0 ? state : 2
  }
  const highest = Math.max(0, ...screens.map(activity))
  const shown = screens.filter(screen => activity(screen) === highest)
  // Every screen of a native stack counts as active. The last one is on top.
  const current = type === 'RNSScreenStack' ? shown.slice(-1) : shown
  return screens.filter(screen => !current.includes(screen))
}

/** The element the developer wrote: climb past React Native's own components. */
function writtenElement(host: Fiber, chain: Fiber[]): Fiber {
  let fiber = host
  const seen = new Set<Fiber>()
  while (fiber._debugOwner && isInternal(fiber._debugOwner) && !seen.has(fiber)) {
    seen.add(fiber)
    fiber = fiber._debugOwner
  }
  if (fiber !== host || host._debugOwner !== undefined) return fiber
  // Production builds have no owners. The outermost React Native component
  // wrapping the host, such as TouchableOpacity, is the best guess.
  return chain.find(isInternal) ?? host
}

/** Composite ancestors as a linked list, so each step costs O(1). */
interface Ancestry {
  fiber: Fiber
  parent: Ancestry | null
}

function ownerPath(element: Fiber, ancestors: Ancestry | null): string[] {
  const names: string[] = []
  if (element._debugOwner !== undefined) {
    let owner = element._debugOwner
    while (owner && names.length < 8) {
      if (!isInternal(owner)) names.unshift(nameOf(owner.type) as string)
      owner = owner._debugOwner ?? null
    }
  } else {
    for (let a = ancestors; a && names.length < 8; a = a.parent) {
      if (!isInternal(a.fiber)) names.unshift(nameOf(a.fiber.type) as string)
    }
  }
  return names
}

export class ScanTimeout extends Error {
  constructor() {
    super('[Mite] Accessibility tree walk took longer than its time budget')
  }
}

export interface CollectOptions {
  /** `Date.now()`-style clock deadline. The walk throws ScanTimeout past it. */
  deadline?: number
  now?: () => number
  /** Fibers to leave out, such as the scanner's own anchor view. */
  skip?: (fiber: Fiber) => boolean
}

export interface Collected {
  nodes: A11yNode[]
  /** Host instances by node index, for measuring. */
  instances: unknown[]
  /**
   * Fill in the node's `frame` and `source`. Not part of the walk, because
   * reading an element's stack makes the engine format it, and only the nodes
   * with findings need one.
   */
  locate: (node: A11yNode) => void
}

interface Context {
  /** Composites since the nearest host ancestor, innermost last. */
  chain: Fiber[]
  /** Every composite above, innermost first. */
  ancestors: Ancestry | null
  hidden: boolean
  insideInteractive: boolean
  insideText: boolean
  textStyle: Props
  background: Background
  suppressions: Suppression[]
}

/**
 * Walk the fibers under `root` and collect one node per host element.
 * Throws ScanTimeout when the deadline passes.
 */
export function collectNodes(root: Fiber, options: CollectOptions = {}): Collected {
  const now = options.now ?? Date.now
  const nodes: A11yNode[] = []
  const instances: unknown[] = []
  const elements: Fiber[] = []
  const actionIds = new Map<unknown, number>()
  const covered = new Set<Fiber>()
  let visits = 0

  const actionIdOf = (handler: unknown): number | null => {
    if (typeof handler !== 'function') return null
    if (!actionIds.has(handler)) actionIds.set(handler, actionIds.size + 1)
    return actionIds.get(handler) as number
  }

  // Returns the text and labels inside, for the accessible name of an
  // interactive ancestor.
  const visit = (fiber: Fiber, ctx: Context): string[] => {
    visits++
    if (options.deadline !== undefined && visits % 64 === 0 && now() > options.deadline) {
      throw new ScanTimeout()
    }
    if (covered.has(fiber) || options.skip?.(fiber)) return []
    const props = (fiber.memoizedProps ?? {}) as Props

    if (fiber.tag === HOST_TEXT) {
      return typeof fiber.memoizedProps === 'string' ? [fiber.memoizedProps] : []
    }
    if (fiber.tag === OFFSCREEN_COMPONENT && props.mode === 'hidden') return []

    if (COMPOSITE_TAGS.has(fiber.tag)) {
      let suppressions = ctx.suppressions
      if (fiber.type === MiteA11yIgnore) {
        const { rule, reason } = props as unknown as MiteA11yIgnoreProps
        const rules = Array.isArray(rule) ? rule : [rule]
        suppressions = [...suppressions, ...rules.map(r => ({ rule: r, reason }))]
      }
      return visitChildren(fiber, {
        ...ctx,
        chain: [...ctx.chain, fiber],
        ancestors: { fiber, parent: ctx.ancestors },
        suppressions,
      })
    }

    if (fiber.tag !== HOST_COMPONENT || typeof fiber.type !== 'string') {
      return visitChildren(fiber, ctx)
    }
    for (const screen of coveredScreens(fiber)) covered.add(screen)

    const kind = hostKind(fiber.type, props)
    const a11y = pickA11yProps(props)
    const style = flattenStyle(props.style)
    const handlerOwner = [...ctx.chain]
      .reverse()
      .find(c =>
        HANDLER_KEYS.some(k => typeof (c.memoizedProps as Props)?.[k] === 'function'),
      )
    const handlerProps = (handlerOwner?.memoizedProps ?? props) as Props
    const handlers = HANDLER_KEYS.filter(k => typeof handlerProps[k] === 'function')
    const touchable = TOUCH_HOST_KEYS.some(k => typeof props[k] === 'function')
    const role = a11y.accessibilityRole ?? a11y.role
    const interactive =
      (handlers.length > 0 && (touchable || handlerProps === props)) ||
      (role !== undefined && INTERACTIVE_ROLES.has(role))
    const hidden =
      ctx.hidden || hidesSubtree(props) || props.importantForAccessibility === 'no'
    const element = writtenElement(fiber, ctx.chain)
    const elementName = nameOf(element.type) ?? fiber.type
    const owners = ownerPath(element, ctx.ancestors)
    const textStyle = kind === 'text' ? { ...ctx.textStyle, ...style } : ctx.textStyle

    let background = ctx.background
    if (kind === 'image') {
      background = 'unresolved'
    } else if (style.backgroundColor !== undefined) {
      const parsed = parseColor(style.backgroundColor)
      if (!parsed) background = 'unresolved'
      else if (parsed.a >= 1) background = { color: style.backgroundColor as string }
      else if (parsed.a > 0) background = 'unresolved'
    }

    const index = nodes.length
    const node: A11yNode = {
      index,
      kind,
      element: elementName,
      componentPath: [...owners, elementName].join(' > '),
      displayName: owners[owners.length - 1] ?? null,
      source: null,
      frame: null,
      props: a11y,
      handlers,
      actionId: actionIdOf(handlerProps.onPress ?? handlerProps.onLongPress),
      interactive,
      hidden,
      insideInteractive: ctx.insideInteractive,
      nestedText: kind === 'text' && ctx.insideText,
      content: '',
      text:
        kind === 'text'
          ? {
              color: typeof textStyle.color === 'string' ? textStyle.color : null,
              fontSize:
                typeof textStyle.fontSize === 'number' ? textStyle.fontSize : null,
              fontWeight:
                textStyle.fontWeight === undefined ? null : String(textStyle.fontWeight),
              allowFontScaling:
                typeof props.allowFontScaling === 'boolean'
                  ? props.allowFontScaling
                  : null,
              maxFontSizeMultiplier:
                typeof props.maxFontSizeMultiplier === 'number'
                  ? props.maxFontSizeMultiplier
                  : null,
            }
          : null,
      background,
      hitSlop: readHitSlop(
        handlerOwner ? (handlerOwner.memoizedProps as Props).hitSlop : props.hitSlop,
      ),
      suppressions: ctx.suppressions,
      rect: null,
    }
    nodes.push(node)
    instances.push(fiber.stateNode)
    elements.push(element)

    const inner = visitChildren(fiber, {
      ...ctx,
      chain: [],
      hidden: ctx.hidden || hidesSubtree(props),
      insideInteractive: ctx.insideInteractive || interactive,
      insideText: ctx.insideText || kind === 'text',
      textStyle: kind === 'text' ? textStyle : ctx.textStyle,
      background,
    })
    node.content = inner.join(' ').replace(/\s+/g, ' ').trim()
    if (hidesSubtree(props)) return []
    const label =
      node.props.accessibilityLabel ?? node.props['aria-label'] ?? node.props.alt
    return label ? [label] : inner
  }

  const visitChildren = (fiber: Fiber, ctx: Context): string[] => {
    const out: string[] = []
    for (let child = fiber.child; child; child = child.sibling) {
      out.push(...visit(child, ctx))
    }
    return out
  }

  visitChildren(root, {
    chain: [],
    ancestors: null,
    hidden: false,
    insideInteractive: false,
    insideText: false,
    textStyle: {},
    background: null,
    suppressions: [],
  })

  const locate = (node: A11yNode) => {
    node.frame = debugFrame(elements[node.index] as Fiber)
    const local = node.frame ? parseFrame(node.frame) : null
    if (local && !/^https?:/.test(local.file)) node.source = local
  }
  return { nodes, instances, locate }
}

/**
 * The fiber behind a host view's ref, on Fabric (new architecture), Paper
 * (old architecture) and react-test-renderer. Null when React Native moved it.
 */
export function fiberFromHostInstance(instance: unknown): Fiber | null {
  if (!instance || typeof instance !== 'object') return null
  const i = instance as Record<string, unknown>
  const handle =
    i.__internalInstanceHandle ?? i._internalFiberInstanceHandleDEV ?? i._fiber ?? null
  return handle && typeof handle === 'object' && 'tag' in handle
    ? (handle as Fiber)
    : null
}

/**
 * The adapter (A11Y-2.3, T5): from a view rendered inside the scan root, find
 * the root fiber whose children are the app. Null means the scan is
 * unavailable on this React or React Native version.
 */
export function getReactTree(anchor: unknown, rootType: unknown): Fiber | null {
  let fiber = fiberFromHostInstance(anchor)
  let top: Fiber | null = null
  while (fiber) {
    top = fiber
    fiber = fiber.return
  }
  // A host instance can point into the alternate tree, which holds the
  // previous commit. Search down from the root's current tree instead.
  const current = (top?.stateNode as { current?: Fiber } | null)?.current
  return current ? findByType(current, rootType) : null
}

function findByType(root: Fiber, type: unknown): Fiber | null {
  const stack: Fiber[] = [root]
  while (stack.length > 0) {
    const fiber = stack.pop() as Fiber
    if (fiber.type === type) return fiber
    if (fiber.sibling) stack.push(fiber.sibling)
    if (fiber.child) stack.push(fiber.child)
  }
  return null
}

/** Keep only JSON values, for the `props` field of a finding. */
export function toJson(value: unknown, depth = 0): JsonValue | undefined {
  if (value === null) return null
  if (typeof value === 'string') return value.length > 500 ? value.slice(0, 500) : value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (depth > 3) return undefined
  if (Array.isArray(value)) {
    return value
      .map(v => toJson(v, depth + 1))
      .filter((v): v is JsonValue => v !== undefined)
  }
  if (typeof value === 'object') {
    const out: Record<string, JsonValue> = {}
    for (const [k, v] of Object.entries(value as Props)) {
      const json = toJson(v, depth + 1)
      if (json !== undefined) out[k] = json
    }
    return out
  }
  return undefined
}

export type { TextFacts }
