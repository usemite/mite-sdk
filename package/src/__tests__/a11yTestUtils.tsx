import type { ReactElement } from 'react'
import TestRenderer, { act } from 'react-test-renderer'
import { type Fiber, collectNodes } from '../a11y/scan/reactTree'
import { enabledRules, runRules } from '../a11y/scan/rules'
import type { A11yNode, Rect, RuleFinding } from '../a11y/scan/types'

// React 19 warns that react-test-renderer is deprecated. It is still the only
// renderer that runs real fibers in node without a device.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

export function render(element: ReactElement): TestRenderer.ReactTestRenderer {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  const error = console.error
  console.error = (...args: unknown[]) => {
    if (String(args[0]).includes('react-test-renderer is deprecated')) return
    error(...args)
  }
  try {
    act(() => {
      renderer = TestRenderer.create(element)
    })
  } finally {
    console.error = error
  }
  return renderer as TestRenderer.ReactTestRenderer
}

/** The container fiber whose children are the rendered element. */
export function rootFiber(renderer: TestRenderer.ReactTestRenderer): Fiber {
  let fiber = (renderer.root as unknown as { _fiber: Fiber })._fiber
  while (fiber.return) fiber = fiber.return
  return fiber
}

function flatten(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten))
  return style && typeof style === 'object' ? (style as Record<string, unknown>) : {}
}

/**
 * The test renderer has no layout, so sizes come from the style's width and
 * height. A device measures with measureInWindow instead.
 */
export function measureFromStyle(instance: unknown): Rect | null {
  const props = (instance as { props?: { style?: unknown } })?.props
  const style = flatten(props?.style)
  const width = typeof style.width === 'number' ? style.width : 100
  const height = typeof style.height === 'number' ? style.height : 48
  return { x: 0, y: 0, width, height }
}

/** Collect, measure from style, and run every rule, as a scan does. */
export function scanElement(element: ReactElement): {
  nodes: A11yNode[]
  findings: RuleFinding[]
} {
  const renderer = render(element)
  const { nodes, instances, locate } = collectNodes(rootFiber(renderer))
  for (const node of nodes) {
    node.rect = measureFromStyle(instances[node.index])
    locate(node)
  }
  return { nodes, findings: runRules(nodes, enabledRules()) }
}
