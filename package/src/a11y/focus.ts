import type { RefObject } from 'react'
import { AccessibilityInfo } from 'react-native'

/** Moves screen reader focus to a view, such as a sheet's heading. */
export function focusAccessibility(ref: RefObject<unknown>): void {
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
