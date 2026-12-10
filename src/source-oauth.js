import { randomUUID } from 'node:crypto';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const attemptLifetime = 10 * 60 * 1000;
const startFailed = '无法开始 OAuth 授权。请检查 MCP 地址及服务方是否支持浏览器授权，再试一次。';

function canUseOAuthUrl(url) {
  return !url.username && !url.password && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
}

function oauthFetch(url, init) {
  if (!canUseOAuthUrl(new URL(url))) throw new Error('OAuth requires HTTPS or a loopback URL.');
  return fetch(url, { ...init, redirect: 'error' });
}

function oauthOptions(credential, { attempt, saveTokens, refresh = true } = {}) {
  let tokens = credential.tokens;
  const { redirectUrl } = credential;
  const authProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: 'MCP2bench',
      redirect_uris: [redirectUrl],
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_method: 'none',
    },
    clientInformation: () => credential.client,
    discoveryState: () => credential.discovery,
    saveDiscoveryState: discovery => { credential.discovery = discovery; },
    tokens: () => !tokens || refresh ? tokens : { ...tokens, refresh_token: undefined },
    saveTokens: async next => {
      tokens = credential.tokens = next;
      await saveTokens?.();
    },
    invalidateCredentials: scope => {
      if (scope === 'tokens') tokens = undefined;
    },
    codeVerifier: () => attempt?.verifier,
    saveCodeVerifier: verifier => { if (attempt) attempt.verifier = verifier; },
    redirectToAuthorization: url => {
      if (!attempt || !canUseOAuthUrl(url)) throw new UnauthorizedError('OAuth consent required.');
      attempt.authorizationUrl = url.href;
    },
  };
  if (attempt) {
    authProvider.state = () => attempt.state;
    authProvider.saveClientInformation = client => { credential.client = client; };
  }
  return { authProvider, fetch: oauthFetch };
}

export function createSourceOAuth(connections, connectionUrl, discover) {
  const pending = new Map();

  function getAttempt(source) {
    const attempt = pending.get(source);
    if (attempt?.expires > Date.now()) return attempt;
    pending.delete(source);
  }

  return {
    authorizationUrl: source => getAttempt(source)?.authorizationUrl,
    cancel: source => pending.delete(source),
    async start(source) {
      return connections.withConnection(source, async record => {
        if (!record?.url) throw new Error(startFailed);
        const redirectUrl = connectionUrl(source).replace(/\/connect$/, '/oauth/callback');
        const credential = { type: 'oauth', redirectUrl };
        if (record.credential?.type === 'oauth' && record.credential.redirectUrl === redirectUrl) {
          credential.client = record.credential.client;
        }
        const attempt = { url: record.url, credential, state: randomUUID() };
        try {
          await discover(record, oauthOptions(credential, { attempt }));
        } catch {
          // The SDK interrupts discovery while the browser completes consent.
        }
        if (!attempt.authorizationUrl) throw new Error(startFailed);
        for (const source of pending.keys()) getAttempt(source);
        attempt.expires = Date.now() + attemptLifetime;
        pending.set(source, attempt);
        return attempt.authorizationUrl;
      });
    },
    async finish(source, params) {
      const attempt = getAttempt(source);
      if (!attempt || params.get('state') !== attempt.state) return 'invalid';
      const { credential } = attempt;
      const issuer = credential.discovery?.authorizationServerMetadata?.issuer ??
        credential.discovery?.authorizationServerUrl;
      const responseIssuer = params.get('iss');
      const requiresIssuer = credential.discovery?.authorizationServerMetadata?.authorization_response_iss_parameter_supported;
      if ((responseIssuer !== null || requiresIssuer) && responseIssuer !== issuer) return 'invalid';
      const code = params.get('code');
      const error = params.get('error');
      if (Boolean(code) === Boolean(error)) return 'invalid';
      pending.delete(source);
      if (error) return error === 'access_denied' ? 'cancelled' : 'failed';

      return connections.withConnection(source, async record => {
        if (record?.url !== attempt.url) return 'invalid';
        try {
          const transport = new StreamableHTTPClientTransport(new URL(record.url), oauthOptions(credential, { attempt }));
          await transport.finishAuth(code);
          const connected = { ...record, credential, read: [], write: [] };
          await discover(connected, oauthOptions(credential, { refresh: false }));
          await connections.save(connected);
          return 'connected';
        } catch {
          return 'failed';
        }
      });
    },
    options(record) {
      return oauthOptions(record.credential, { saveTokens: () => connections.save(record) });
    },
  };
}
