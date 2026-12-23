import { createRef } from 'react'
import { type Text, useWindowDimensions } from 'react-native'
import { act, create } from 'react-test-renderer'
import type { ReactTestRenderer } from 'react-test-renderer'
import { SheetHeader } from '../components/SheetHeader'

function renderHeader(): ReactTestRenderer {
  let renderer: ReactTestRenderer | undefined
  act(() => {
    renderer = create(
      <SheetHeader
        onCancel={() => {}}
        title="Report a Bug"
        titleRef={createRef<Text>()}
      />,
    )
  })
  return renderer as ReactTestRenderer
}

describe('SheetHeader', () => {
  it.each([1, 2])(
    'lets the heading take screen reader focus at font scale %d',
    fontScale => {
      jest
        .mocked(useWindowDimensions)
        .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale })

      const heading = renderHeader().root.findByProps({ accessibilityRole: 'header' })

      expect(heading.props.accessible).toBe(true)
    },
  )
})
