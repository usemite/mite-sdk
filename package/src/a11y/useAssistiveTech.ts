import { useEffect, useState } from 'react'
import { type AssistiveTechContext, assistiveTech } from './assistiveTech'

/** The current assistive-tech settings. Re-renders when one changes. */
export function useAssistiveTech(): AssistiveTechContext | null {
  const [context, setContext] = useState(() => assistiveTech.snapshot())

  useEffect(() => {
    setContext(assistiveTech.snapshot())
    return assistiveTech.subscribe(() => setContext(assistiveTech.snapshot()))
  }, [])

  return context
}
