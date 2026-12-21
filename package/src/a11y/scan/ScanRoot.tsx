import { Profiler, type ReactNode, useEffect, useRef } from 'react'
import { DevSettings, Dimensions, Platform, View } from 'react-native'
import type { Mite } from '../../Mite'
import { getReactTree } from './reactTree'
import { ANCHOR_ID, AccessibilityScanner } from './scanner'
import type { RuleOverrides } from './types'

export interface ScanRootProps {
  client: Mite
  rules?: RuleOverrides
  children: ReactNode
}

// DevSettings menu items cannot be removed, so register one for the process
// and point it at whichever scanner is mounted.
let activeScanner: AccessibilityScanner | null = null
let menuItemAdded = false

function addDevMenuItem(): void {
  if (menuItemAdded) return
  menuItemAdded = true
  try {
    DevSettings?.addMenuItem?.('Scan this screen', () => {
      void activeScanner?.scan({ force: true })
    })
  } catch {
    // No dev menu, as in a preview build. mite.scanScreen() still works.
  }
}

/**
 * Wraps the app when `accessibilityScan.enabled` is true. Only MiteProvider
 * loads this module, and only in that case, so a disabled scan costs nothing.
 */
export function ScanRoot({ client, rules, children }: ScanRootProps) {
  const anchorRef = useRef<View>(null)
  const rulesRef = useRef(rules)
  rulesRef.current = rules
  const scannerRef = useRef<AccessibilityScanner | null>(null)

  useEffect(() => {
    // Created here, not during render, so StrictMode's second mount gets a
    // fresh scanner after the first one is disposed.
    const scanner = new AccessibilityScanner({
      host: client,
      platform: Platform.OS,
      rules: () => rulesRef.current,
      windowSize: () => {
        const { width, height } = Dimensions.get('window')
        return { width, height }
      },
      getRoot: () => getReactTree(anchorRef.current, ScanRoot),
    })
    scannerRef.current = scanner
    const detach = client.attachAccessibilityScanner(scanner)
    activeScanner = scanner
    addDevMenuItem()
    scanner.start()
    return () => {
      detach()
      scanner.dispose()
      if (activeScanner === scanner) activeScanner = null
      if (scannerRef.current === scanner) scannerRef.current = null
    }
  }, [client])

  return (
    <>
      <Profiler id="mite-a11y-scan" onRender={() => scannerRef.current?.noteCommit()}>
        {children}
      </Profiler>
      <View
        collapsable={false}
        nativeID={ANCHOR_ID}
        pointerEvents="none"
        ref={anchorRef}
        style={{ display: 'none' }}
      />
    </>
  )
}
