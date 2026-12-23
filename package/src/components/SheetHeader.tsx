import type { ReactNode, RefObject } from 'react'
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native'

/** From this text size on, the title does not fit between the two buttons. */
const STACKED_FONT_SCALE = 1.5

interface SheetHeaderProps {
  title: string
  titleRef: RefObject<Text | null>
  onCancel: () => void
  /** The button on the right. */
  action?: ReactNode
}

/** The report sheet's header. With large text the title moves to its own row. */
export function SheetHeader({ title, titleRef, onCancel, action }: SheetHeaderProps) {
  const stacked = useWindowDimensions().fontScale >= STACKED_FONT_SCALE
  // On Android a Text can't take screen reader focus unless it is `accessible`,
  // and TalkBack then stays on Cancel when the sheet opens.
  const heading = (
    <Text
      accessible
      accessibilityRole="header"
      ref={titleRef}
      style={[styles.title, stacked && styles.titleStacked]}
    >
      {title}
    </Text>
  )

  return (
    <View style={styles.header}>
      <View style={styles.row}>
        <Pressable
          accessibilityHint="Closes the report without sending it"
          accessibilityLabel="Cancel"
          accessibilityRole="button"
          onPress={onCancel}
          style={styles.button}
        >
          <Text style={styles.buttonText}>Cancel</Text>
        </Pressable>
        {stacked ? null : heading}
        {action ?? <View style={styles.spacer} />}
      </View>
      {stacked ? heading : null}
    </View>
  )
}

const styles = StyleSheet.create({
  header: {
    paddingTop: 56,
    paddingBottom: 12,
    paddingHorizontal: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  button: {
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    minWidth: 64,
    minHeight: 44,
  },
  buttonText: {
    color: '#E7E9EE',
    fontSize: 16,
  },
  spacer: {
    minWidth: 64,
  },
  title: {
    flexShrink: 1,
    textAlign: 'center',
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  titleStacked: {
    textAlign: 'left',
    paddingHorizontal: 4,
  },
})
