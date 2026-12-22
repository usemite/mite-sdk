import { type ReactNode, createContext, useContext } from 'react'
import type { Mite } from './Mite'
import type { RuleOverrides } from './a11y/scan/types'

type ScanRootModule = typeof import('./a11y/scan/ScanRoot')

const MiteContext = createContext<Mite | null>(null)

/**
 * Runtime accessibility scan for development builds (A11Y-2.1). Findings are
 * printed in the dev console on every plan. Paid plans also track them in the
 * Mite dashboard; on the free plan nothing about a scan leaves the device.
 */
export interface AccessibilityScanConfig {
  /** Pass `__DEV__`. When false the scanner is never loaded. */
  enabled: boolean
  /** Turn rules off by id, such as `{ 'touch-target': 'off' }`. */
  rules?: RuleOverrides
}

export type MiteProviderProps = {
  children: React.ReactNode
  /** Scan screens for accessibility problems in development builds. */
  accessibilityScan?: AccessibilityScanConfig
} & (
  | { client: Mite; miteInstance?: never }
  | {
      /** @deprecated Use `client`. Removed in 2.0. */
      miteInstance: Mite
      client?: never
    }
)

function withAccessibilityScan(
  client: Mite,
  config: AccessibilityScanConfig,
  children: ReactNode,
): ReactNode {
  // Required here, not imported at the top, so the scanner module is never
  // evaluated unless the scan is enabled.
  const { ScanRoot } = require('./a11y/scan/ScanRoot') as ScanRootModule
  return (
    <ScanRoot client={client} rules={config.rules}>
      {children}
    </ScanRoot>
  )
}

export function MiteProvider(props: MiteProviderProps) {
  const mite = props.client ?? props.miteInstance
  const scan = props.accessibilityScan
  return (
    <MiteContext.Provider value={mite}>
      {scan?.enabled ? withAccessibilityScan(mite, scan, props.children) : props.children}
    </MiteContext.Provider>
  )
}

export function useMite() {
  const mite = useContext(MiteContext)
  if (!mite) {
    throw new Error('useMite must be used within a MiteProvider')
  }
  return mite
}
