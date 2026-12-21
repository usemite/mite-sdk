import { Redirect, Stack } from 'expo-router'
import { FIXTURES, type Fixture } from './fixtures'

/**
 * A route per fixture, not one `[id]` route, because the scanner files
 * findings under the route name and scans each route once per session.
 */
export function fixtureRoute(id: Fixture['id']) {
  const fixture = FIXTURES.find(f => f.id === id) as Fixture
  return function FixtureRoute() {
    if (!__DEV__) return <Redirect href="/" />
    return (
      <>
        <Stack.Screen options={{ title: fixture.title }} />
        <fixture.Screen />
      </>
    )
  }
}
