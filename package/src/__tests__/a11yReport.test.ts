import { formatScanReport } from '../a11y/scan/report'
import { RULE_IDS, type ScanFindingWire } from '../a11y/scan/types'

function finding(overrides: Partial<ScanFindingWire> = {}): ScanFindingWire {
  return {
    rule_id: 'name-missing',
    severity: 'error',
    component_path: 'Cart > CartRow > Pressable',
    display_name: 'CartRow',
    source: { file: 'src/CartRow.tsx', line: 42 },
    props: {},
    rect: null,
    ...overrides,
  }
}

describe('formatScanReport', () => {
  it('groups findings by rule, worst first, with one fix per rule', () => {
    const report = formatScanReport('Cart', [
      finding({
        rule_id: 'touch-target',
        severity: 'warning',
        detail: '28 x 28 pt',
        source: null,
      }),
      finding(),
      finding({ component_path: 'Cart > Header > Pressable' }),
      finding({ rule_id: 'image-alt', suppressed_reason: 'Brand logo' }),
    ])
    expect(report).toBe(
      `[Mite] Accessibility scan of "Cart": 2 errors, 1 warning, 1 ignored

Error: Control has no accessible name (name-missing, WCAG 4.1.2)
  - Cart > CartRow > Pressable  src/CartRow.tsx:42
  - Cart > Header > Pressable  src/CartRow.tsx:42
  Fix: add an accessibilityLabel that says what it does, such as "Delete message".

Warning: Touch target is too small (touch-target, WCAG 2.5.8)
  - Cart > CartRow > Pressable  28 x 28 pt
  Fix: make the pressable area at least 44 x 44 pt with padding, minWidth/minHeight or hitSlop.`,
    )
  })

  it('says so when a screen has no problems', () => {
    expect(formatScanReport('Home', [])).toBe(
      '[Mite] Accessibility scan of "Home": no problems found',
    )
  })

  it('has wording for every rule', () => {
    for (const rule_id of RULE_IDS) {
      expect(formatScanReport('Home', [finding({ rule_id })])).toContain('Fix: ')
    }
  })
})
