import { config } from '../config.ts';

/*
 * No session connects to a remote production environment. Every shell command of a session passes here (a rule the
 * gate always runs) and is refused when it would reach one of the hosts named in `gate.prodHosts` (a jump server, by
 * name or alias) with a connecting tool, use such a host as a proxy jump, or fetch credentials for a remote cluster.
 * The user runs those by hand. A mere mention of the host (a note, a doc, a grep) is fine.
 * (prodGuard.ts), where the hosts were written into the code; here they are a setting. Cluster commands themselves
 * (kubectl and friends) are refused by the gate's own hard rule already.
 */

/**
 * A connecting tool run as a command word: at the start, after a separator or a space (so also after a wrapper such
 * as `time`, `sudo` or `env X=1`), with or without a path in front of it (/usr/bin/ssh) and with or without quotes
 * ("ssh"). The first form of this rule knew only the bare word and let those through.
 */
const REMOTE = String.raw`(^|[;&|({\x60\s"'])(?:[\w.~/-]*/)?(ssh|scp|sftp|rsync|mosh|autossh|sshpass|sshfs|nc|ncat|telnet)["']?(\s[^;&|\n]*)?`;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Why a command must not run (it reaches production), or null when it is fine. */
export function prodAccessReason(raw: string, hosts: string[] = config.gate.prodHosts): string | null {
  // A command continued on the next line is one command.
  const command = raw.replace(/\\\r?\n/g, ' ');
  const said = (what: string) => `LazyWhale hard rule: no session may connect to ${what} or any remote production environment. Do not retry or work around this. Prepare the exact commands for the user, ask them to run them by hand, and to send back the output.`;
  for (const h of hosts) {
    const host = String.raw`(^|[\s@:=,'"])${esc(h)}(?![\w-])`;
    if (new RegExp(REMOTE + host, 'im').test(command)) return said(`the production host ${h}`);
    if (new RegExp(String.raw`(ProxyJump|-J)\s*=?\s*\S*(?<![\w-])${esc(h)}(?![\w-])`, 'im').test(command)) return said(`the production host ${h}`);
  }
  if (/\b(aws\s+eks\s+update-kubeconfig|gcloud\s+container\s+clusters\s+get-credentials|az\s+aks\s+get-credentials)\b/im.test(command)) return said('a remote cluster (fetching its credentials)');
  return null;
}
