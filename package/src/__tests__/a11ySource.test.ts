import { relativePath } from '../a11y/scan/source'

describe('relativePath', () => {
  it('keeps the home folder out of a finding', () => {
    expect(relativePath('/Users/ada/shop', '/Users/ada/shop/app/cart.tsx')).toBe(
      'app/cart.tsx',
    )
  })

  it('reaches a sibling package of a monorepo', () => {
    expect(relativePath('/Users/ada/shop/apps/ios', '/Users/ada/shop/ui/Row.tsx')).toBe(
      '../../ui/Row.tsx',
    )
  })

  it('leaves a path on another drive alone', () => {
    expect(relativePath('C:\\shop', 'D:\\ui\\Row.tsx')).toBe('D:\\ui\\Row.tsx')
  })
})
