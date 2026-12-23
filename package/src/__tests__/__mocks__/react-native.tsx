/**
 * A small stand-in for react-native in jest. Host components are plain
 * strings, and the touchables render a host View with the same responder
 * props React Native 0.81 gives it, so the scanner sees the shape it sees on a
 * device.
 */
import { type ReactNode, createElement } from 'react'

type Props = Record<string, unknown> & { children?: ReactNode }

export const View = 'View'
export const Text = 'Text'
export const TextInput = 'TextInput'
export const ScrollView = 'RCTScrollView'

export function Image(props: Props) {
  return createElement('Image', props)
}

function touchable(props: Props) {
  const { onPress, onLongPress, children, ...rest } = props
  return createElement(
    'View',
    {
      accessible: true,
      ...rest,
      onClick: onPress,
      onStartShouldSetResponder: () => true,
      onResponderRelease: onPress ?? onLongPress,
    },
    children,
  )
}

export function Pressable(props: Props) {
  return touchable(props)
}

export function TouchableOpacity(props: Props) {
  return touchable(props)
}

export function Switch({ value, onValueChange, ...rest }: Props) {
  const android = Platform.OS === 'android'
  return createElement(android ? 'AndroidSwitch' : 'RCTSwitch', {
    accessibilityRole: 'switch',
    ...rest,
    [android ? 'on' : 'value']: value === true,
    onChange: onValueChange,
  })
}

export const StyleSheet = {
  create: <T,>(styles: T): T => styles,
  absoluteFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
}

export const useWindowDimensions = jest.fn(() => ({
  width: 390,
  height: 844,
  scale: 3,
  fontScale: 1,
}))

export const Platform = { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
