import type { AppConnection } from '@ws/shared';
import type { App } from '../../core/connectorList.ts';
import { CONNECTORS, type ConnectorId } from '../../signals/connectors.ts';
import { via as jiraVia } from '../../signals/jira.ts';
import { slackViaApi } from '../../signals/slackApi.ts';

/*
 * How each app is signed in now. Most have one way, the one its plugin declares. Two are read by LazyWhale itself with a
 * token when there is one and through Claude otherwise (app/server/src/signals), so the answer is there.
 */

export type Way = AppConnection['via']['kind'];

const READERS: Record<string, () => Promise<Way>> = {
  slack: async () => ((await slackViaApi()) ? 'token' : 'claude'),
  atlassian: async () => ((await jiraVia()) === 'api' ? 'token' : 'claude'),
};
/** An app whose plugin names no way to sign in does it in its own way. */
export const wayOf = async (a: Pick<App, 'id' | 'signIn'>): Promise<Way> => READERS[a.id]?.() ?? a.signIn[0] ?? 'own';
/** The claude.ai connector an app is read through when its way is Claude. */
export const claudeConnector = (app: string): ConnectorId | null => CONNECTORS.find((c) => c.id === app)?.id ?? null;
