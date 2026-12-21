export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  gray: '#808080',
  grey: '#808080',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  silver: '#c0c0c0',
  navy: '#000080',
  transparent: '#00000000',
}

/**
 * Parse a CSS-style colour string. Returns null for anything else, such as
 * PlatformColor or DynamicColorIOS objects, which only the OS can resolve.
 */
export function parseColor(value: unknown): Rgba | null {
  if (typeof value !== 'string') return null
  const input = NAMED[value.trim().toLowerCase()] ?? value.trim().toLowerCase()

  const hex = /^#([0-9a-f]{3,8})$/.exec(input)?.[1]
  if (hex) {
    const full =
      hex.length === 3 || hex.length === 4
        ? hex
            .split('')
            .map(c => c + c)
            .join('')
        : hex
    if (full.length !== 6 && full.length !== 8) return null
    const channel = (i: number) => Number.parseInt(full.slice(i, i + 2), 16)
    return {
      r: channel(0),
      g: channel(2),
      b: channel(4),
      a: full.length === 8 ? channel(6) / 255 : 1,
    }
  }

  const fn = /^rgba?\(([^)]+)\)$/.exec(input)?.[1]
  if (fn) {
    const parts = fn
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number)
    const [r, g, b, a = 1] = parts
    if ([r, g, b, a].some(n => n === undefined || Number.isNaN(n))) return null
    return { r: r as number, g: g as number, b: b as number, a }
  }

  return null
}

function luminance({ r, g, b }: Rgba): number {
  const linear = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** Blend a translucent colour over an opaque one. */
function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  }
}

/** WCAG contrast ratio of a foreground over an opaque background, 1 to 21. */
export function contrastRatio(foreground: Rgba, background: Rgba): number {
  const fg = foreground.a < 1 ? over(foreground, background) : foreground
  const l1 = luminance(fg)
  const l2 = luminance(background)
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}
