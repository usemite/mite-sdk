import { StrictMode } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { act } from 'react-test-renderer'
import { Mite } from '../Mite'
import { MiteProvider } from '../MiteProvider'
import { navigationTracker } from '../NavigationTracker'
import { MiteA11yIgnore } from '../a11y/MiteA11yIgnore'
import {
  AccessibilityScanner,
  type ScanHost,
  type ScanUploadOutcome,
  resetScanSession,
} from '../a11y/scan/scanner'
import type { ScanPayload } from '../a11y/scan/types'
import { measureFromStyle, render, rootFiber } from './a11yTestUtils'

jest.mock('axios', () => {
  const instance = {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
    interceptors: { response: { use: jest.fn() }, request: { use: jest.fn() } },
    defaults: { headers: { common: {} } },
  }
  return { create: jest.fn(() => instance), __mockInstance: instance }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
const mockAxios = require('axios').__mockInstance

function Screen() {
  return (
    <View>
      <Pressable onPress={() => {}} style={{ width: 48, height: 48 }}>
        <View />
      </Pressable>
      <MiteA11yIgnore reason="Brand logo" rule="image-alt">
        <Image source={{ uri: 'logo.png' }} />
      </MiteA11yIgnore>
      <Text>Hello</Text>
    </View>
  )
}

function createHost(outcome: ScanUploadOutcome = 'sent') {
  const sent: ScanPayload[] = []
  const host: ScanHost = {
    sendAccessibilityScan: jest.fn(async (payload: ScanPayload) => {
      sent.push(payload)
      return outcome
    }),
    wantsScanScreenshot: () => false,
  }
  return { host, sent }
}

function createScanner(host: ScanHost) {
  const renderer = render(<Screen />)
  return new AccessibilityScanner({
    host,
    platform: 'ios',
    getRoot: () => rootFiber(renderer),
    measure: async instance => measureFromStyle(instance),
  })
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms)
  })
}

describe('AccessibilityScanner', () => {
  it('sends the window size with a screenshot, so a rect can be outlined', async () => {
    resetScanSession()
    const { host, sent } = createHost()
    const renderer = render(<Screen />)
    const scanner = new AccessibilityScanner({
      host: { ...host, wantsScanScreenshot: () => true },
      platform: 'ios',
      getRoot: () => rootFiber(renderer),
      measure: async instance => measureFromStyle(instance),
      captureScreenshot: async () => 'file:///shot.jpg',
      windowSize: () => ({ width: 390, height: 844 }),
    })
    await scanner.scan({ screen: 'Home', force: true })
    expect(sent[0]?.viewport).toEqual({ width: 390, height: 844 })
    scanner.dispose()
  })

  beforeEach(() => {
    jest.useFakeTimers()
    resetScanSession()
    navigationTracker.configure({ enabled: true })
    navigationTracker.clear()
    jest.spyOn(console, 'warn').mockImplementation()
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('scans once the screen has had no commits for 500 ms', async () => {
    const { host, sent } = createHost()
    const scanner = createScanner(host)
    navigationTracker.record('Home')
    scanner.start()

    await advance(400)
    scanner.noteCommit()
    await advance(400)
    expect(sent).toHaveLength(0)
    await advance(100)

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ screen: 'Home', platform: 'ios' })
    expect(sent[0]?.rules_run).toHaveLength(9)
    scanner.dispose()
  })

  it('sends the contract payload, with suppressed findings marked', async () => {
    const { host, sent } = createHost()
    const scanner = createScanner(host)
    await act(async () => {
      await scanner.scan({ screen: 'Home', force: true })
    })

    const findings = sent[0]?.findings ?? []
    expect(findings.map(f => f.rule_id).sort()).toEqual([
      'image-alt',
      'name-missing',
      'role-missing',
    ])
    expect(findings.find(f => f.rule_id === 'image-alt')).toMatchObject({
      suppressed_reason: 'Brand logo',
    })
    expect(findings.find(f => f.rule_id === 'name-missing')).toMatchObject({
      component_path: 'Screen > Pressable',
      display_name: 'Screen',
      rect: { x: 0, y: 0, width: 48, height: 48 },
      props: expect.objectContaining({ element: 'Pressable', handlers: ['onPress'] }),
    })
    expect(sent[0]?.node_count).toBeGreaterThan(0)
  })

  it('scans each screen at most once per session unless asked', async () => {
    const { host, sent } = createHost()
    const scanner = createScanner(host)
    navigationTracker.record('Home')
    scanner.start()
    await advance(500)
    navigationTracker.record('Cart')
    await advance(500)
    navigationTracker.record('Home')
    await advance(500)

    expect(sent.map(p => p.screen)).toEqual(['Home', 'Cart'])
    await act(async () => {
      await scanner.scan({ force: true })
    })
    expect(sent.map(p => p.screen)).toEqual(['Home', 'Cart', 'Home'])
    scanner.dispose()
  })

  it('stops for the session when the account does not have the feature', async () => {
    const { host, sent } = createHost('unavailable')
    const scanner = createScanner(host)
    navigationTracker.record('Home')
    scanner.start()
    await advance(500)
    expect(sent).toHaveLength(1)

    navigationTracker.record('Cart')
    await advance(500)
    await act(async () => {
      expect(await scanner.scan({ force: true })).toBeNull()
    })
    expect(sent).toHaveLength(1)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('warns "scan unavailable" instead of throwing when the tree cannot be read', async () => {
    const { host, sent } = createHost()
    const scanner = new AccessibilityScanner({
      host,
      platform: 'ios',
      getRoot: () => null,
    })
    await act(async () => {
      expect(await scanner.scan({ force: true })).toBeNull()
    })
    expect(sent).toHaveLength(0)
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[Mite] Accessibility scan unavailable'),
    )
  })
})

describe('Mite accessibility scan upload', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'log').mockImplementation()
    jest.spyOn(console, 'warn').mockImplementation()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const payload: ScanPayload = {
    screen: 'Home',
    platform: 'ios',
    started_at: 1,
    duration_ms: 2,
    node_count: 3,
    rules_run: ['name-missing'],
    findings: [],
  }

  it('posts the scan and reports a 404 as unavailable', async () => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.post.mockRejectedValueOnce({ response: { status: 404 } })
    await expect(mite.sendAccessibilityScan(payload, null)).resolves.toBe('unavailable')
    expect(mockAxios.post).toHaveBeenCalledWith(
      '/api/v1/accessibility/scans',
      expect.objectContaining({ screen: 'Home', rules_run: ['name-missing'] }),
      expect.objectContaining({ __mite_quiet_statuses: [403, 404] }),
    )
    expect(mite.wantsScanScreenshot()).toBe(false)
    mite.destroy()
  })

  it('says why the platform refused and stops scanning', async () => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.post.mockRejectedValueOnce({
      response: { status: 403, data: { error: 'Not included in the free plan.' } },
    })
    await expect(mite.sendAccessibilityScan(payload, null)).resolves.toBe('unavailable')
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Not included in the free plan.'),
    )
    mite.destroy()
  })

  it('asks for screenshots only after the platform accepted a scan', async () => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.post.mockResolvedValueOnce({
      data: { scan_id: 's', findings: [], resolved: 0 },
    })
    expect(mite.wantsScanScreenshot()).toBe(false)
    await expect(mite.sendAccessibilityScan(payload, null)).resolves.toBe('sent')
    expect(mite.wantsScanScreenshot()).toBe(true)
    mite.destroy()
  })

  it('resolves scanScreen to null with a warning when the scan is not enabled', async () => {
    const mite = new Mite({ apiKey: 'k' })
    await expect(mite.scanScreen('Home')).resolves.toBeNull()
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Accessibility scan is not enabled'),
    )
    mite.destroy()
  })
})

describe('MiteProvider accessibilityScan', () => {
  it('never loads the scanner when the scan is disabled', () => {
    const loaded = jest.fn()
    jest.isolateModules(() => {
      jest.doMock('../a11y/scan/ScanRoot', () => {
        loaded()
        return { ScanRoot: ({ children }: { children: React.ReactNode }) => children }
      })
      const { MiteProvider: IsolatedProvider } = require('../MiteProvider')
      const client = {} as Mite
      render(
        <IsolatedProvider accessibilityScan={{ enabled: false }} client={client}>
          <Text>App</Text>
        </IsolatedProvider>,
      )
      expect(loaded).not.toHaveBeenCalled()
      render(
        <IsolatedProvider accessibilityScan={{ enabled: true }} client={client}>
          <Text>App</Text>
        </IsolatedProvider>,
      )
      expect(loaded).toHaveBeenCalledTimes(1)
    })
    jest.dontMock('../a11y/scan/ScanRoot')
  })

  it('survives StrictMode mounting effects twice', async () => {
    jest.spyOn(console, 'log').mockImplementation()
    const mite = new Mite({ apiKey: 'k' })
    render(
      <StrictMode>
        <MiteProvider accessibilityScan={{ enabled: true }} client={mite}>
          <Screen />
        </MiteProvider>
      </StrictMode>,
    )
    const warn = jest.spyOn(console, 'warn').mockImplementation()
    await act(async () => {
      await mite.scanScreen('Checkout')
    })
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('not enabled'))
    mite.destroy()
    jest.restoreAllMocks()
  })

  it('registers the scanner with the client so scanScreen reaches it', async () => {
    resetScanSession()
    jest.spyOn(console, 'log').mockImplementation()
    const warn = jest.spyOn(console, 'warn').mockImplementation()
    const mite = new Mite({ apiKey: 'k' })
    const send = jest
      .spyOn(mite, 'sendAccessibilityScan')
      .mockResolvedValue('sent' as ScanUploadOutcome)
    render(
      <MiteProvider accessibilityScan={{ enabled: true }} client={mite}>
        <Screen />
      </MiteProvider>,
    )
    await act(async () => {
      await mite.scanScreen('Checkout')
    })
    // The test renderer's host instances carry no fiber handle, so the
    // adapter reports the scan unavailable instead of throwing.
    expect(send).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[Mite] Accessibility scan unavailable'),
    )
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('not enabled'))
    mite.destroy()
    jest.restoreAllMocks()
  })
})
