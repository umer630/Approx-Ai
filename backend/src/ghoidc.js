// Verifies GitHub Actions OIDC identity tokens (RS256 JWTs signed by GitHub). Used to authenticate the scheduled
// maintenance-mail pump workflow without any shared secret: the token proves "this request comes from workflow X in
// repository Y", it lives a few minutes, and it is minted per run by GitHub. Nothing secret is stored on the server.
import crypto from 'node:crypto';

export const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${GITHUB_ISSUER}/.well-known/jwks`;
let jwksCache = { at: 0, keys: [] };
let jwksFetcher = async () => {
  const r = await fetch(JWKS_URL, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`jwks_http_${r.status}`);
  return (await r.json()).keys || [];
};
/** Tests only: replace where signing keys come from. */
export const setJwksFetcher = (fn) => { jwksFetcher = fn; jwksCache = { at: 0, keys: [] }; };

async function keyFor(kid) {
  const fresh = Date.now() - jwksCache.at < 3600_000;
  let k = fresh && jwksCache.keys.find((x) => x.kid === kid);
  if (!k) { jwksCache = { at: Date.now(), keys: await jwksFetcher() }; k = jwksCache.keys.find((x) => x.kid === kid); }
  return k || null;
}
const part = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

/**
 * Returns the token's claims when it is a valid GitHub Actions token for `repository` with audience `audience`, issued
 * by `workflowPath` (".github/workflows/x.yml") on `ref` (optional); otherwise throws Error(reason).
 */
export async function verifyGithubOidc(token, { audience, repository, workflowPath, ref = null, now = Date.now() }) {
  const bits = String(token || '').split('.');
  if (bits.length !== 3) throw new Error('malformed_token');
  let head; let claims;
  try { head = part(bits[0]); claims = part(bits[1]); } catch { throw new Error('malformed_token'); }
  if (head.alg !== 'RS256' || !head.kid) throw new Error('unsupported_alg');
  const jwk = await keyFor(head.kid);
  if (!jwk) throw new Error('unknown_key');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${bits[0]}.${bits[1]}`), crypto.createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(bits[2], 'base64url'));
  if (!ok) throw new Error('bad_signature');
  const t = Math.floor(now / 1000);
  if (claims.iss !== GITHUB_ISSUER) throw new Error('wrong_issuer');
  if ([].concat(claims.aud).every((a) => a !== audience)) throw new Error('wrong_audience');
  if (!(claims.exp > t - 30) || (claims.nbf && claims.nbf > t + 30)) throw new Error('expired');
  if (String(claims.repository || '').toLowerCase() !== repository.toLowerCase()) throw new Error('wrong_repository');
  const wf = String(claims.workflow_ref || '');
  if (!wf.toLowerCase().startsWith(`${repository}/${workflowPath}@`.toLowerCase())) throw new Error('wrong_workflow');
  if (ref && claims.ref !== ref) throw new Error('wrong_ref');
  return claims;
}
