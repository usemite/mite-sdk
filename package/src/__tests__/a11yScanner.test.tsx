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

function createHost({ tracks = true }: { tracks?: boolean } = {}) {
  const sent: ScanPayload[] = []
  const host: ScanHost = {
    sendAccessibilityScan: jest.fn(async (payload: ScanPayload) => {
      sent.push(payload)
      return true
    }),
    tracksAccessibilityScans: jest.fn(async () => tracks),
  }
  return { host, sent }
}

function createScanner(
  host: ScanHost,
  captureScreenshot: () => Promise<string | null> = async () => null,
) {
  const renderer = render(<Screen />)
  return new AccessibilityScanner({
    host,
    platform: 'ios',
    getRoot: () => rootFiber(renderer),
    measure: async instance => measureFromStyle(instance),
    captureScreenshot,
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
      host,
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
    jest.spyOn(console, 'log').mockImplementation()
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

  describe('when the tree walk runs over its budget', () => {
    /** A scanner whose first `slow` walks each lose 200 ms to a pause. */
    function createPausingScanner(host: ScanHost, slow: number) {
      const renderer = render(
        <View>
          {Array.from({ length: 30 }, (_, i) => `row-${i}`).map(key => (
            <Screen key={key} />
          ))}
        </View>,
      )
      const root = rootFiber(renderer)
      let walks = 0
      const scanner = new AccessibilityScanner({
        host,
        platform: 'android',
        getRoot: () => {
          walks++
          const paused = walks <= slow
          return {
            ...root,
            get child() {
              if (paused) jest.setSystemTime(Date.now() + 200)
              return root.child
            },
          }
        },
        measure: async instance => measureFromStyle(instance),
        captureScreenshot: async () => null,
      })
      return { scanner, walks: () => walks }
    }

    it('tries again after a pause', async () => {
      const { host, sent } = createHost()
      const { scanner, walks } = createPausingScanner(host, 1)
      const scan = scanner.scan({ screen: 'Home', force: true })
      await advance(500)

      expect((await scan)?.findings.length).toBeGreaterThan(0)
      expect(walks()).toBe(2)
      expect(sent).toHaveLength(1)
      expect(console.warn).not.toHaveBeenCalled()
      scanner.dispose()
    })

    it('gives up after the second try', async () => {
      const { host, sent } = createHost()
      const { scanner, walks } = createPausingScanner(host, 5)
      const scan = scanner.scan({ screen: 'Home', force: true })
      await advance(500)

      expect(await scan).toBeNull()
      expect(walks()).toBe(2)
      expect(sent).toHaveLength(0)
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('skipped'))
      scanner.dispose()
    })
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

  it('prints findings and sends nothing when the plan does not track them', async () => {
    const { host, sent } = createHost({ tracks: false })
    const captureScreenshot = jest.fn(async () => 'file:///shot.jpg')
    const scanner = createScanner(host, captureScreenshot)
    navigationTracker.record('Home')
    scanner.start()
    await advance(500)
    navigationTracker.record('Cart')
    await advance(500)

    expect(sent).toHaveLength(0)
    expect(captureScreenshot).not.toHaveBeenCalled()
    expect(console.log).toHaveBeenCalledTimes(2)
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringMatching(/scan of "Cart"[\s\S]*Screen > Pressable/),
    )
    let result: Awaited<ReturnType<typeof scanner.scan>> = null
    await act(async () => {
      result = await scanner.scan({ force: true })
    })
    expect(result).toMatchObject({ screen: 'Cart', uploaded: false })
    scanner.dispose()
  })

  it('scans the next screen while the plan check is still pending', async () => {
    const { host } = createHost()
    host.tracksAccessibilityScans = () => new Promise(() => {})
    const scanner = createScanner(host)
    navigationTracker.record('Home')
    scanner.start()
    await advance(500)
    navigationTracker.record('Cart')
    await advance(500)
    expect(console.log).toHaveBeenCalledTimes(2)
    scanner.dispose()
  })

  it('takes no screenshot when the screen changed while the plan was checked', async () => {
    const { host, sent } = createHost()
    let answer: (tracks: boolean) => void = () => {}
    host.tracksAccessibilityScans = () =>
      new Promise(resolve => {
        answer = resolve
      })
    const captureScreenshot = jest.fn(async () => 'file:///shot.jpg')
    const scanner = createScanner(host, captureScreenshot)
    navigationTracker.record('Home')
    await act(async () => {
      const scan = scanner.scan({ force: true })
      await jest.advanceTimersByTimeAsync(0)
      navigationTracker.record('Cart')
      answer(true)
      await scan
    })
    expect(sent.map(p => p.screen)).toEqual(['Home'])
    expect(captureScreenshot).not.toHaveBeenCalled()
    scanner.dispose()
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

  it('asks once whether the plan tracks scans, without scan data', async () => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.get.mockResolvedValueOnce({ data: { tracking: true } })
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(true)
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(true)
    expect(mockAxios.get).toHaveBeenCalledTimes(1)
    expect(mockAxios.get.mock.calls[0][0]).toBe('/api/v1/accessibility/access')
    expect(mockAxios.post).not.toHaveBeenCalled()
    mite.destroy()
  })

  it.each([403, 404])('takes a %i as a no for the session', async status => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.get.mockRejectedValueOnce({ response: { status } })
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(false)
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(false)
    expect(mockAxios.get).toHaveBeenCalledTimes(1)
    mite.destroy()
  })

  it('asks again after a network failure', async () => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.get.mockRejectedValueOnce(new Error('offline'))
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(false)
    mockAxios.get.mockResolvedValueOnce({ data: { tracking: true } })
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(true)
    mite.destroy()
  })

  it('makes no request without an apiKey', async () => {
    const mite = new Mite({})
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(false)
    expect(mockAxios.get).not.toHaveBeenCalled()
    mite.destroy()
  })

  it('stops uploading when the platform refuses a scan', async () => {
    const mite = new Mite({ apiKey: 'k' })
    mockAxios.get.mockResolvedValueOnce({ data: { tracking: true } })
    await mite.tracksAccessibilityScans()
    mockAxios.post.mockRejectedValueOnce({
      response: { status: 403, data: { error: 'Not included in the free plan.' } },
    })
    await expect(mite.sendAccessibilityScan(payload, null)).resolves.toBe(false)
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Not included in the free plan.'),
    )
    await expect(mite.tracksAccessibilityScans()).resolves.toBe(false)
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
    const send = jest.spyOn(mite, 'sendAccessibilityScan').mockResolvedValue(true)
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
