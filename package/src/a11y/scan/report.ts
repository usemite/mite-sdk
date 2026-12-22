import type { RuleId, ScanFindingWire, Severity } from './types'

/**
 * What the dev console says about a rule. The dashboard has longer wording of
 * its own, so these stay short enough to scan in a terminal.
 */
const RULE_TEXT: Record<RuleId, { title: string; wcag: string; fix: string }> = {
  'name-missing': {
    title: 'Control has no accessible name',
    wcag: '4.1.2',
    fix: 'add an accessibilityLabel that says what it does, such as "Delete message".',
  },
  'role-missing': {
    title: 'Pressable has no role',
    wcag: '4.1.2',
    fix: 'add accessibilityRole, such as "button", "link" or "switch".',
  },
  'image-alt': {
    title: 'Image has no text alternative',
    wcag: '1.1.1',
    fix: 'describe it with accessibilityLabel, or set accessible={false} if it is decorative.',
  },
  'touch-target': {
    title: 'Touch target is too small',
    wcag: '2.5.8',
    fix: 'make the pressable area at least 44 x 44 pt with padding, minWidth/minHeight or hitSlop.',
  },
  'text-scaling': {
    title: "Text can't scale",
    wcag: '1.4.4',
    fix: 'remove allowFontScaling={false}, and set maxFontSizeMultiplier to 2 or more.',
  },
  'state-missing': {
    title: 'Toggle has no state',
    wcag: '4.1.2',
    fix: 'pass accessibilityState, such as { checked: isOn } or { selected: isActive }.',
  },
  'label-generic': {
    title: 'Label is too generic',
    wcag: '2.4.6',
    fix: 'name the action or content, such as "Add to cart" instead of "button".',
  },
  'label-duplicate': {
    title: 'Two controls share one label',
    wcag: '2.4.6',
    fix: 'say what is different in each, such as "Remove apples" and "Remove pears".',
  },
  contrast: {
    title: 'Text contrast is too low',
    wcag: '1.4.3',
    fix: 'aim for a ratio of at least 4.5:1, or 3:1 for large text.',
  },
}

const SEVERITIES: Array<{ id: Severity; heading: string; count: (n: number) => string }> =
  [
    { id: 'error', heading: 'Error', count: n => `${n} error${n === 1 ? '' : 's'}` },
    {
      id: 'warning',
      heading: 'Warning',
      count: n => `${n} warning${n === 1 ? '' : 's'}`,
    },
    { id: 'needs_review', heading: 'Needs review', count: n => `${n} to review` },
  ]

function describe(finding: ScanFindingWire): string {
  const { source } = finding
  return [
    finding.component_path,
    finding.detail,
    source ? `${source.file}:${source.line}` : null,
  ]
    .filter(Boolean)
    .join('  ')
}

/**
 * One scan as text for the dev console: worst first, one block per rule, so
 * its fix is said once however many elements need it.
 */
export function formatScanReport(screen: string, findings: ScanFindingWire[]): string {
  const shown = findings.filter(f => f.suppressed_reason === undefined)
  const ignored = findings.length - shown.length
  const ignoredNote = ignored > 0 ? `, ${ignored} ignored` : ''
  const heading = `[Mite] Accessibility scan of "${screen}"`
  if (shown.length === 0) return `${heading}: no problems found${ignoredNote}`

  const counts: string[] = []
  const blocks: string[] = []
  for (const severity of SEVERITIES) {
    const group = shown.filter(f => f.severity === severity.id)
    if (group.length === 0) continue
    counts.push(severity.count(group.length))
    for (const ruleId of new Set(group.map(f => f.rule_id))) {
      const rule = RULE_TEXT[ruleId]
      blocks.push(
        [
          `${severity.heading}: ${rule.title} (${ruleId}, WCAG ${rule.wcag})`,
          ...group.filter(f => f.rule_id === ruleId).map(f => `  - ${describe(f)}`),
          `  Fix: ${rule.fix}`,
        ].join('\n'),
      )
    }
  }
  return `${heading}: ${counts.join(', ')}${ignoredNote}\n\n${blocks.join('\n\n')}`
}
