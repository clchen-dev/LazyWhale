# Security

## What LazyWhale can do on your Mac

- The server listens on `127.0.0.1` only and answers only requests for `localhost`. Anyone who can use your Mac account
  can use the page.
- Task sessions run with your rights. They read and write files and run commands without asking at each step
  (`--dangerously-skip-permissions` in Claude Code).
- Outward writes (messages, comments, pushes, pull requests) go through the action gate, a hook on every tool call, and
  wait for your approval. The gate reads what a command says it does. It is a strong check against mistakes, not a
  sandbox against a program that hides what it does: do not run tasks on code you would not run yourself.
- Your data stays in `~/.local/state/lazywhale` and `~/.config/lazywhale`. What a task reads goes to the maker of the
  agent it runs on, as it does when you use that agent yourself.

## Secrets

Tokens belong in `~/.config/lazywhale/secrets/` (mode 600) or the Keychain, never in the repo. LazyWhale refuses a file
write, a commit or a push by a task that carries one.

## Reporting a problem

Please do not open a public issue for a security problem. Use **Security → Report a vulnerability** on
https://github.com/clchen-dev/LazyWhale.
