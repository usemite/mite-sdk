import path from 'node:path'
import type { ReactNode } from 'react'
import { scanElement } from './a11yTestUtils'

/**
 * The fixture screens live in the example app (T1). Each violation screen
 * must produce exactly one finding, of its rule, and the compliant screen
 * none (A11Y-2.8 acceptance).
 *
 * The real fiber walker runs here, on react-test-renderer's fibers, over the
 * jest stand-in for react-native. Sizes come from each element's style; on a
 * device they come from measureInWindow.
 */
interface Fixture {
  id: string
  rule: string | null
  Screen: () => ReactNode
}

const { FIXTURES } = require(
  path.resolve(__dirname, '../../../example/a11y-fixtures/fixtures'),
) as { FIXTURES: Fixture[] }

describe('accessibility fixtures', () => {
  it('has one screen per rule plus a compliant screen', () => {
    expect(FIXTURES.map(f => f.id).sort()).toEqual(
      [
        'compliant',
        'contrast',
        'image-alt',
        'label-duplicate',
        'label-generic',
        'name-missing',
        'role-missing',
        'state-missing',
        'text-scaling',
        'touch-target',
      ].sort(),
    )
  })

  it.each(FIXTURES.filter(f => f.rule).map(f => [f.id, f] as const))(
    '%s screen produces exactly one finding of its rule',
    (_id, fixture) => {
      const { findings } = scanElement(<fixture.Screen />)
      expect(findings.map(f => f.ruleId)).toEqual([fixture.rule])
      const node = findings[0]?.node
      expect(node?.source?.file).toMatch(/example\/a11y-fixtures\/fixtures\.tsx$/)
    },
  )

  it('compliant screen produces no findings', () => {
    const compliant = FIXTURES.find(f => f.id === 'compliant') as Fixture
    const { findings } = scanElement(<compliant.Screen />)
    expect(findings.map(f => `${f.ruleId} at ${f.node.componentPath}`)).toEqual([])
  })
})
