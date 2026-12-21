import { Mite } from '../Mite'
import { assistiveTech } from '../a11y/assistiveTech'

const mockScreenReader = { enabled: true }

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  PixelRatio: { getFontScale: () => 2 },
  AccessibilityInfo: {
    isScreenReaderEnabled: () => Promise.resolve(mockScreenReader.enabled),
    isReduceMotionEnabled: () => Promise.resolve(false),
    isInvertColorsEnabled: () => Promise.resolve(false),
    isBoldTextEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove() {} }),
  },
}))

jest.mock('axios', () => {
  const mockAxiosInstance = {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
    interceptors: {
      response: { use: jest.fn() },
      request: { use: jest.fn() },
    },
    defaults: { headers: { common: {} } },
  }
  return {
    create: jest.fn(() => mockAxiosInstance),
    __mockInstance: mockAxiosInstance,
  }
})

// eslint-disable-next-line @typescript-eslint/no-require-imports
const mockAxios = require('axios').__mockInstance

const ANDROID_SCREEN_READER = {
  screen_reader: true,
  reduce_motion: false,
  bold_text: null,
  grayscale: null,
  invert_colors: false,
  reduce_transparency: null,
  font_scale: 2,
}

async function settle(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

function sentBody(path: string): Record<string, unknown> | undefined {
  const call = mockAxios.post.mock.calls.find(([url]: [string]) => url === path)
  return call?.[1]
}

describe('assistive_tech on reports', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    assistiveTech.stop()
    jest.spyOn(console, 'log').mockImplementation()
    jest.spyOn(console, 'warn').mockImplementation()
    jest.spyOn(console, 'error').mockImplementation()
    mockAxios.post.mockResolvedValue({ data: { id: 'r1', status: 'NEEDS_TRIAGE' } })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('attaches the settings to feedback.send and submitBug', async () => {
    const mite = new Mite({ apiKey: 'test' })
    await settle()

    await mite.feedback.send({ type: 'bug', message: 'The add button says button' })
    await mite.submitBug({ title: 't', description: 'd' })

    expect(sentBody('/api/v1/feedback')?.assistive_tech).toEqual(ANDROID_SCREEN_READER)
    expect(sentBody('/api/v1/bug-reports')?.assistive_tech).toEqual(ANDROID_SCREEN_READER)
    mite.destroy()
  })

  it('sends none when the user turns the settings off for a report', async () => {
    const mite = new Mite({ apiKey: 'test' })
    await settle()

    await mite.feedback.send({ message: 'hi', includeAssistiveTech: false })

    expect(sentBody('/api/v1/feedback')).not.toHaveProperty('assistive_tech')
    mite.destroy()
  })

  it('sends none when the user opted out of identification', async () => {
    const mite = new Mite({ apiKey: 'test', identificationOptOut: true })
    await settle()

    await mite.submitBug({ title: 't', description: 'd' })

    expect(sentBody('/api/v1/bug-reports')).not.toHaveProperty('assistive_tech')
    mite.destroy()
  })

  it('keeps the settings on the offline-queue copy and drops them after an opt-out', async () => {
    const mite = new Mite({ apiKey: 'test' })
    mite.init()
    await settle()
    mockAxios.post.mockRejectedValueOnce(
      Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }),
    )
    await expect(mite.submitBug({ title: 't', description: 'd' })).rejects.toThrow()
    expect(mite.pendingRequestCount).toBe(1)

    mockAxios.post.mockClear()
    await mite.flushOfflineQueue()
    expect(sentBody('/api/v1/bug-reports')?.assistive_tech).toEqual(ANDROID_SCREEN_READER)

    mockAxios.post.mockRejectedValueOnce(
      Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' }),
    )
    await expect(mite.submitBug({ title: 't', description: 'd' })).rejects.toThrow()
    await mite.setIdentificationOptOut(true)
    mockAxios.post.mockClear()
    await mite.flushOfflineQueue()
    const retry = sentBody('/api/v1/bug-reports')
    expect(retry).toBeDefined()
    expect(retry).not.toHaveProperty('assistive_tech')
    mite.destroy()
  })
})
