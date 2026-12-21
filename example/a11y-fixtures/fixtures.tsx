/**
 * Accessibility scan fixtures (T1). Each violation screen plants exactly one
 * violation of one rule and is otherwise compliant; the last screen follows
 * every rule. `package/src/__tests__/a11yFixtures.test.tsx` scans each one and
 * expects exactly that.
 *
 * Imports stay limited to react and react-native so the SDK's jest suite can
 * render these screens without the app.
 */
import { useState } from 'react'
import type { ReactNode } from 'react'
import { Image, Pressable, StyleSheet, Switch, Text, View } from 'react-native'

const logo = require('../assets/images/react-logo.png')

export type FixtureRule =
  | 'name-missing'
  | 'role-missing'
  | 'image-alt'
  | 'touch-target'
  | 'text-scaling'
  | 'state-missing'
  | 'label-generic'
  | 'label-duplicate'
  | 'contrast'

export interface Fixture {
  id: FixtureRule | 'compliant'
  title: string
  /** The one rule this screen breaks, or null for the compliant screen. */
  rule: FixtureRule | null
  Screen: () => ReactNode
}

function noop() {}

function FixtureScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {children}
    </View>
  )
}

function SaveButton() {
  return (
    <Pressable
      accessibilityLabel="Save draft"
      accessibilityRole="button"
      onPress={noop}
      style={styles.button}
    >
      <Text style={styles.buttonText}>Save</Text>
    </Pressable>
  )
}

function NameMissingScreen() {
  return (
    <FixtureScreen title="Missing name">
      {/* Violation: an icon-only button with no label. */}
      <Pressable accessibilityRole="button" onPress={noop} style={styles.iconButton}>
        <View style={styles.iconShape} />
      </Pressable>
    </FixtureScreen>
  )
}

function RoleMissingScreen() {
  return (
    <FixtureScreen title="Missing role">
      {/* Violation: pressable with no role. */}
      <Pressable accessibilityLabel="Save draft" onPress={noop} style={styles.button}>
        <Text style={styles.buttonText}>Save</Text>
      </Pressable>
    </FixtureScreen>
  )
}

function ImageAltScreen() {
  return (
    <FixtureScreen title="Image without text">
      {/* Violation: informative image with no label. */}
      <Image source={logo} style={styles.image} />
    </FixtureScreen>
  )
}

function TouchTargetScreen() {
  return (
    <FixtureScreen title="Small touch target">
      {/* Violation: 20 x 20 pt close button. */}
      <Pressable
        accessibilityLabel="Close"
        accessibilityRole="button"
        onPress={noop}
        style={styles.tinyButton}
      >
        <Text style={styles.tinyText}>×</Text>
      </Pressable>
    </FixtureScreen>
  )
}

function TextScalingScreen() {
  return (
    <FixtureScreen title="Text that cannot scale">
      {/* Violation: text locked at its default size. */}
      <Text allowFontScaling={false} style={styles.body}>
        Your order ships tomorrow.
      </Text>
    </FixtureScreen>
  )
}

function StateMissingScreen() {
  return (
    <FixtureScreen title="Checkbox without state">
      {/* Violation: checkbox role with no checked state. */}
      <Pressable
        accessibilityLabel="Accept the terms"
        accessibilityRole="checkbox"
        onPress={noop}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Accept the terms</Text>
      </Pressable>
    </FixtureScreen>
  )
}

function LabelGenericScreen() {
  return (
    <FixtureScreen title="Generic label">
      {/* Violation: the label says what it is, not what it does. */}
      <Pressable
        accessibilityLabel="Button"
        accessibilityRole="button"
        onPress={noop}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Go</Text>
      </Pressable>
    </FixtureScreen>
  )
}

function LabelDuplicateScreen() {
  return (
    <FixtureScreen title="Duplicate labels">
      {/* Violation: two "Delete" buttons that delete different things. */}
      <Pressable
        accessibilityLabel="Delete"
        accessibilityRole="button"
        onPress={() => console.log('delete draft')}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Delete</Text>
      </Pressable>
      <Pressable
        accessibilityLabel="Delete"
        accessibilityRole="button"
        onPress={() => console.log('delete account')}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Delete</Text>
      </Pressable>
    </FixtureScreen>
  )
}

function ContrastScreen() {
  return (
    <FixtureScreen title="Low contrast">
      {/* Violation: light grey on white, about 2.3:1. */}
      <Text style={styles.faint}>Free shipping on orders over $50</Text>
    </FixtureScreen>
  )
}

function CompliantScreen() {
  const [notifications, setNotifications] = useState(true)
  const [accepted, setAccepted] = useState(false)
  return (
    <FixtureScreen title="Follows every rule">
      <Image accessibilityLabel="React logo" source={logo} style={styles.image} />
      <Text style={styles.body}>Your order ships tomorrow.</Text>
      <SaveButton />
      <Pressable
        accessibilityLabel="Accept the terms"
        accessibilityRole="checkbox"
        accessibilityState={{ checked: accepted }}
        onPress={() => setAccepted(value => !value)}
        style={styles.button}
      >
        <Text style={styles.buttonText}>
          {accepted ? 'Accepted' : 'Accept the terms'}
        </Text>
      </Pressable>
      <Switch
        accessibilityLabel="Order notifications"
        onValueChange={setNotifications}
        value={notifications}
      />
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Image source={logo} style={styles.decoration} />
      </View>
    </FixtureScreen>
  )
}

export const FIXTURES: Fixture[] = [
  {
    id: 'name-missing',
    title: 'Missing name',
    rule: 'name-missing',
    Screen: NameMissingScreen,
  },
  {
    id: 'role-missing',
    title: 'Missing role',
    rule: 'role-missing',
    Screen: RoleMissingScreen,
  },
  {
    id: 'image-alt',
    title: 'Image without text',
    rule: 'image-alt',
    Screen: ImageAltScreen,
  },
  {
    id: 'touch-target',
    title: 'Small touch target',
    rule: 'touch-target',
    Screen: TouchTargetScreen,
  },
  {
    id: 'text-scaling',
    title: 'Text that cannot scale',
    rule: 'text-scaling',
    Screen: TextScalingScreen,
  },
  {
    id: 'state-missing',
    title: 'Checkbox without state',
    rule: 'state-missing',
    Screen: StateMissingScreen,
  },
  {
    id: 'label-generic',
    title: 'Generic label',
    rule: 'label-generic',
    Screen: LabelGenericScreen,
  },
  {
    id: 'label-duplicate',
    title: 'Duplicate labels',
    rule: 'label-duplicate',
    Screen: LabelDuplicateScreen,
  },
  { id: 'contrast', title: 'Low contrast', rule: 'contrast', Screen: ContrastScreen },
  { id: 'compliant', title: 'Follows every rule', rule: null, Screen: CompliantScreen },
]

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    gap: 16,
    padding: 24,
    backgroundColor: '#FFFFFF',
  },
  title: {
    color: '#111111',
    fontSize: 24,
    fontWeight: '700',
  },
  body: {
    color: '#333333',
    fontSize: 16,
  },
  faint: {
    color: '#AAAAAA',
    fontSize: 16,
  },
  button: {
    minWidth: 120,
    width: 200,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: '#1F4FD8',
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  iconButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    backgroundColor: '#1F4FD8',
  },
  iconShape: {
    width: 20,
    height: 20,
    borderRadius: 4,
    backgroundColor: '#FFFFFF',
  },
  tinyButton: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: '#1F4FD8',
  },
  tinyText: {
    color: '#FFFFFF',
    fontSize: 12,
  },
  image: {
    width: 96,
    height: 96,
  },
  decoration: {
    width: 32,
    height: 32,
  },
})
