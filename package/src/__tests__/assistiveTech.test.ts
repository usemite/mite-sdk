import {
  AssistiveTechTracker,
  type ReactNativeLike,
  describeAssistiveTech,
} from '../a11y/assistiveTech'

type Handler = (value: unknown) => void

function createReactNative(
  os: 'ios' | 'android',
  answers: Record<string, boolean>,
  fontScale = 1,
) {
  const handlers = new Map<string, Handler>()
  const removed: string[] = []
  const queries = Object.fromEntries(
    Object.entries(answers).map(([name, value]) => [
      name,
      jest.fn(() => Promise.resolve(value)),
    ]),
  )
  const rn: ReactNativeLike = {
    Platform: { OS: os },
    PixelRatio: { getFontScale: () => fontScale },
    AccessibilityInfo: {
      ...queries,
      addEventListener: (event: string, handler: Handler) => {
        handlers.set(event, handler)
        return { remove: () => removed.push(event) }
      },
    },
  }
  const emit = (event: string, value: boolean) => handlers.get(event)?.(value)
  return { rn, emit, removed, handlers, queries }
}

const ALL_ON = {
  isScreenReaderEnabled: true,
  isReduceMotionEnabled: true,
  isBoldTextEnabled: true,
  isGrayscaleEnabled: true,
  isInvertColorsEnabled: true,
  isReduceTransparencyEnabled: true,
}

async function settle(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0))
}

describe('AssistiveTechTracker', () => {
  it('reads every setting on iOS', async () => {
    const { rn } = createReactNative('ios', ALL_ON, 1.6)
    const tracker = new AssistiveTechTracker(() => rn)
    tracker.start()
    await settle()

    expect(tracker.snapshot()).toEqual({
      screen_reader: true,
      reduce_motion: true,
      bold_text: true,
      grayscale: true,
      invert_colors: true,
      reduce_transparency: true,
      font_scale: 1.6,
    })
  })

  it('reports iOS-only settings as null on Android instead of false', async () => {
    const { rn, queries } = createReactNative('android', {
      ...ALL_ON,
      isBoldTextEnabled: false,
      isGrayscaleEnabled: false,
      isReduceTransparencyEnabled: false,
    })
    const tracker = new AssistiveTechTracker(() => rn)
    tracker.start()
    await settle()

    expect(tracker.snapshot()).toEqual({
      screen_reader: true,
      reduce_motion: true,
      bold_text: null,
      grayscale: null,
      invert_colors: true,
      reduce_transparency: null,
      font_scale: 1,
    })
    expect(queries.isBoldTextEnabled).not.toHaveBeenCalled()
  })

  it('follows change events so the snapshot is current at submission time', async () => {
    const { rn, emit } = createReactNative('ios', { isScreenReaderEnabled: false })
    const tracker = new AssistiveTechTracker(() => rn)
    const listener = jest.fn()
    tracker.subscribe(listener)
    tracker.start()
    await settle()
    expect(tracker.snapshot()?.screen_reader).toBe(false)

    emit('screenReaderChanged', true)

    expect(tracker.snapshot()?.screen_reader).toBe(true)
    expect(listener).toHaveBeenCalled()
  })

  it('lets a change event win over an initial read that resolves later', async () => {
    const { rn, emit } = createReactNative('ios', { isScreenReaderEnabled: false })
    const tracker = new AssistiveTechTracker(() => rn)
    tracker.start()
    emit('screenReaderChanged', true)
    await settle()

    expect(tracker.snapshot()?.screen_reader).toBe(true)
  })

  it('keeps a value null when the read fails', async () => {
    const { rn } = createReactNative('ios', {})
    ;(rn.AccessibilityInfo as Record<string, unknown>).isScreenReaderEnabled = () =>
      Promise.reject(new Error('no native module'))
    const tracker = new AssistiveTechTracker(() => rn)
    tracker.start()
    await settle()

    expect(tracker.snapshot()?.screen_reader).toBeNull()
  })

  it('unsubscribes on stop and ignores reads that land afterwards', async () => {
    const { rn, removed } = createReactNative('ios', ALL_ON)
    const tracker = new AssistiveTechTracker(() => rn)
    tracker.start()
    tracker.stop()
    await settle()

    expect(removed).toContain('screenReaderChanged')
    expect(tracker.snapshot()).toBeNull()
  })

  it('has no snapshot when React Native cannot be loaded', () => {
    const tracker = new AssistiveTechTracker(() => null)
    tracker.start()
    expect(tracker.snapshot()).toBeNull()
  })
})

describe('describeAssistiveTech', () => {
  const none = {
    screen_reader: false,
    reduce_motion: false,
    bold_text: null,
    grayscale: null,
    invert_colors: false,
    reduce_transparency: null,
    font_scale: 1,
  }

  it('names what is on, the way the report sheet shows it', () => {
    expect(
      describeAssistiveTech(
        { ...none, screen_reader: true, font_scale: 1.6, reduce_motion: true },
        'ios',
      ),
    ).toEqual(['VoiceOver on', 'Text size 160%', 'Reduce motion on'])
    expect(describeAssistiveTech({ ...none, screen_reader: true }, 'android')).toEqual([
      'TalkBack on',
    ])
  })

  it('is empty when nothing is on', () => {
    expect(describeAssistiveTech(none, 'ios')).toEqual([])
  })
})
