import { contrastRatio, parseColor } from './color'
import {
  type A11yNode,
  RULE_IDS,
  type RuleFinding,
  type RuleId,
  type RuleOverrides,
} from './types'

/**
 * One pure function per rule (A11Y-2.8). Each takes every collected node on
 * the screen and returns its findings. The platform owns the human title and
 * suggested fix per rule, so only facts live here.
 */
export type Rule = (nodes: readonly A11yNode[]) => RuleFinding[]

const STATEFUL_ROLES: Record<string, 'checked' | 'selected'> = {
  switch: 'checked',
  checkbox: 'checked',
  radio: 'checked',
  tab: 'selected',
}

const GENERIC_LABELS = new Set([
  'button',
  'btn',
  'icon',
  'image',
  'img',
  'picture',
  'photo',
  'click here',
  'tap here',
  'click',
  'tap',
  'here',
  'link',
  'more',
  'label',
  'untitled',
])

const FILE_NAME = /\.(png|jpe?g|gif|svg|webp|heic|pdf)$|^(ic|icon|img|image)[_-]\w/i

export function roleOf(node: A11yNode): string | null {
  return node.props.accessibilityRole ?? node.props.role ?? null
}

/** The label the element itself declares, if any. */
export function explicitLabel(node: A11yNode): string | null {
  const label =
    node.props.accessibilityLabel ?? node.props['aria-label'] ?? node.props.alt ?? null
  return label?.trim() ? label.trim() : null
}

/** What a screen reader announces as the element's name. */
export function accessibleName(node: A11yNode): string | null {
  if (explicitLabel(node)) return explicitLabel(node)
  if (node.props.accessibilityLabelledBy || node.props['aria-labelledby']) return '…'
  return node.content.trim() || null
}

function visible(nodes: readonly A11yNode[]): A11yNode[] {
  return nodes.filter(node => !node.hidden)
}

function finding(
  ruleId: RuleId,
  node: A11yNode,
  severity: RuleFinding['severity'],
  detail?: string,
): RuleFinding {
  return detail === undefined
    ? { ruleId, severity, node }
    : { ruleId, severity, node, detail }
}

export const nameMissing: Rule = nodes =>
  visible(nodes)
    .filter(node => node.interactive && !accessibleName(node))
    .map(node => finding('name-missing', node, 'error'))

export const roleMissing: Rule = nodes =>
  visible(nodes)
    .filter(
      node =>
        node.handlers.length > 0 &&
        node.kind !== 'input' &&
        node.kind !== 'switch' &&
        !roleOf(node),
    )
    .map(node => finding('role-missing', node, 'warning'))

export const imageAlt: Rule = nodes =>
  visible(nodes)
    .filter(
      node =>
        node.kind === 'image' &&
        !node.interactive &&
        // A button speaks for the image inside it. name-missing covers it.
        !node.insideInteractive &&
        node.element !== 'ImageBackground' &&
        !explicitLabel(node),
    )
    .map(node => finding('image-alt', node, 'error'))

export const touchTarget: Rule = nodes =>
  visible(nodes).flatMap(node => {
    // A native switch is sized by the platform, which WCAG 2.5.8 exempts.
    if (!node.interactive || !node.rect || node.kind === 'switch') return []
    const slop = node.hitSlop ?? { top: 0, bottom: 0, left: 0, right: 0 }
    const width = node.rect.width + slop.left + slop.right
    const height = node.rect.height + slop.top + slop.bottom
    const detail = `${Math.round(width)} x ${Math.round(height)} pt`
    if (width < 24 || height < 24) return [finding('touch-target', node, 'error', detail)]
    if (width < 44 || height < 44) {
      return [finding('touch-target', node, 'warning', detail)]
    }
    return []
  })

export const textScaling: Rule = nodes =>
  // Scaling is decided by the outer Text, and hidden text still has to grow
  // for low-vision users who do not use a screen reader.
  nodes.flatMap(node => {
    if (node.kind !== 'text' || node.nestedText || !node.text) return []
    if (node.text.allowFontScaling === false) {
      return [finding('text-scaling', node, 'warning', 'allowFontScaling={false}')]
    }
    const max = node.text.maxFontSizeMultiplier
    if (typeof max === 'number' && max > 0 && max < 2) {
      return [finding('text-scaling', node, 'warning', `maxFontSizeMultiplier=${max}`)]
    }
    return []
  })

export const stateMissing: Rule = nodes =>
  visible(nodes).flatMap(node => {
    const role = roleOf(node)
    const key = role ? STATEFUL_ROLES[role] : undefined
    if (!role || !key) return []
    const state = node.props.accessibilityState ?? {}
    const hasState =
      typeof state[key] === 'boolean' ||
      state[key] === 'mixed' ||
      // A tab that reports `checked` still tells the user which one is on.
      typeof state.checked === 'boolean' ||
      typeof state.selected === 'boolean' ||
      node.props['aria-checked'] !== undefined ||
      node.props['aria-selected'] !== undefined ||
      (node.kind === 'switch' && typeof node.props.value === 'boolean')
    return hasState ? [] : [finding('state-missing', node, 'error', `role="${role}"`)]
  })

export const labelGeneric: Rule = nodes =>
  visible(nodes).flatMap(node => {
    if (!node.interactive && node.kind !== 'image') return []
    const name = node.interactive ? accessibleName(node) : explicitLabel(node)
    if (!name) return []
    const normalized = name
      .toLowerCase()
      .replace(/[.!]+$/, '')
      .trim()
    return GENERIC_LABELS.has(normalized) || FILE_NAME.test(normalized)
      ? [finding('label-generic', node, 'warning', name)]
      : []
  })

export const labelDuplicate: Rule = nodes => {
  const groups = new Map<string, A11yNode[]>()
  for (const node of visible(nodes)) {
    if (!node.interactive) continue
    const name = accessibleName(node)?.toLowerCase()
    if (!name) continue
    groups.set(name, [...(groups.get(name) ?? []), node])
  }
  const findings: RuleFinding[] = []
  for (const group of groups.values()) {
    const seenActions = new Set<number | null>()
    for (const node of group) {
      // Same handler means the same action, such as a tab bar and a header
      // both opening Settings. Only different actions are ambiguous.
      if (seenActions.size > 0 && !seenActions.has(node.actionId)) {
        findings.push(
          finding('label-duplicate', node, 'warning', accessibleName(node) ?? undefined),
        )
      }
      seenActions.add(node.actionId)
    }
  }
  return findings
}

function isLargeText(node: A11yNode): boolean {
  const size = node.text?.fontSize ?? 14
  const weight = node.text?.fontWeight ?? '400'
  const bold = weight === 'bold' || Number(weight) >= 700
  return size >= 24 || (bold && size >= 18.66)
}

export const contrast: Rule = nodes =>
  visible(nodes).flatMap(node => {
    if (node.kind !== 'text' || node.nestedText || !node.content.trim()) return []
    const foreground = parseColor(node.text?.color)
    // Default text colours come from the platform theme and are safe.
    if (!foreground) return []
    if (node.background === null) return []
    if (node.background === 'unresolved') {
      return [finding('contrast', node, 'needs_review', 'background not resolved')]
    }
    const background = parseColor(node.background.color)
    if (!background) {
      return [finding('contrast', node, 'needs_review', 'background not resolved')]
    }
    const ratio = contrastRatio(foreground, background)
    const minimum = isLargeText(node) ? 3 : 4.5
    return ratio < minimum
      ? [finding('contrast', node, 'warning', `contrast ${ratio.toFixed(1)}:1`)]
      : []
  })

export const RULES: Record<RuleId, Rule> = {
  'name-missing': nameMissing,
  'role-missing': roleMissing,
  'image-alt': imageAlt,
  'touch-target': touchTarget,
  'text-scaling': textScaling,
  'state-missing': stateMissing,
  'label-generic': labelGeneric,
  'label-duplicate': labelDuplicate,
  contrast,
}

export function enabledRules(overrides: RuleOverrides = {}): RuleId[] {
  return RULE_IDS.filter(id => overrides[id] !== 'off')
}

/** Run the enabled rules over one screen's nodes. */
export function runRules(nodes: readonly A11yNode[], rules: RuleId[]): RuleFinding[] {
  return rules.flatMap(id => RULES[id](nodes))
}
