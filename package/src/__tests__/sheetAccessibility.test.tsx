import type { ReactElement } from 'react'
import { Platform, StatusBar, Text } from 'react-native'
import { type ReactTestInstance, act } from 'react-test-renderer'
import type { Mite } from '../Mite'
import { MiteProvider } from '../MiteProvider'
import { collectNodes } from '../a11y/scan/reactTree'
import { runRules } from '../a11y/scan/rules'
import { FeatureRequestsSheet } from '../components/FeatureRequestsSheet'
import { StoreReviewPrompt } from '../components/StoreReviewPrompt'
import { WhatsNew } from '../components/WhatsNew'
import { windowDimensions } from './__mocks__/react-native'
import { render, rootFiber } from './a11yTestUtils'

jest.mock('../useWhatsNew', () => ({
  useWhatsNew: () => ({
    visible: true,
    releases: [],
    show: jest.fn(),
    dismiss: jest.fn(),
  }),
}))

const client = {
  features: {
    list: async () => [
      { id: 'fr_1', title: 'Dark mode', status: 'OPEN', voteCount: 3, createdAt: 0 },
    ],
  },
  getFeatureRequestVotes: async () => [],
} as unknown as Mite

type Renderer = ReturnType<typeof render>

function mount(element: ReactElement): Renderer {
  return render(<MiteProvider client={client}>{element}</MiteProvider>)
}

function pressables(renderer: Renderer): ReactTestInstance[] {
  return renderer.root.findAll(
    node => typeof node.type === 'string' && typeof node.props.onClick === 'function',
  )
}

/** Paths of the controls that the scanner reports for a missing role. */
function missingRoles(renderer: Renderer): string[] {
  const { nodes } = collectNodes(rootFiber(renderer))
  return runRules(nodes, ['role-missing']).map(finding => finding.node.componentPath)
}

async function press(renderer: Renderer, label: string): Promise<void> {
  const target = pressables(renderer).find(
    node =>
      node.findAll(child => child.type === Text && child.props.children === label)
        .length > 0,
  )
  if (!target) throw new Error(`No pressable with the text "${label}"`)
  await act(async () => target.props.onClick())
}

async function openSheet(): Promise<Renderer> {
  const renderer = mount(
    <FeatureRequestsSheet>
      <Text>Request a feature</Text>
    </FeatureRequestsSheet>,
  )
  await press(renderer, 'Request a feature')
  return renderer
}

/** Header texts in the order they are drawn. */
function headerTexts(renderer: Renderer): unknown[] {
  return renderer.root
    .findAll(node => node.type === Text)
    .map(node => node.props.children)
    .filter(text => text === 'Feature requests' || text === 'Close')
}

afterEach(() => {
  windowDimensions.fontScale = 1
  Platform.OS = 'ios'
})

describe('roles', () => {
  it('announces the feature request trigger as a button', () => {
    const renderer = mount(
      <FeatureRequestsSheet>
        <Text>Request a feature</Text>
      </FeatureRequestsSheet>,
    )
    expect(pressables(renderer).map(node => node.props.accessibilityRole)).toEqual([
      'button',
    ])
    expect(missingRoles(renderer)).toEqual([])
  })

  it('gives every control in the feature request sheet a role', async () => {
    const renderer = await openSheet()
    expect(pressables(renderer)).toHaveLength(4)
    expect(missingRoles(renderer)).toEqual([])

    await press(renderer, 'Suggest a feature')
    expect(pressables(renderer)).toHaveLength(4)
    expect(missingRoles(renderer)).toEqual([])
  })

  it('gives every control in both store review steps a role', async () => {
    const renderer = mount(<StoreReviewPrompt visible onClose={jest.fn()} />)
    expect(pressables(renderer)).toHaveLength(3)
    expect(missingRoles(renderer)).toEqual([])

    await press(renderer, 'Not really')
    expect(pressables(renderer)).toHaveLength(2)
    expect(missingRoles(renderer)).toEqual([])
  })

  it("gives the What's New dismiss button a role", () => {
    const renderer = mount(<WhatsNew />)
    expect(pressables(renderer)).toHaveLength(1)
    expect(missingRoles(renderer)).toEqual([])
  })
})

describe('feature request sheet', () => {
  it('hides the screen behind it from VoiceOver', async () => {
    const renderer = await openSheet()
    expect(
      renderer.root.findAll(node => node.props.accessibilityViewIsModal === true),
    ).not.toHaveLength(0)
  })

  it('moves the title below Close at large text sizes', async () => {
    expect(headerTexts(await openSheet())).toEqual(['Feature requests', 'Close'])
    windowDimensions.fontScale = 3.1
    expect(headerTexts(await openSheet())).toEqual(['Close', 'Feature requests'])
  })

  it('keeps the header below the status bar on Android only', async () => {
    const spacers = (renderer: Renderer) =>
      renderer.root.findAll(node => node.props.style?.height === StatusBar.currentHeight)

    expect(spacers(await openSheet())).toHaveLength(0)
    Platform.OS = 'android'
    expect(spacers(await openSheet())).toHaveLength(1)
  })
})
