import { registerActionAdapter, type ActionAdapter } from '../core/classify.ts';
import { atlassian } from './atlassian.ts';
import { gdrive } from './gdrive.ts';
import { grafana } from './grafana.ts';
import { github } from './github.ts';
import { git } from './git.ts';
import { gmail } from './gmail.ts';
import { deploy, http } from './http.ts';
import { jira } from './jira.ts';
import { policy } from './policy.ts';
import { slack } from './slack.ts';

/*
 * The action adapters, in the order the gate asks them (core/classify.ts): the hard rules first, then the code host
 * (its merge refusal and batch rule come before git, since one command line may hold both), then the rest. A new
 * system: one file here with its classify and fixtures, and one line below. Phase 3 of the generic-core plan grows these
 * into the source adapters that also read.
 */
export const ACTION_ADAPTERS: ActionAdapter[] = [policy, github, git, jira, deploy, http, slack, gmail, atlassian, gdrive, grafana];

let done = false;
export function registerBuiltInActionAdapters() {
  if (done) return;
  done = true;
  for (const a of ACTION_ADAPTERS) registerActionAdapter(a);
}
