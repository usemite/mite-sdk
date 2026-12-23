import { readFileSync } from 'node:fs'
import { type ReactElement, type ReactNode, createElement } from 'react'
import { Image, Platform, Pressable, Switch, Text, View } from 'react-native'
import { MiteA11yIgnore } from '../a11y/MiteA11yIgnore'
import {
  type Fiber,
  ScanTimeout,
  collectNodes,
  getReactTree,
} from '../a11y/scan/reactTree'
import type { A11yNode } from '../a11y/scan/types'
import { render, rootFiber, scanElement } from './a11yTestUtils'

function CartRow({ onDelete }: { onDelete: () => void }) {
  return (
    <Pressable onPress={onDelete} style={{ width: 48, height: 48 }}>
      <Image source={{ uri: 'trash.png' }} />
    </Pressable>
  )
}

function CheckoutScreen() {
  return (
    <View>
      <Text>Cart</Text>
      <CartRow onDelete={() => {}} />
    </View>
  )
}

describe('collectNodes on real fibers', () => {
  it('attributes a touchable to the app component and line that wrote it', () => {
    const { findings } = scanElement(<CheckoutScreen />)
    const missing = findings.filter(f => f.ruleId === 'name-missing')

    expect(missing).toHaveLength(1)
    const node = missing[0]?.node
    expect(node?.element).toBe('Pressable')
    expect(node?.displayName).toBe('CartRow')
    expect(node?.componentPath).toBe('CheckoutScreen > CartRow > Pressable')
    expect(node?.handlers).toEqual(['onPress'])
    expect(node?.source?.file).toMatch(/a11yCollector\.test\.tsx$/)
    // The line of `<Pressable` inside CartRow.
    const lines = readFileSync(__filename, 'utf8').split('\n')
    expect(lines[(node?.source?.line ?? 0) - 1]).toContain(
      '<Pressable onPress={onDelete}',
    )
  })

  it('skips the JSX function Hermes calls anonymous', () => {
    const renderer = render(<CheckoutScreen />)
    const root = rootFiber(renderer)
    const bundle = 'http://localhost:8081/index.bundle?platform=ios'
    const rename = (fiber: Fiber | null): void => {
      for (let f = fiber; f; f = f.sibling) {
        f._debugStack = {
          stack: [
            'Error: react-stack-top-frame',
            `    at anonymous (${bundle}:333:28)`,
            `    at CartRow (${bundle}:9120:40)`,
            `    at react_stack_bottom_frame (${bundle}:777:10)`,
          ].join('\n'),
        }
        rename(f.child)
      }
    }
    rename(root)
    const { nodes, locate } = collectNodes(root)
    const button = nodes.find(n => n.interactive) as A11yNode
    expect(button.frame).toBeNull()
    locate(button)
    expect(button.frame).toContain('9120:40')
  })

  it('falls back to the component tree when the build has no owners', () => {
    const renderer = render(<CheckoutScreen />)
    const strip = (fiber: Fiber | null): void => {
      for (let f = fiber; f; f = f.sibling) {
        f._debugOwner = undefined
        f._debugStack = undefined
        strip(f.child)
      }
    }
    const root = rootFiber(renderer)
    strip(root)
    const button = collectNodes(root).nodes.find(n => n.interactive)
    expect(button?.componentPath).toBe('CheckoutScreen > CartRow > Pressable')
    expect(button?.displayName).toBe('CartRow')
    expect(button?.source).toBeNull()
  })

  it('does not flag an icon inside a button as a missing image label', () => {
    const { findings } = scanElement(<CheckoutScreen />)
    expect(findings.filter(f => f.ruleId === 'image-alt')).toEqual([])
  })

  it('takes the accessible name from text inside', () => {
    const { nodes } = scanElement(
      <Pressable accessibilityRole="button" onPress={() => {}}>
        <Text>Delete message</Text>
      </Pressable>,
    )
    const button = nodes.find(n => n.interactive)
    expect(button?.content).toBe('Delete message')
  })

  it('marks findings under MiteA11yIgnore with the reason', () => {
    const { findings } = scanElement(
      <MiteA11yIgnore reason="Brand logo" rule="image-alt">
        <Image source={{ uri: 'logo.png' }} />
      </MiteA11yIgnore>,
    )
    expect(findings).toHaveLength(1)
    expect(findings[0]?.node.suppressions).toEqual([
      { rule: 'image-alt', reason: 'Brand logo' },
    ])
  })

  it('treats a hidden subtree as hidden', () => {
    const { findings } = scanElement(
      <View accessibilityElementsHidden>
        <Image source={{ uri: 'decoration.png' }} />
      </View>,
    )
    expect(findings).toEqual([])
  })

  it.each(['ios', 'android'] as const)(
    'reads a native switch value as its state on %s',
    os => {
      const platform = jest.replaceProperty(Platform, 'OS', os)
      const { findings } = scanElement(
        <Switch accessibilityLabel="Notifications" onValueChange={() => {}} value />,
      )
      platform.restore()
      expect(findings.filter(f => f.ruleId === 'state-missing')).toEqual([])
    },
  )

  it('stops at the deadline instead of blocking the JS thread', () => {
    const renderer = render(
      <View>
        {Array.from({ length: 200 }, (_, i) => (
          <Text key={String(i)}>row</Text>
        ))}
      </View>,
    )
    expect(() =>
      collectNodes(rootFiber(renderer), { deadline: 0, now: () => 1 }),
    ).toThrow(ScanTimeout)
  })
})

describe('screens a navigator keeps mounted', () => {
  // react-native-screens renders these native elements. The test renderer
  // takes any string type as a host element.
  const native = (type: string, props: object, ...children: ReactNode[]) =>
    createElement(type, props, ...children)
  const label = (text: string) => (
    <Text allowFontScaling={false} key={text}>
      {text}
    </Text>
  )
  const scannedText = (element: ReactElement) =>
    scanElement(element)
      .findings.filter(f => f.ruleId === 'text-scaling')
      .map(f => f.node.content)

  it('scans only the top screen of a stack', () => {
    const stack = native(
      'RNSScreenStack',
      {},
      native('RNSScreen', { key: 'a', activityState: 2 }, label('Cart')),
      native('RNSScreen', { key: 'b', activityState: 2 }, label('Checkout')),
      native('RNSScreen', { key: 'c', activityState: 0 }, label('Preloaded')),
    )
    expect(scannedText(stack)).toEqual(['Checkout'])
  })

  it('scans only the active tab of a JS tab bar', () => {
    const tabs = native(
      'RNSScreenContainer',
      {},
      native('RNSScreen', { key: 'a', activityState: 2 }, label('Home')),
      native('RNSScreen', { key: 'b', activityState: 0 }, label('Profile')),
    )
    expect(scannedText(tabs)).toEqual(['Home'])
  })

  it('scans only the selected native tab, and the stack inside it', () => {
    const tabs = native(
      'RNSTabsHostIOS',
      { navStateRequest: { selectedScreenKey: 'profile' } },
      native('RNSTabsScreenIOS', { key: 'a', screenKey: 'home' }, label('Home')),
      native(
        'RNSTabsScreenIOS',
        { key: 'b', screenKey: 'profile' },
        native(
          'RNSScreenStack',
          {},
          native('RNSScreen', { key: 'c' }, label('Profile')),
          native('RNSScreen', { key: 'd' }, label('Edit profile')),
        ),
      ),
    )
    expect(scannedText(tabs)).toEqual(['Edit profile'])
  })

  it('still flags hidden text on the current screen', () => {
    expect(
      scannedText(
        <View accessibilityElementsHidden>
          <Text allowFontScaling={false}>Decoration</Text>
        </View>,
      ),
    ).toEqual(['Decoration'])
  })
})

describe('getReactTree', () => {
  it('finds the scan root from a host instance inside it', () => {
    function Root({ children }: { children: React.ReactNode }) {
      return <>{children}</>
    }
    const renderer = render(
      <Root>
        <View testID="anchor" />
      </Root>,
    )
    const anchor = renderer.root.findByProps({ testID: 'anchor' })
    const fiber = getReactTree(anchor, Root)
    expect(fiber?.type).toBe(Root)
  })

  it('returns null when the instance carries no fiber', () => {
    expect(getReactTree({}, () => null)).toBeNull()
    expect(getReactTree(null, () => null)).toBeNull()
  })
})
