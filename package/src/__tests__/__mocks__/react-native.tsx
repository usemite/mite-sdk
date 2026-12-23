/**
 * A small stand-in for react-native in jest. Host components are plain
 * strings, and the touchables render a host View with the same responder
 * props React Native 0.81 gives it, so the scanner sees the shape it sees on a
 * device.
 */
import { Fragment, type ReactNode, createElement } from 'react'

type Props = Record<string, unknown> & { children?: ReactNode }

export const View = 'View'
export const Text = 'Text'
export const TextInput = 'TextInput'
export const ScrollView = 'RCTScrollView'
export const ActivityIndicator = 'ActivityIndicator'
export const KeyboardAvoidingView = 'View'

export function Modal({ visible, children, ...rest }: Props) {
  return visible ? createElement('ModalHostView', rest, children) : null
}

export function FlatList({ data, renderItem, keyExtractor }: Props) {
  const render = renderItem as (row: { item: unknown }) => ReactNode
  const keyOf = keyExtractor as (item: unknown) => string
  return createElement(
    'RCTScrollView',
    null,
    (data as unknown[]).map(item =>
      createElement(Fragment, { key: keyOf(item) }, render({ item })),
    ),
  )
}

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

export const Platform = { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }

export const StatusBar = { currentHeight: 24 }

/** Tests change `fontScale` to render at a larger text size. */
export const windowDimensions = { width: 390, height: 844, scale: 3, fontScale: 1 }

export function useWindowDimensions() {
  return windowDimensions
}

export function useColorScheme() {
  return 'light'
}
