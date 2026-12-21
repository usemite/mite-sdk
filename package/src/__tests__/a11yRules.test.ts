import { contrastRatio, parseColor } from '../a11y/scan/color'
import {
  contrast,
  enabledRules,
  imageAlt,
  labelDuplicate,
  labelGeneric,
  nameMissing,
  roleMissing,
  stateMissing,
  textScaling,
  touchTarget,
} from '../a11y/scan/rules'
import type { A11yNode } from '../a11y/scan/types'

let nextIndex = 0

function node(overrides: Partial<A11yNode> = {}): A11yNode {
  return {
    index: nextIndex++,
    kind: 'view',
    element: 'View',
    componentPath: 'Screen > View',
    displayName: 'Screen',
    source: null,
    frame: null,
    props: {},
    handlers: [],
    actionId: null,
    interactive: false,
    hidden: false,
    insideInteractive: false,
    nestedText: false,
    content: '',
    text: null,
    background: null,
    hitSlop: null,
    suppressions: [],
    rect: null,
    ...overrides,
  }
}

function button(overrides: Partial<A11yNode> = {}): A11yNode {
  return node({
    element: 'Pressable',
    handlers: ['onPress'],
    actionId: 1,
    interactive: true,
    props: { accessibilityRole: 'button', accessibilityLabel: 'Delete message' },
    rect: { x: 0, y: 0, width: 48, height: 48 },
    ...overrides,
  })
}

function text(content: string, facts: Partial<NonNullable<A11yNode['text']>> = {}) {
  return node({
    kind: 'text',
    element: 'Text',
    content,
    text: {
      color: null,
      fontSize: 16,
      fontWeight: null,
      allowFontScaling: null,
      maxFontSizeMultiplier: null,
      ...facts,
    },
  })
}

const ids = (findings: { ruleId: string; severity: string }[]) =>
  findings.map(f => `${f.ruleId}:${f.severity}`)

describe('name-missing', () => {
  it('flags a pressable with no label and no text', () => {
    expect(
      ids(nameMissing([button({ props: { accessibilityRole: 'button' } })])),
    ).toEqual(['name-missing:error'])
  })
  it('passes a pressable named by its label or its text', () => {
    expect(nameMissing([button()])).toEqual([])
    expect(nameMissing([button({ props: {}, content: 'Save' })])).toEqual([])
  })
  it('ignores hidden elements', () => {
    expect(nameMissing([button({ props: {}, hidden: true })])).toEqual([])
  })
})

describe('role-missing', () => {
  it('flags a press handler with no role', () => {
    expect(ids(roleMissing([button({ props: { accessibilityLabel: 'Save' } })]))).toEqual(
      ['role-missing:warning'],
    )
  })
  it('accepts accessibilityRole or role', () => {
    expect(roleMissing([button()])).toEqual([])
    expect(
      roleMissing([button({ props: { role: 'link', accessibilityLabel: 'Help' } })]),
    ).toEqual([])
  })
})

describe('image-alt', () => {
  it('flags an image with no label', () => {
    expect(ids(imageAlt([node({ kind: 'image', element: 'Image' })]))).toEqual([
      'image-alt:error',
    ])
  })
  it('passes a labelled, hidden or button-owned image', () => {
    expect(
      imageAlt([
        node({
          kind: 'image',
          element: 'Image',
          props: { accessibilityLabel: 'Avatar' },
        }),
        node({ kind: 'image', element: 'Image', props: { alt: 'Chart of sales' } }),
        node({ kind: 'image', element: 'Image', hidden: true }),
        node({ kind: 'image', element: 'Image', insideInteractive: true }),
      ]),
    ).toEqual([])
  })
})

describe('touch-target', () => {
  it('is an error under 24 pt and a warning under 44 pt', () => {
    const tiny = button({ rect: { x: 0, y: 0, width: 20, height: 20 } })
    const small = button({ rect: { x: 0, y: 0, width: 32, height: 32 } })
    const findings = touchTarget([tiny, small])
    expect(ids(findings)).toEqual(['touch-target:error', 'touch-target:warning'])
    expect(findings[0]?.detail).toBe('20 x 20 pt')
  })
  it('passes 44 pt, a platform-sized switch, or a smaller target with enough hitSlop', () => {
    expect(touchTarget([button()])).toEqual([])
    expect(
      touchTarget([
        button({ kind: 'switch', rect: { x: 0, y: 0, width: 51, height: 31 } }),
      ]),
    ).toEqual([])
    expect(
      touchTarget([
        button({
          rect: { x: 0, y: 0, width: 24, height: 24 },
          hitSlop: { top: 10, bottom: 10, left: 10, right: 10 },
        }),
      ]),
    ).toEqual([])
  })
})

describe('text-scaling', () => {
  it('flags allowFontScaling={false} and a multiplier under 2', () => {
    expect(
      ids(
        textScaling([
          text('Total', { allowFontScaling: false }),
          text('Total', { maxFontSizeMultiplier: 1.2 }),
        ]),
      ),
    ).toEqual(['text-scaling:warning', 'text-scaling:warning'])
  })
  it('passes default text and a multiplier of 2 or more', () => {
    expect(
      textScaling([text('Total'), text('Total', { maxFontSizeMultiplier: 2 })]),
    ).toEqual([])
  })
})

describe('state-missing', () => {
  it('flags a checkbox or tab with no state', () => {
    expect(
      ids(
        stateMissing([
          button({
            props: { accessibilityRole: 'checkbox', accessibilityLabel: 'Agree' },
          }),
          button({ props: { role: 'tab', accessibilityLabel: 'Home' } }),
        ]),
      ),
    ).toEqual(['state-missing:error', 'state-missing:error'])
  })
  it('passes matching accessibilityState or aria props', () => {
    expect(
      stateMissing([
        button({
          props: {
            accessibilityRole: 'checkbox',
            accessibilityLabel: 'Agree',
            accessibilityState: { checked: false },
          },
        }),
        button({
          props: { accessibilityRole: 'tab', accessibilityState: { selected: true } },
        }),
        button({ props: { role: 'switch', 'aria-checked': true } }),
      ]),
    ).toEqual([])
  })
})

describe('label-generic', () => {
  it('flags generic words and file names', () => {
    expect(
      ids(
        labelGeneric([
          button({
            props: { accessibilityRole: 'button', accessibilityLabel: 'Button' },
          }),
          button({
            props: { accessibilityRole: 'button', accessibilityLabel: 'ic_trash.png' },
          }),
          button({ props: { accessibilityRole: 'button' }, content: 'Click here' }),
        ]),
      ),
    ).toEqual(['label-generic:warning', 'label-generic:warning', 'label-generic:warning'])
  })
  it('passes a label that names the action', () => {
    expect(labelGeneric([button()])).toEqual([])
  })
})

describe('label-duplicate', () => {
  it('flags the second element with the same label and a different action', () => {
    const findings = labelDuplicate([button({ actionId: 1 }), button({ actionId: 2 })])
    expect(ids(findings)).toEqual(['label-duplicate:warning'])
    expect(findings[0]?.detail).toBe('Delete message')
  })
  it('passes the same label on the same action, and different labels', () => {
    expect(labelDuplicate([button({ actionId: 1 }), button({ actionId: 1 })])).toEqual([])
    expect(
      labelDuplicate([
        button(),
        button({
          actionId: 2,
          props: { accessibilityRole: 'button', accessibilityLabel: 'Edit' },
        }),
      ]),
    ).toEqual([])
  })
})

describe('contrast', () => {
  it('warns under 4.5:1, or 3:1 for large text', () => {
    const findings = contrast([
      { ...text('Faint', { color: '#999999' }), background: { color: '#FFFFFF' } },
      {
        ...text('Big', { color: '#8A8A8A', fontSize: 24 }),
        background: { color: '#FFFFFF' },
      },
    ])
    expect(ids(findings)).toEqual(['contrast:warning'])
    expect(findings[0]?.detail).toBe('contrast 2.8:1')
  })
  it('asks for review when the background is an image', () => {
    expect(
      ids(
        contrast([
          { ...text('Over photo', { color: '#FFFFFF' }), background: 'unresolved' },
        ]),
      ),
    ).toEqual(['contrast:needs_review'])
  })
  it('passes readable text and text with platform colours', () => {
    expect(
      contrast([
        { ...text('Readable', { color: '#333333' }), background: { color: '#FFFFFF' } },
        { ...text('Default colour'), background: { color: '#FFFFFF' } },
        { ...text('No background', { color: '#999999' }), background: null },
      ]),
    ).toEqual([])
  })
})

describe('colour maths', () => {
  it('matches the WCAG reference ratios', () => {
    const white = parseColor('#fff')
    const black = parseColor('black')
    if (!white || !black) throw new Error('parse failed')
    expect(contrastRatio(black, white)).toBeCloseTo(21, 1)
    expect(contrastRatio(parseColor('rgb(118, 118, 118)') ?? white, white)).toBeCloseTo(
      4.54,
      1,
    )
    expect(parseColor({ semantic: 'label' })).toBeNull()
  })
})

describe('enabledRules', () => {
  it('drops rules turned off', () => {
    expect(enabledRules({ 'touch-target': 'off' })).not.toContain('touch-target')
    expect(enabledRules()).toHaveLength(9)
  })
})
