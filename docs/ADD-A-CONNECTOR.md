# Add a connector

A connector is a plugin that says how an app is connected and reads what is new there. LazyWhale does the rest: the
rows under Settings → Connectors and Settings → Message watcher, when to look, storing each message once,
notifications, and sorting messages into tasks. You write no page code and change nothing in the server.

The working example is [`examples/connector`](examples/connector): the new posts of one JSON Feed, in one manifest and
about 30 lines of code. Why it is built this way is in [CONNECTORS.md](CONNECTORS.md) (Chinese).

## Before you start

What you can build depends on how the app is signed in to:

| The app | What it takes |
|---|---|
| needs no login, or its own program on this Mac is signed in (`cli`, like `gh`) | the plugin alone |
| needs a token, a sign-in page or an address with a code (`token`, `oauth`, `code`) | the plugin, and a reader in `app/server/src/core/appReads.ts` |
| is read through Claude's own connection (`claude`) | the same, and an entry in `app/server/src/signals/connectors.ts` |

The second and third need a piece in LazyWhale because **a plugin never holds a login**. It asks with `ctx.apps`, and
LazyWhale makes the request, only to the addresses the reader allows. Never ask for a token in a plugin's own settings:
they are stored as plain text.

## 1. Copy the example

```sh
cp -R docs/examples/connector plugins/myapp
```

In `package.json`, give it your own `name` and `lazywhale.id` (`publisher.name`). The publisher name `lazywhale` is
kept for the plugins that come with LazyWhale.

To keep the plugin outside this folder, start LazyWhale with `LAZYWHALE_PLUGIN_DIRS=<folder that holds your plugin folders>`.

## 2. Say what it connects

`contributes.connectors` in `package.json`. Texts are not written here but in the plugin's `languages/en.json` (required) and one
file per further language, such as `zh.json`; the manifest names them as `%key%`, the code as `ctx.tr('key')`:

| Field | Meaning |
|---|---|
| `id`, `title` | the app. Messages and settings are stored under the part ids, so do not change those later |
| `category` | where it stands on the page: `chat`, `mail`, `work`, `code`, `design` or `other` |
| `signIn` | the ways to sign in, the usual one first: `claude`, `token`, `oauth`, `code`, `cli` |
| `setup` | optional: what the app cannot be read without, such as a member ID. The Connectors page asks for it (see below) |
| `parts` | what it brings. One sign-in can bring several (Atlassian: Jira and Confluence) |
| `parts[].reads` | what is read, one short line each |
| `parts[].watch` | it has new messages to look for. Leave it out for an app that only connects, like a design tool |

`setup` is a list of `{ key, title, steps, example, pattern }`. `key` is the value's name, also listed in the plugin's
`config`, where the code reads it with `ctx.config.get(key)`; `me.email` and `me.slackUserId` can be asked for. `steps` say
where to find it. `pattern` is a regular expression for the value itself, so a pasted link that holds it works too; the
`example` must match it. Until every value is there, the app is not looked at, and while it is watched its row says "Needs setup". It is never
for a token: what is filled in is stored as plain text. Needs `engines.lazywhale` `^0.1.10`.

Inside `watch`, all in minutes and all optional:

| Field | Meaning | Without it |
|---|---|---|
| `every` | in work hours: the wait after something new, and the longest wait while it is quiet | 5 to 30 |
| `offHours` | the same outside work hours | 15 to 60 |
| `atLeast` | the app's own limit: never looked at more often, whatever the user picks | 0.5 |
| `deadline` | how long one look may take, in **seconds** | 120 |

A second plugin can add parts to an app that is already there: the same `id`, its own `parts`, and no `title`.

## 3. Write `look` and `test`

```ts
ctx.connectors.provide('myapp', {
  test: async (signal) => ({ account: 'who you are there' }),
  look: async (state, signal) => ({ messages, baseline: !state, state: { /* where to go on */ } }),
});
```

- **`look` only reads.** Anything sent to an app goes through the approval gate, never through a connector.
- **Keep nothing yourself.** Return where you got to as `state`. LazyWhale stores it together with the messages and
  gives it back next time. When a look fails, you get the old state again.
- **The first look (`state` is null) is a baseline**: what was there before is not announced.
- **A message's `id` must be the same every time it is found**, and start with your app's name.
- **Messages with one `sourceKey` are one conversation.**
- **Pass `signal` on** to `fetch` or the program you run, so that a look past its deadline really stops.

## 4. Say why it did not work

| Throw | When | What LazyWhale does |
|---|---|---|
| `new RateLimited(message, seconds)` | the app asks you to wait | comes back then, and not earlier. Not a failure |
| `new SignInNeeded(message)` | the login is no longer good | stops, tells the user once, goes on after the next sign-in |
| any other error | the network, a broken answer | tries again, waiting longer each time; says so after three in a row |

Use `SignInNeeded` only when the login itself is refused. One page the user may not see is an ordinary error.

## 5. Check it

```sh
npm run connector -- plugins/myapp address=https://example.com/feed.json
```

This runs the plugin the way LazyWhale does, on a throwaway data folder, and only reads the app. It checks the manifest,
signs in, looks from the start twice (the same ids must come back), then looks for what is new. `setting=value` fills in
the plugin's own settings; `--manifest` checks the manifest without running any of the plugin.

Add a test of your own under `app/server/test/` with made-up answers from the app, like `app/server/test/signals/checkconnector.mts`.
Never put a real token in it.

## 6. Turn it on

Restart LazyWhale. The app is under Settings → Connectors, with a Test button, and what can be watched is under
Settings → Message watcher. If it is not there, Settings → All plugins says what is wrong with the plugin.
