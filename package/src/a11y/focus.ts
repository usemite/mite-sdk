import type { RefObject } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'

/**
 * How long to wait after a sheet opens or closes before moving focus. The slide
 * animation needs 500 ms. TalkBack also puts focus on an element of its own
 * choice once the new window settles, which overrides a request made before it.
 */
const FOCUS_DELAY_MS = Platform.OS === 'android' ? 1500 : 500

/** Moves screen reader focus once a sheet has opened or closed. */
export function focusAfterTransition(
  ref: RefObject<unknown>,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => focusAccessibility(ref), FOCUS_DELAY_MS)
}

/** Moves screen reader focus to a view, such as a sheet's heading. */
function focusAccessibility(ref: RefObject<unknown>): void {
  const target = ref.current
  if (!target) return
  try {
    AccessibilityInfo.sendAccessibilityEvent(
      target as Parameters<typeof AccessibilityInfo.sendAccessibilityEvent>[0],
      'focus',
    )
  } catch {
    // Older React Native without sendAccessibilityEvent. Focus stays put.
  }
}
