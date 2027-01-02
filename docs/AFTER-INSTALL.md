# After the install

LazyWhale works once `scripts/setup.sh` is done. Everything here is optional: connecting apps, voice input, a second
Claude account, and the settings file.

## Settings

Your settings live outside the repo, in `~/.config/lazywhale/lazywhale.json`. Setup writes a short one; every key and its
default is in `app/lazywhale.config.example.json`, and the layout is in [CONFIG.md](CONFIG.md). Restart after a change:
`scripts/service.sh restart`.

| Key | What it is |
|---|---|
| `me.name`, `me.short` | Your name, and what tasks should call you |
| `me.role` | One phrase the prompts use, for example `a backend engineer at Acme` |
| `me.email`, `me.slackUserId`, `me.githubLogin`, `me.jiraAccountId` | Who you are in those apps, so a mention of you is recognised. Slack: your profile > ⋮ > Copy member ID. Jira: the last part of your profile's address |
| `me.voiceFile` | A Markdown file that describes how you write; read before a message is drafted in your name |
| `workspace.repo`, `workspace.base` | Only when one git repo of yours holds your instructions, skills and projects together: every task is then a worktree of it, cut from `workspace.base` (`origin/main` by default). Without it your projects are in the folder picked in Settings → General |
| `workspace.taskRoot` | Where the task folders go (`~/lazywhale-tasks`) |
| `limits.runningSessions` | How many tasks work at once; 4 is a safe start on a laptop |
| `limits.tags.review` | How many code reviews run at once |
| `memory` | What you correct becomes notes, which later tasks read. `memory.enabled: false` turns it off |
| `signals.notify` | Notifications. To have a click open LazyWhale, let the browser show them (Settings → Notifications) |

How much Claude Code asks is chosen under Settings → Autopilot; the action gate holds what goes out in each. What may go out without
a card is listed under Settings → Auto rules. Leave the rules that are off as they are until you have read what each
would let through.

## Connecting apps

Turn each on under **Settings → Connectors**. Slack, Gmail, Jira and Confluence are read through the connectors of your
claude.ai account, so there is no token to create: on claude.ai, Settings > Connectors, connect the app, then turn it on
in LazyWhale. Reading them uses your Claude subscription, a little at each look.

**GitHub** comes through the `gh` program: install it from https://cli.github.com (or `brew install gh`), then run
`gh auth login`.

**Jira with a token** (optional; no Claude call at each look). Create one at
https://id.atlassian.com/manage-profile/security/api-tokens, copy it, then:

```sh
(umask 077; pbpaste > ~/.config/lazywhale/secrets/jira-token)
```

LazyWhale uses it within 10 minutes. The Keychain works too:
`security add-generic-password -s lazywhale-jira -a you@example.com -w`, which asks for the value.

**Personal Gmail and QQ Mail** are connected on the same page, with an app password, and only read.

## Voice input

```sh
brew install ffmpeg
```

On Apple silicon that is all. The recognizer (Qwen3-ASR 1.7B, about 2.7 GB) is downloaded the first time you click a
microphone; Settings → Voice input shows how far it is. It runs on your Mac and the audio never leaves it. It uses about
2.5 GB of memory while in use, freed after 10 idle minutes. To fetch it beforehand: `scripts/voice-qwen.sh`.

**Whisper** is the fallback, and what an Intel Mac uses:

```sh
brew install whisper-cpp
mkdir -p ~/.local/state/lazywhale/models && cd ~/.local/state/lazywhale/models
curl -L -O https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-q5_0.bin        # 1.1 GB
curl -L -O https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin         # 0.9 MB, optional
```

The second file cuts silence out first, so a long recording does not repeat itself. Hold the right Option key to talk,
let go to stop; Esc cancels. Nothing is sent until you send it. **Claude cleanup** (Settings → Voice input, off at first)
adds a short Claude call per recording that fixes misheard words and drops filler words.

The keys under `voice` in the settings file: `enabled`, `lang` (`auto`, `zh`, `en`), `vocabulary` (names the recognizer
should know), `polishModel`, `model` and `vadModel` (other Whisper files), `whisper` and `ffmpeg` (program paths),
`qwenPython` and `qwenModel` (your own Python and model folder; then nothing is downloaded).

## Codex beside Claude

`scripts/setup.sh --agent both` adds it. LazyWhale runs its own copy of Codex, in the version it was tested with, in
`~/.local/state/lazywhale/plugins/lazywhale.codex/cli`, with a sign-in of its own; your Codex is not touched. Start a task
on it with the arrow beside **+**.

## More Claude accounts

Settings → Claude accounts → **Add account**, then sign in on the page it links to. Connectors stay with the first
account, and your Claude Code settings, skills and plugins are shared. An MCP server that needs a sign-in has to be
signed in once more: run `/mcp` in a task on the other account.

## The task sessions from a terminal

They live in tmux: `tmux -L lazywhale attach -t M-3` opens task 3.
