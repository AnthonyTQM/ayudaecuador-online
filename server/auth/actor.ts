import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { getSessionSecret } from '../securitySecrets.ts';

export type ActorRole =
  | 'public'
  | 'field_reporter'
  | 'official_media'
  | 'center_admin'
  | 'coordinator'
  | 'super_admin';

export const CURATOR_ROLES: ReadonlySet<ActorRole> = new Set([
  'super_admin',
  'coordinator',
  'official_media',
  'field_reporter',
]);

/** Roles that may hold a credential. center_admin has one but cannot curate reports. */
const CREDENTIAL_ROLES: ReadonlySet<ActorRole> = new Set([...CURATOR_ROLES, 'center_admin']);

export const ONTOLOGY_ADMIN_ROLES: ReadonlySet<ActorRole> = new Set([
  'super_admin',
  'coordinator',
]);

/** Roles that move or receive donation lots. official_media publishes but does not operate deliveries. */
export const DELIVERY_ROLES: ReadonlySet<ActorRole> = new Set([
  'super_admin',
  'coordinator',
  'center_admin',
  'field_reporter',
]);

const COOKIE_NAME = 'ayudaec_curator';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface TokenBinding {
  role: ActorRole;
  hash: string;
}

interface SessionPayload {
  role: ActorRole;
  exp: number;
  token_hash: string;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  try {
    const left = Buffer.from(a, 'hex');
    const right = Buffer.from(b, 'hex');
    if (left.length === 0 || left.length !== right.length) return false;
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

function parseRole(raw: string): ActorRole | null {
  const role = raw.trim() as ActorRole;
  if (CREDENTIAL_ROLES.has(role)) return role;
  return null;
}

/**
 * CURATOR_TOKENS format (hashes only, never raw tokens in the repo):
 *   coordinator:<sha256hex>,super_admin:<sha256hex>
 * Optional Authentik later can replace this resolver without changing route guards.
 */
export function parseCuratorTokenBindings(raw = process.env.CURATOR_TOKENS || ''): TokenBinding[] {
  const out: TokenBinding[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) continue;
    const role = parseRole(trimmed.slice(0, sep));
    const hash = trimmed.slice(sep + 1).trim().toLowerCase();
    if (!role || !/^[a-f0-9]{64}$/.test(hash)) continue;
    out.push({ role, hash });
  }
  return out;
}

function sessionSecret(): string {
  return getSessionSecret();
}

function signSession(payload: SessionPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function readSession(token: string, secret: string): SessionPayload | null {
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed?.role || !CREDENTIAL_ROLES.has(parsed.role)) return null;
    if (!parsed.token_hash || !/^[a-f0-9]{64}$/.test(parsed.token_hash)) return null;
    if (!Number.isFinite(parsed.exp) || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(rest.join('='));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Both headers count: internal messaging uses Authorization for the sender's identity session. */
function presentedTokens(req: Request): string[] {
  const header = req.headers.authorization;
  const bearer = typeof header === 'string' && header.toLowerCase().startsWith('bearer ') ? header.slice(7) : '';
  const alt = req.headers['x-curator-token'];
  return [bearer, typeof alt === 'string' ? alt : ''].map((token) => token.trim()).filter(Boolean);
}

export function resolveRoleFromToken(rawToken: string): ActorRole | null {
  const token = rawToken.trim();
  if (!token) return null;
  const hash = sha256Hex(token);
  for (const binding of parseCuratorTokenBindings()) {
    if (timingSafeEqualHex(hash, binding.hash)) return binding.role;
  }
  return null;
}

export interface ResolvedActor {
  role: ActorRole;
  authenticated: boolean;
  source: 'bearer' | 'cookie' | 'public';
}

/**
 * Resolves the actor exclusively on the server.
 * Client-supplied actor_role in body or query is ignored.
 */
export function resolveActor(req: Request): ResolvedActor {
  for (const token of presentedTokens(req)) {
    const role = resolveRoleFromToken(token);
    if (role) return { role, authenticated: true, source: 'bearer' };
  }

  const secret = sessionSecret();
  const cookie = readCookie(req, COOKIE_NAME);
  if (secret && cookie) {
    const session = readSession(cookie, secret);
    if (session && sessionStillBound(session)) {
      return { role: session.role, authenticated: true, source: 'cookie' };
    }
  }

  return { role: 'public', authenticated: false, source: 'public' };
}

export function isCuratorRole(role: string): boolean {
  return CURATOR_ROLES.has(role as ActorRole);
}

export function isOntologyAdminRole(role: string): boolean {
  return ONTOLOGY_ADMIN_ROLES.has(role as ActorRole);
}

/** Answers 401 without a credential, 403 when its role is not allowed. */
export function requireRole(
  req: Request,
  res: Response,
  allowed: ReadonlySet<string>,
  forbiddenMessage: string
): ResolvedActor | null {
  const actor = resolveActor(req);
  if (actor.authenticated && allowed.has(actor.role)) return actor;
  res.status(actor.authenticated ? 403 : 401).json({
    error: actor.authenticated
      ? forbiddenMessage
      : 'Se requiere una credencial válida. Elegir un rol en pantalla no autoriza esta acción.',
  });
  return null;
}

export function requireCurator(req: Request, res: Response): ResolvedActor | null {
  const actor = resolveActor(req);
  if (!actor.authenticated || !isCuratorRole(actor.role)) {
    res.status(actor.authenticated ? 403 : 401).json({
      error: 'Se requiere credencial de curación válida. El rol declarado por el cliente no autoriza esta acción.',
    });
    return null;
  }
  return actor;
}

export function requireOntologyAdmin(req: Request, res: Response): ResolvedActor | null {
  const actor = resolveActor(req);
  if (!actor.authenticated || !isOntologyAdminRole(actor.role)) {
    res.status(actor.authenticated ? 403 : 401).json({
      error: 'Se requiere credencial de Coordinador o Super Admin. El rol declarado por el cliente no autoriza esta acción.',
    });
    return null;
  }
  return actor;
}

export function isDeliveryTeam(actor: ResolvedActor): boolean {
  return actor.authenticated && DELIVERY_ROLES.has(actor.role);
}

export function requireDeliveryTeam(req: Request, res: Response): ResolvedActor | null {
  return requireRole(
    req,
    res,
    DELIVERY_ROLES,
    'El rol de tu credencial no puede operar entregas de donaciones.'
  );
}

function sessionStillBound(session: SessionPayload): boolean {
  return parseCuratorTokenBindings().some(
    (binding) => binding.role === session.role && timingSafeEqualHex(binding.hash, session.token_hash)
  );
}

export function issueCuratorSessionCookie(res: Response, role: ActorRole, rawToken: string): boolean {
  const secret = sessionSecret();
  if (!secret) return false;
  const tokenHash = sha256Hex(rawToken.trim());
  if (!sessionStillBound({ role, exp: Date.now() + SESSION_TTL_MS, token_hash: tokenHash })) return false;
  const token = signSession({ role, exp: Date.now() + SESSION_TTL_MS, token_hash: tokenHash }, secret);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`
  );
  return true;
}

export function clearCuratorSessionCookie(res: Response): void {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
}

export function hashCuratorToken(rawToken: string): string {
  return sha256Hex(rawToken);
}
