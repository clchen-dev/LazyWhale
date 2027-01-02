// A tool behind a link that wants a sign-in, for app/server/test/sessions/toollogin.mts: an MCP server and, at another address, the
// service that signs in (it says yes at once). `o` changes how they behave while they run.
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { fake } from './fakemcp.mjs';

const listen = (h) => new Promise((ok) => { const s = createServer(h); s.listen(0, '127.0.0.1', () => ok({ s, at: `http://127.0.0.1:${s.address().port}` })); });
export async function fakeOauth(def, calls) {
  const o = { expires: 3600, noRegister: false, none: false, deny: false, iss: null, authorize: null, slow: 0 };
  const good = new Set(), renew = new Map(), codes = new Map(), clients = new Set(), seen = { renewals: 0, registered: 0 };
  const json = (r, code, v) => r.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  const give = (client) => {
    const access = `acc-${randomUUID()}`, refresh = `ref-${randomUUID()}`;
    good.add(access); renew.set(refresh, client);
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: o.expires };
  };
  const door = await listen(async (q, r) => {
    const u = new URL(q.url, door.at);
    let body = ''; for await (const c of q) body += c;
    if (u.pathname === '/.well-known/oauth-authorization-server') return json(r, 200, { issuer: door.at, authorization_endpoint: o.authorize ?? `${door.at}/authorize`, token_endpoint: `${door.at}/token`, ...(o.noRegister ? {} : { registration_endpoint: `${door.at}/register` }), response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
    if (u.pathname === '/register') { const id = randomUUID(); clients.add(id); seen.registered++; return json(r, 201, { ...JSON.parse(body), client_id: id }); }
    if (u.pathname === '/authorize') {
      const p = u.searchParams, back = new URL(p.get('redirect_uri'));
      back.searchParams.set('state', p.get('state')); back.searchParams.set('iss', o.iss ?? door.at);
      if (o.deny) back.searchParams.set('error', 'access_denied');
      else { const code = randomUUID(); codes.set(code, { client: p.get('client_id'), challenge: p.get('code_challenge') }); back.searchParams.set('code', code); }
      return r.writeHead(302, { location: back.href }).end();
    }
    if (u.pathname === '/token') {
      const p = new URLSearchParams(body);
      if (p.get('grant_type') === 'authorization_code') {
        const c = codes.get(p.get('code')); codes.delete(p.get('code'));
        if (!c || c.client !== p.get('client_id') || createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return json(r, 400, { error: 'invalid_grant' });
        return json(r, 200, give(c.client));
      }
      const client = renew.get(p.get('refresh_token'));
      if (!client || client !== p.get('client_id')) return json(r, 400, { error: 'invalid_grant' });
      // Each refresh token works once.
      renew.delete(p.get('refresh_token')); seen.renewals++;
      if (o.slow) await new Promise((ok) => { setTimeout(ok, o.slow); });
      return json(r, 200, give(client));
    }
    r.writeHead(404).end();
  });
  const mcp = await listen(async (q, r) => {
    if (q.url.startsWith('/.well-known/oauth-protected-resource') && !o.none) return json(r, 200, { resource: `${mcp.at}/mcp`, authorization_servers: [door.at] });
    if (!q.url.startsWith('/mcp')) return r.writeHead(404).end();
    const bearer = (q.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!good.has(bearer)) return r.writeHead(401, o.none ? {} : { 'www-authenticate': `Bearer resource_metadata="${mcp.at}/.well-known/oauth-protected-resource/mcp"` }).end();
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await fake(def, calls, bearer).connect(t);
    await t.handleRequest(q, r);
  });
  return { url: `${mcp.at}/mcp`, door: door.at, o, seen, good, renew, close: () => { for (const x of [door, mcp]) { x.s.closeAllConnections(); x.s.close(); } } };
}
