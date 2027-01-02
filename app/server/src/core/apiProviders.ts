import type { ApiFormat, ApiProvider } from '@ws/shared';
import type { Text } from '@lazywhale/language';
import { every } from '../languages.ts';

/*
 * The model APIs a user adds with a key only (docs/MODEL-ACCESS.md "填 API"). One entry is all a provider needs; the
 * addresses were checked against each one's own documentation on 2026-12-31. `format` is the one LazyWhale speaks to it.
 */

const same = (s: string): Text => ({ en: s });
const CN = every('apiProviders.mainlandChina'), INTL = every('apiProviders.international');

export interface Provider extends ApiProvider {
  format: ApiFormat;
  /** A read that fails on a wrong key, where listing the models does not. */
  keyCheck?: string;
  /** What is left on the account: the path after the base, and how to read the answer. */
  balance?: { path: string; read: (j: never, site: string) => { amount: number; currency: string }[] };
  /** The provider's name in apiPrices.json, by site. */
  prices?: Record<string, string>;
}

export const PROVIDERS: Provider[] = [
  { id: 'anthropic', title: same('Anthropic (Claude)'), format: 'messages', local: false, keyPage: 'https://platform.claude.com/settings/keys',
    sites: [{ id: 'main', title: INTL, base: 'https://api.anthropic.com' }], prices: { main: 'anthropic' } },
  { id: 'openai', title: same('OpenAI'), format: 'responses', local: false, keyPage: 'https://platform.openai.com/api-keys',
    sites: [{ id: 'main', title: INTL, base: 'https://api.openai.com/v1' }], prices: { main: 'openai' } },
  { id: 'gemini', title: same('Google Gemini'), format: 'chat', local: false, keyPage: 'https://aistudio.google.com/apikey',
    sites: [{ id: 'main', title: INTL, base: 'https://generativelanguage.googleapis.com/v1beta/openai' }], prices: { main: 'google' } },
  { id: 'xai', title: same('xAI (Grok)'), format: 'chat', local: false, keyPage: 'https://console.x.ai',
    sites: [{ id: 'main', title: INTL, base: 'https://api.grok.com/v1' }], prices: { main: 'xai' } },
  { id: 'deepseek', title: same('DeepSeek'), format: 'chat', local: false, keyPage: 'https://platform.deepseek.com/api_keys',
    sites: [{ id: 'main', title: INTL, base: 'https://api.deepseek.com' }], prices: { main: 'deepseek' },
    balance: { path: '/user/balance', read: (j: { balance_infos?: { currency: string; total_balance: string }[] }) => (j.balance_infos ?? []).map((b) => ({ amount: Number(b.total_balance), currency: b.currency })) } },
  { id: 'kimi', title: same('Kimi'), format: 'chat', local: false, keyPage: 'https://platform.kimi.com',
    sites: [{ id: 'cn', title: CN, base: 'https://api.moonshot.cn/v1' }, { id: 'intl', title: INTL, base: 'https://api.moonshot.ai/v1' }], prices: { cn: 'moonshotai-cn', intl: 'moonshotai' },
    balance: { path: '/users/me/balance', read: (j: { data?: { available_balance?: number } }, site) => [{ amount: Number(j.data?.available_balance), currency: site === 'cn' ? 'CNY' : 'USD' }] } },
  { id: 'qwen', title: every('apiProviders.qwen'), format: 'chat', local: false, keyPage: 'https://bailian.console.aliyun.com',
    sites: [{ id: 'cn', title: CN, base: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, { id: 'intl', title: INTL, base: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' }], prices: { cn: 'alibaba-cn', intl: 'alibaba' } },
  { id: 'minimax', title: same('MiniMax'), format: 'chat', local: false, keyPage: 'https://platform.minimax.io',
    sites: [{ id: 'cn', title: CN, base: 'https://api.minimax.cn/v1' }, { id: 'intl', title: INTL, base: 'https://api.minimax.io/v1' }], prices: { cn: 'minimax-cn', intl: 'minimax' } },
  { id: 'glm', title: every('apiProviders.zhipuGlm'), format: 'chat', local: false, keyPage: 'https://open.bigmodel.cn',
    sites: [{ id: 'cn', title: CN, base: 'https://open.bigmodel.cn/api/paas/v4' }, { id: 'intl', title: every('apiProviders.internationalZAi'), base: 'https://api.z.ai/api/paas/v4' }], prices: { cn: 'zhipuai', intl: 'zai' } },
  // Its model list answers without a key, and each answer names its own cost.
  { id: 'openrouter', title: same('OpenRouter'), format: 'chat', local: false, keyPage: 'https://openrouter.ai/keys', keyCheck: '/key',
    sites: [{ id: 'main', title: INTL, base: 'https://openrouter.ai/api/v1' }],
    balance: { path: '/key', read: (j: { data?: { limit_remaining?: number | null } }) => (typeof j.data?.limit_remaining === 'number' ? [{ amount: j.data.limit_remaining, currency: 'USD' }] : []) } },
  { id: 'ollama', title: same('Ollama'), format: 'chat', local: true, keyPage: null, sites: [{ id: 'main', title: INTL, base: 'http://127.0.0.1:11434/v1' }] },
  { id: 'lmstudio', title: same('LM Studio'), format: 'chat', local: true, keyPage: null, sites: [{ id: 'main', title: INTL, base: 'http://127.0.0.1:1234/v1' }] },
];
export const providerOf = (id: string) => PROVIDERS.find((p) => p.id === id);
/** What the page gets: the entry without its functions. */
export const forPage = ({ id, title, local, keyPage, sites }: Provider): ApiProvider => ({ id, title, local, keyPage, sites });
