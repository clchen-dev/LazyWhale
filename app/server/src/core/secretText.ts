import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.ts';

/*
 * Secrets in a text: finding them and masking them. What counts is in secrets.ts, which reads files, commits and pushes
 * with this. It imports the configuration and nothing else, because the log (core/log.ts) masks with it, and
 * everything logs.
 */

export interface Finding { kind: string; where: string; sample: string }

const PATTERNS: [string, RegExp][] = [
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ['Slack webhook', /https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+/g],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g],
  ['Atlassian API token', /\bATATT3[A-Za-z0-9_\-=]{30,}/g],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
];
/**
 * name = "value" where the name says it is secret and the value looks random (not a placeholder). The name's parts
 * around the secret word are bounded: unbounded, a 12 KB line of `.token.token…` took 26 s on the server's only
 * thread (docs/SECURITY-UPGRADE.md S09). Lines over ASSIGNED_MAX characters skip this pass (minified files, data);
 * the token shapes above still run on them.
 */
const ASSIGNED = /\b([A-Za-z0-9_.-]{0,64}(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]{0,64})["']?\s*[:=]\s*["']([^"'\s]{16,512})["']/gi;
const ASSIGNED_MAX = 4096;
const PLACEHOLDER = /^(\$\{?|<|\{\{|xxx|your|example|changeme|dummy|test|fake|redacted|\*+)/i;

/** Bits per character: a random token is near 4 or more; words and paths are well below. */
function entropy(s: string): number {
  const n = new Map<string, number>();
  for (const c of s) n.set(c, (n.get(c) ?? 0) + 1);
  let e = 0;
  for (const k of n.values()) { const p = k / s.length; e -= p * Math.log2(p); }
  return e;
}

/**
 * Files in the secrets folder the check cannot match: one value per file is matched exactly, a file of several lines
 * (notes with a few passwords in them) is not. Named in the doctor report with the advice to split it.
 */
export function unmatchedSecretFiles(): string[] {
  try {
    if (!existsSync(config.secretsDir)) return [];
    return execFileSync('find', [config.secretsDir, '-maxdepth', '3', '-type', 'f'], { encoding: 'utf8', timeout: 3000 }).split('\n').filter(Boolean)
      .filter((f) => { try { return readFileSync(f, 'utf8').trim().includes('\n'); } catch { return false; } });
  } catch { return []; }
}

/** For a test: read the secrets folder again. */
export const _forgetOwn = () => { ownCache = null; };

/** Whether the value of such an assignment looks random: no placeholder, no word. */
const looksSecret = (v: string) => !(PLACEHOLDER.test(v) || /^[a-z]+$/i.test(v) || entropy(v) < 3.5 || !/\d/.test(v) || !/[A-Za-z]/.test(v));

export const mask = (v: string) => `${v.slice(0, 4)}… (${v.length} characters)`;

/**
 * The user's own secret values: every file in the secrets folder, and the Jira token file. Kept in memory a minute
 * (every tool call of every session passes here), never written anywhere.
 */
let ownCache: { at: number; values: string[] } | null = null;
function ownSecrets(): string[] {
  if (ownCache && Date.now() - ownCache.at < 60_000) return ownCache.values;
  const out: string[] = [];
  const add = (f: string) => { try { const v = readFileSync(f, 'utf8').trim(); if (v.length >= 12 && !v.includes('\n')) out.push(v); } catch { /* not there */ } };
  add(config.signals.jiraTokenFile);
  // LazyWhale's own hook secret: with it, a process can call the hook and MCP routes as a session.
  add(join(config.dataDir, 'hook-secret'));
  try {
    if (existsSync(config.secretsDir)) for (const f of execFileSync('find', [config.secretsDir, '-maxdepth', '3', '-type', 'f'], { encoding: 'utf8', timeout: 3000 }).split('\n').filter(Boolean)) add(f);
  } catch { /* unreadable */ }
  ownCache = { at: Date.now(), values: out };
  return out;
}

/** Secrets in a text. `where` names the text (a file, "the commit", "the PR body"). */
export function findSecrets(text: string, where: string, own = ownSecrets()): Finding[] {
  if (!text) return [];
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (kind: string, v: string) => { if (seen.has(v)) return; seen.add(v); out.push({ kind, where, sample: mask(v) }); };
  for (const [kind, re] of PATTERNS) for (const m of text.matchAll(re)) add(kind, m[0]);
  const short = text.length <= ASSIGNED_MAX ? text : text.split('\n').filter((l) => l.length <= ASSIGNED_MAX).join('\n');
  for (const m of short.matchAll(ASSIGNED)) {
    const v = m[2]!;
    if (!looksSecret(v)) continue;
    add(`a value for ${m[1]}`, v);
  }
  for (const v of own) if (text.includes(v)) add('one of your own tokens', v);
  return out;
}

/** A private key from its first line to its last, or to the end of the text. */
const WHOLE_KEY = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/g;

/** The text with everything findSecrets would report replaced by `mark` (a private key as a whole), and how many places that were. */
export function maskSecrets(text: string, mark: string, own = ownSecrets()): { text: string; n: number } {
  if (text.length < 12) return { text, n: 0 };
  let n = 0;
  const hide = () => { n++; return mark; };
  let t = text;
  for (const v of own) if (t.includes(v)) { const parts = t.split(v); n += parts.length - 1; t = parts.join(mark); }
  t = t.replace(WHOLE_KEY, hide);
  for (const [, re] of PATTERNS) t = t.replace(re, hide);
  if (/passw|secret|token|key/i.test(t)) {
    const assigned = (s: string) => s.replace(ASSIGNED, (all: string, _name: string, v: string) => (v !== mark && looksSecret(v) ? `${all.slice(0, -1 - v.length)}${hide()}${all.slice(-1)}` : all));
    if (t.length <= ASSIGNED_MAX) t = assigned(t);
    else {
      // As in findSecrets, a very long line skips this pass; the lines around it do not.
      const out: string[] = [];
      let short: string[] = [];
      const flush = () => { if (short.length) out.push(assigned(short.join('\n'))); short = []; };
      for (const l of t.split('\n')) if (l.length > ASSIGNED_MAX) { flush(); out.push(l); } else short.push(l);
      flush();
      t = out.join('\n');
    }
  }
  return { text: t, n };
}
