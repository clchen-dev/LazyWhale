import { L } from '../i18n.ts';

/** A web host that runs build or deploy jobs, told by a word in its name (`jenkins.example.com`, `deploy-api.example.com`). */
const DEPLOY = /(^|[.-])(dapp|deploy|jenkins|argocd|spinnaker|ci|cd)([.-]|$)/i;
export const isDeployHost = (host: string) => DEPLOY.test(host.replace(/:\d+$/, ''));
export const isRetry = (cmd: string) => /retry|rerun/i.test(cmd);
export const deployWords = (host: string) => L(`CI / 部署操作 ${host}`, `CI or deploy job on ${host}`);
