# Where your data goes

LazyWhale has no server and collects nothing: no account, no usage numbers, no crash reports. It is a program on your Mac.
What leaves the Mac goes to the services you connect, listed here.

## What leaves your Mac

| To | What | When |
|----|------|------|
| The maker of the agent you connect: OpenAI (Codex), Anthropic (Claude Code), xAI (Grok; it may also reach Cursor's servers), OpenCode (its own models, free or with the Go subscription; it passes what you write to the maker of the model. The model menu marks the free models whose makers may use it to improve them) | What you write, the pictures and files you attach, and everything a task reads while it works: files, command output, web pages, messages | You talk to the main chat, or a task or an automation runs on it |
| The model API you add (Anthropic, OpenAI, DeepSeek, OpenRouter, Google and others, or an address of your own) | The same, and its API key. When OpenCode runs on your own API, the words go to that API, not to OpenCode | It is the AI in use. A model on your own Mac gets it without anything leaving |
| The AI in use, for short questions | New messages from the apps being watched, to judge whether they need you; a task's words, for its title, its summary and the lines on a card | The message watcher is on; a task moves on |
| The AI in use, after you speak | The recognised text, the words of the open task and your dictionary. Never the recording | "AI cleanup" is on (Settings → Voice input). It is off until you turn it on |
| Slack, GitHub, Jira, Confluence, Gmail and other apps you connect | Requests to read; what you approved to be sent, or a rule of yours sends | They are connected |
| The maker of each agent you are signed in to | A request for the list of apps your account there is connected to. LazyWhale keeps their names and whether they work | You open Settings → Connectors |
| claude.ai | What a connector of your Claude account is asked and answers passes through Anthropic | You use a connector of claude.ai |
| The Claude account whose app you turned on in Settings → Message watcher | A request to read that app for new messages, and what it finds there. LazyWhale keeps the messages that are for you | You turned that app on. Every one is off at first |
| The push service of your phone's browser (Apple, Google, Mozilla, Microsoft) | The notification, encrypted for that phone: the service cannot read it | Phone notifications are on |
| Tailscale | The connection between your phone and the Mac, encrypted end to end | You turned phone access on |
| GitHub | A request for the newest version. Nothing about you beyond what any download shows (your IP address) | Every hour, and when you check for updates |
| GitHub | A request for the list of plugins in LazyWhale's repository. What you type in the search stays on the Mac | You use "Find plugins on GitHub" (Settings → All plugins) |
| captive.apple.com, and the service of each agent switched on in Settings → Models and of each API you added | An empty request, to see whether the network works | The network check |
| OpenAI, Anthropic, xAI, GitHub, npm, Hugging Face, PyPI, conda-forge, Homebrew | A download | You install an agent, a tool or a speech model from the page, or run the setup script |

What those services keep, for how long, and whether they train on it is set by your account with them, not by LazyWhale.

## Your voice

Speech becomes text on the Mac itself, with the recognizer picked in Settings → Voice input. The recording is not sent to any service. Spoken on the
phone, it goes to your Mac over your own connection and nowhere else. The newest 20 recordings stay on the Mac so that one
can be recognised again (`voice.keep`; `0` keeps none).

## What stays, and for how long

Everything is in `~/.local/state/lazywhale` (the data) and `~/.config/lazywhale` (the settings). Keys you type on the page
are in the Keychain.

| What | How long |
|------|----------|
| Every conversation, also of finished tasks (`conversations/`) | For good |
| The main chat, tasks and their summaries, memory | For good (`limits.retention.chatDays` sets a limit for the main chat) |
| Claude Code's own copy of a finished task's conversation | 7 days (`limits.transcriptDays`) |
| A finished task's timeline | 90 days |
| Messages the watcher brought in | 30 days, longer while a task about them is open |
| The text of something you approved or refused | 30 days; its one-line summary stays. One you edited stays whole |
| Recordings | The newest 20 |
| Files and pictures you attached (`uploads/`) | Until you delete them |
| A daily copy of the database (`backups/`) | The newest 3, and the one from before the last change of its format. After an update was taken back, also the one from before that (`undone-*.db`) |
| How often each plugin was called, how long it took and how often it failed (numbers only) | 14 days |
| What LazyWhale and its plugins did and what went wrong (`logs/`) | 7 days. Keys and passwords it recognises are masked first |

Other agents keep their own history in LazyWhale's folder for them (`executors/`), apart from the one you use in a terminal.

## Deleting it

- **Stop something leaving:** disconnect the app in Settings → Connectors, or sign the agent out or remove the API in
  Settings → Models. Removing an API deletes its key from the Keychain.
- **One conversation:** there is no button for it yet. Its folder is `~/.local/state/lazywhale/conversations/<number>`;
  the `about.json` inside says which one it is. Its title stays in the history.
- **Everything:** remove the APIs and added tools on the page first, so that their keys go too, then follow "Removing" in
  [INSTALL.md](INSTALL.md). What a service already received has to be deleted there.
