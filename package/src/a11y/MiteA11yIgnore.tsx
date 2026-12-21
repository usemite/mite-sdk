import type { ReactNode } from 'react'
import type { RuleId } from './scan/types'

export interface MiteA11yIgnoreProps {
  /** The rule, or rules, to suppress inside this subtree. */
  rule: RuleId | RuleId[]
  /** Why, shown on the dismissed finding in the dashboard. */
  reason: string
  children?: ReactNode
}

/**
 * Suppress accessibility scan rules for a subtree. Findings inside are still
 * sent, marked with `reason`, and the dashboard shows them as dismissed.
 * Renders its children and nothing else.
 * @experimental
 */
export function MiteA11yIgnore({ children }: MiteA11yIgnoreProps) {
  return <>{children}</>
}
