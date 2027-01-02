# Your config home

Everything that is yours lives on your Mac, outside every repo, in one folder: your **config home**,
`~/.config/lazywhale/` (or the folder in `LAZYWHALE_HOME`). LazyWhale's own state (the database, transcripts, recordings) is
elsewhere, in its data folder `~/.local/state/lazywhale/` (or `LAZYWHALE_DATA`). `scripts/service.sh install` passes both on when they are set.

```
~/.config/lazywhale/                 mode 700
├── lazywhale.json                   general settings: who you are, Claude, limits, the gate
├── plugins/
│   ├── signals.json            one file per plugin: its own settings, nothing else
│   ├── voice.json
│   └── …                       inbox, follow, memory, status, ui, feedback, update, watch, dispatch, pets, desktop
└── secrets/                    tokens, one per file, mode 600
    ├── jira-token
    └── …
```

| File | What goes in it |
|------|-----------------|
| `lazywhale.json` | The general sections: `me`, `workspace`, `claude`, `limits`, `tagsByTemplate`, `gate`, `service`, `allowedHosts`, and `plugins` (which plugins are off). |
| `plugins/<id>.json` | One plugin's section, without the section name around it. `plugins/signals.json` holds `{ "notify": true, "cadence": { … } }`, the same keys `signals` has in `app/lazywhale.config.example.json`. |
| `secrets/<name>` | One token, nothing else, mode 600. LazyWhale reads the file when it needs the token. |

`claude.skipPermissions` (`true`: Claude Code works without asking; `false`: it asks each time) is where an install starts.
A level chosen on the page (Settings → Autopilot) goes before it.

**Why split it.** A plugin's settings are in a file of their own, so changing one plugin never touches another, and
a new plugin is a new file. A file in `plugins/` wins over the same section in `lazywhale.json`, and replaces that whole
section (defaults fill in what it leaves out). A plugin with no file and no section runs on its defaults.

**Turning a plugin off.** Put `"plugins": { "<id>": false }` in `lazywhale.json` and restart LazyWhale, e.g.
`{ "plugins": { "pets": false } }`. Settings → Plugins lists the ids and shows which run. A core
plugin (LazyWhale chat) cannot be turned off. The plugins and how they work: docs/PLUGINS.md.

**Secrets.** A token never goes into a repo, a commit, a push, a PR, a test or a message. It goes into `secrets/` (or
the Keychain), and code reads it from there at run time. LazyWhale enforces this for every task session: the gate checks
each file write, commit, push and outgoing message, and refuses the call when it carries a token (`app/server/src/secrets.ts`).
That includes token shapes it knows (Slack, GitHub, Atlassian, AWS, Anthropic, OpenAI, Google, private keys, JWTs),
a random-looking value given to a name like `password` or `api_key`, and the exact value of any file in your
`secrets/`. The check names the kind and where it was found, never the value.

| Token | File | Or |
|-------|------|----|
| Jira API token (optional) | `secrets/jira-token` | the Keychain item `lazywhale-jira` |
| Slack user token (for `signals.slackVia: "api"`) | — | the Keychain item `slack-user-token` |

## Setting it up

A new install:

```sh
mkdir -p ~/.config/lazywhale/plugins ~/.config/lazywhale/secrets && chmod 700 ~/.config/lazywhale ~/.config/lazywhale/secrets
cp app/lazywhale.config.example.json ~/.config/lazywhale/lazywhale.json      # then edit; move plugin sections out as you like
```

An install from before the config home has its settings in the repo's git-ignored `lazywhale.config.json`. LazyWhale still reads
it while there is no `~/.config/lazywhale/lazywhale.json`. To move to the config home:

```sh
node scripts/config-migrate.mjs --dry-run   # shows what it would write
node scripts/config-migrate.mjs             # writes lazywhale.json, plugins/*.json, copies the Jira token to secrets/
```

It deletes nothing. Restart LazyWhale. Settings → About should then show `~/.config/lazywhale/lazywhale.json`. After that, delete
the old `lazywhale.config.json` and `~/.local/state/moss/jira-token` yourself.

Settings → About shows the config home, the general settings file in use, each plugin file found, and the secrets
folder. A read-only value on the Settings page says which file and key to change.

## For tests

`LAZYWHALE_CONFIG=<file>` makes LazyWhale read that one file as its general settings, with no plugin files, unless `LAZYWHALE_HOME`
is set too. Tests use it with a throwaway file. `app/server/test/system/config.mts` covers the layout and the migration.
