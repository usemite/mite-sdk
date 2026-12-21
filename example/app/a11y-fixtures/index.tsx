import { FIXTURES } from '@/a11y-fixtures/fixtures'
import { Redirect, Stack, useRouter } from 'expo-router'
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native'

/**
 * Dev-only list of the accessibility scan fixtures. Each screen is scanned
 * once after it settles; use the dev menu's "Scan this screen" to rescan.
 */
export default function A11yFixturesList() {
  const router = useRouter()
  if (!__DEV__) return <Redirect href="/" />

  return (
    <ScrollView contentContainerStyle={styles.list} style={styles.screen}>
      <Stack.Screen options={{ title: 'A11y fixtures' }} />
      {FIXTURES.map(fixture => (
        <Pressable
          accessibilityRole="button"
          key={fixture.id}
          onPress={() => router.push(`/a11y-fixtures/${fixture.id}`)}
          style={styles.row}
        >
          <Text style={styles.rowTitle}>{fixture.title}</Text>
          <Text style={styles.rowDetail}>
            {fixture.rule ? `Plants one ${fixture.rule} violation` : 'No violations'}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: {
    backgroundColor: '#FFFFFF',
  },
  list: {
    padding: 16,
    gap: 8,
  },
  row: {
    minHeight: 56,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#F2F4F7',
  },
  rowTitle: {
    color: '#111111',
    fontSize: 16,
    fontWeight: '600',
  },
  rowDetail: {
    color: '#4A4F57',
    fontSize: 13,
  },
})
