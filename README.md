<h1 align="center">Mite SDK</h1>

<p align="center">
  Bug reporting, release management, and feature requests for React Native apps.
</p>

<p align="center">
  <a href="https://usemite.com"><strong>usemite.com</strong></a> ·
  <a href="https://usemite.com/docs/react-native"><strong>usemite.com/docs</strong></a> ·
  <a href="https://www.npmjs.com/package/@usemite/sdk"><strong>npm</strong></a>
</p>

---

Mite gives your users a way to report bugs from inside your app — a shake
gesture, an annotated screenshot, and the device context you need to fix the
problem. It also shows release notes after an update, collects feature
requests, and asks happy users for a store review.

```bash
npm install @usemite/sdk
```

**New here?** Start at [usemite.com](https://usemite.com) to create a project
and get an API key, then follow the
[Getting Started guide](https://usemite.com/docs/react-native).

**Already installed?** The full SDK reference is in
[usemite.com/docs](https://usemite.com/docs/react-native), and the package README is in
[`package/`](package/README.md).

## Repository

This is a Bun workspace monorepo:

| Directory | Contents |
| --- | --- |
| [`package/`](package) | The `@usemite/sdk` package |
| [`example/`](example) | Expo demo app |

```bash
bun install
bun typescript          # typecheck every workspace
cd package && bun run test # run SDK tests
cd example && bun start # run the demo app
```

CI runs lint, format and typecheck. The SDK tests run in a git hook before each
push, and the push is refused if they fail. `bun install` turns the hook on.

The guides live in the [usemite/mite](https://github.com/usemite/mite) repo, in
`content/docs`, and are served at [usemite.com/docs](https://usemite.com/docs).

## License

MIT
