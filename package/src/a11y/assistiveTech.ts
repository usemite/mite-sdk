/**
 * The assistive features the user had turned on, as sent with every report.
 * A value the platform cannot read is `null`, never `false`.
 */
export interface AssistiveTechContext {
  /** VoiceOver or TalkBack. */
  screen_reader: boolean | null
  reduce_motion: boolean | null
  /** iOS only. */
  bold_text: boolean | null
  /** iOS only. */
  grayscale: boolean | null
  invert_colors: boolean | null
  /** iOS only. */
  reduce_transparency: boolean | null
  /** `PixelRatio.getFontScale()`. 1 is the default text size. */
  font_scale: number | null
}

type BooleanKey = Exclude<keyof AssistiveTechContext, 'font_scale'>

interface Subscription {
  remove(): void
}

interface AccessibilityInfoLike {
  addEventListener?: (event: string, handler: (value: unknown) => void) => Subscription
  [query: string]: unknown
}

export interface ReactNativeLike {
  AccessibilityInfo?: AccessibilityInfoLike
  PixelRatio?: { getFontScale?: () => number }
  Platform?: { OS?: string }
}

interface Source {
  key: BooleanKey
  query: string
  event: string
  iosOnly: boolean
}

// What each field reads. `iosOnly` fields stay null on Android, where React
// Native answers `false` for them without asking the OS.
const SOURCES: Source[] = [
  {
    key: 'screen_reader',
    query: 'isScreenReaderEnabled',
    event: 'screenReaderChanged',
    iosOnly: false,
  },
  {
    key: 'reduce_motion',
    query: 'isReduceMotionEnabled',
    event: 'reduceMotionChanged',
    iosOnly: false,
  },
  {
    key: 'bold_text',
    query: 'isBoldTextEnabled',
    event: 'boldTextChanged',
    iosOnly: true,
  },
  {
    key: 'grayscale',
    query: 'isGrayscaleEnabled',
    event: 'grayscaleChanged',
    iosOnly: true,
  },
  {
    key: 'invert_colors',
    query: 'isInvertColorsEnabled',
    event: 'invertColorsChanged',
    iosOnly: false,
  },
  {
    key: 'reduce_transparency',
    query: 'isReduceTransparencyEnabled',
    event: 'reduceTransparencyChanged',
    iosOnly: true,
  },
]

function loadReactNative(): ReactNativeLike | null {
  try {
    return require('react-native') as ReactNativeLike
  } catch {
    return null
  }
}

/**
 * Keeps the assistive-tech settings current (A11Y-1.1, 1.2). Values are read
 * once on start and then follow the AccessibilityInfo change events, so a
 * report carries the state at submission time.
 */
export class AssistiveTechTracker {
  private values: Record<BooleanKey, boolean | null> = {
    screen_reader: null,
    reduce_motion: null,
    bold_text: null,
    grayscale: null,
    invert_colors: null,
    reduce_transparency: null,
  }
  private rn: ReactNativeLike | null = null
  private subscriptions: Subscription[] = []
  private listeners = new Set<() => void>()
  /** Bumped by stop(), so a read that resolves after it is ignored. */
  private generation = 0

  constructor(private readonly loadRN: () => ReactNativeLike | null = loadReactNative) {}

  start(): void {
    if (this.rn) return
    const rn = this.loadRN()
    const info = rn?.AccessibilityInfo
    if (!rn || !info) return
    this.rn = rn
    const generation = this.generation
    const isIOS = rn.Platform?.OS === 'ios'

    for (const source of SOURCES) {
      if (source.iosOnly && !isIOS) continue

      try {
        const sub = info.addEventListener?.(source.event, value => {
          if (typeof value === 'boolean') this.set(source.key, value)
        })
        if (sub) this.subscriptions.push(sub)
      } catch {
        // An event this React Native version does not know. The initial read
        // below still fills the value.
      }

      const query = info[source.query]
      if (typeof query !== 'function') continue
      Promise.resolve()
        .then(() => (query as () => Promise<unknown>).call(info))
        .then(value => {
          // A change event that already arrived is newer than this read.
          if (
            this.generation === generation &&
            typeof value === 'boolean' &&
            this.values[source.key] === null
          ) {
            this.set(source.key, value)
          }
        })
        .catch(() => {
          // Unreadable on this device. The value stays null.
        })
    }
  }

  stop(): void {
    this.generation++
    for (const sub of this.subscriptions) {
      try {
        sub.remove()
      } catch {
        // Already removed.
      }
    }
    this.subscriptions = []
    this.rn = null
    for (const key of Object.keys(this.values) as BooleanKey[]) {
      this.values[key] = null
    }
  }

  /**
   * The current settings, or null when React Native is not available (no
   * report field is better than one that is all nulls for the wrong reason).
   */
  snapshot(): AssistiveTechContext | null {
    if (!this.rn) return null
    let font_scale: number | null = null
    try {
      const scale = this.rn.PixelRatio?.getFontScale?.()
      font_scale = typeof scale === 'number' && Number.isFinite(scale) ? scale : null
    } catch {
      font_scale = null
    }
    return { ...this.values, font_scale }
  }

  /** Called after any value changes. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(key: BooleanKey, value: boolean): void {
    if (this.values[key] === value) return
    this.values[key] = value
    for (const listener of this.listeners) {
      try {
        listener()
      } catch (err) {
        console.error('[Mite] Assistive-tech listener threw:', err)
      }
    }
  }
}

export const assistiveTech = new AssistiveTechTracker()
