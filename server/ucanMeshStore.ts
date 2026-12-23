import crypto from 'node:crypto';

export type UcanAbility =
  | 'identity/verify'
  | 'package/track'
  | 'pet/validate'
  | 'person/verify_phase2'
  | 'access/curate'
  | 'access/read'
  | 'mesh/sync'
  | '*';

export type UcanDomainKind =
  | 'identity'
  | 'package'
  | 'pet'
  | 'person'
  | 'access'
  | 'mesh';

export interface UcanCapability {
  with: string;
  can: UcanAbility;
}

export interface UcanPayload {
  v: 'ucan1';
  iss: string;
  aud: string;
  att: UcanCapability[];
  nbf: number;
  exp: number;
  nnc: string;
  fct?: Record<string, string | number | boolean>;
  prf?: string[];
}

export interface IssuedCapabilitySummary {
  nnc: string;
  iss: string;
  aud: string;
  att: UcanCapability[];
  domain_kind: UcanDomainKind;
  nbf: number;
  exp: number;
  issued_at: string;
  delegated_from_nnc: string | null;
  token_sha256: string;
  token_bytes: number;
  phase2_isolated: boolean;
  label: string;
}

export interface RevocationEntry {
  nnc: string;
  revoked_at: string;
  reason: string;
  actor_role: string;
  revoked_by_did: string;
}

export interface MeshSyncBundle {
  format: 'ayudaec-mesh-bundle/v1';
  exported_at: string;
  node_did: string;
  revocations: RevocationEntry[];
  summaries: IssuedCapabilitySummary[];
  bundle_sha256: string;
  bundle_sig: string;
}

export interface VerifyUcanResult {
  valid: boolean;
  error: string | null;
  is_revoked: boolean;
  is_expired: boolean;
  is_not_yet_valid: boolean;
  chain_depth: number;
  phase2_isolated: boolean;
  token_sha256: string;
  token_bytes: number;
  payload: UcanPayload | null;
  resolved_capabilities: UcanCapability[];
  verified_chain_dids: string[];
  expires_at_ec: string | null;
}

export const ALLOWED_ABILITIES: ReadonlySet<UcanAbility> = new Set([
  'identity/verify',
  'package/track',
  'pet/validate',
  'person/verify_phase2',
  'access/curate',
  'access/read',
  'mesh/sync',
  '*',
]);

// Base58btc alphabet (Bitcoin / IPFS multibase 'z')
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_MULTICODEC_PREFIX = Buffer.from([0xed, 0x01]);
const MAX_CHAIN_DEPTH = 6;
const MAX_TOKEN_LENGTH = 16384;
const MAX_SUMMARIES = 500;
const MAX_REVOCATIONS = 2000;
const CLOCK_SKEW_SECONDS = 60;

function base58Encode(bytes: Buffer): string {
  if (bytes.length === 0) return '';
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;

  const digits: number[] = [0];
  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j += 1) {
      const value = digits[j] * 256 + carry;
      digits[j] = value % 58;
      carry = Math.floor(value / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }

  let out = '1'.repeat(zeros);
  for (let k = digits.length - 1; k >= 0; k -= 1) {
    out += BASE58_ALPHABET[digits[k]];
  }
  return out;
}

function base58Decode(str: string): Buffer {
  if (!str) return Buffer.alloc(0);
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros += 1;

  const bytes: number[] = [0];
  for (let i = zeros; i < str.length; i += 1) {
    const val = BASE58_ALPHABET.indexOf(str[i]);
    if (val === -1) {
      throw new Error('Carácter inválido en did:key base58btc.');
    }
    let carry = val;
    for (let j = 0; j < bytes.length; j += 1) {
      const x = bytes[j] * 58 + carry;
      bytes[j] = x & 0xff;
      carry = x >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  const out = Buffer.alloc(zeros + bytes.length);
  for (let k = 0; k < bytes.length; k += 1) {
    out[zeros + k] = bytes[bytes.length - 1 - k];
  }
  return out;
}

function toBase64Url(buf: Buffer | string): string {
  const b = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf;
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function publicKeyToDidKey(pubKey: crypto.KeyObject): string {
  const spki = pubKey.export({ format: 'der', type: 'spki' });
  const rawPub = spki.subarray(spki.length - 32);
  const multicodec = Buffer.concat([ED25519_MULTICODEC_PREFIX, rawPub]);
  return `did:key:z${base58Encode(multicodec)}`;
}

function didKeyToPublicKey(did: string): crypto.KeyObject {
  if (!did.startsWith('did:key:z')) {
    throw new Error('El identificador debe usar formato did:key:z... (Ed25519).');
  }
  const decoded = base58Decode(did.slice('did:key:z'.length));
  if (decoded.length !== 34 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error('Clave did:key no soportada; se requiere Ed25519 multicodec (0xed01).');
  }
  const rawPub = decoded.subarray(2);
  const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
  return crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
}

function privateKeyFromSeed(seed32: Buffer): crypto.KeyObject {
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, seed32]);
  return crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
}

function formatEcuadorTime(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const shifted = new Date(d.getTime() - 5 * 60 * 60 * 1000);
  return `${shifted.toISOString().slice(0, 19)}-05:00`;
}

// ---------------------------------------------------------------------------
// Root node Ed25519 identity. En producción securitySecrets exige RECEIPT_SIGNING_KEY fuerte antes de arrancar;
// aquí se deriva la semilla de esa variable. En desarrollo sin variable queda una identidad efímera del proceso.
// ---------------------------------------------------------------------------
interface NodeKeypair {
  did: string;
  publicKey: crypto.KeyObject;
  privateKey: crypto.KeyObject;
  deterministic: boolean;
}

function initRootNodeKeypair(): NodeKeypair {
  const envSeed = process.env.RECEIPT_SIGNING_KEY?.trim();
  if (envSeed && envSeed.length >= 16) {
    const seed32 = crypto.createHash('sha256').update(`ayudaec:ucan:root:${envSeed}`).digest();
    const privateKey = privateKeyFromSeed(seed32);
    const publicKey = crypto.createPublicKey(privateKey);
    return { did: publicKeyToDidKey(publicKey), publicKey, privateKey, deterministic: true };
  }
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    did: publicKeyToDidKey(pair.publicKey),
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    deterministic: false,
  };
}

const rootNode = initRootNodeKeypair();
const issuedSummaries = new Map<string, IssuedCapabilitySummary>();
const revocations = new Map<string, RevocationEntry>();

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

function sanitizeResourceUri(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, '-').slice(0, 96);
  if (!cleaned) return 'ayudaec:general';
  if (cleaned.startsWith('ayudaec:')) return cleaned;
  return `ayudaec:${cleaned.replace(/[^a-zA-Z0-9:_.*-]/g, '')}`;
}

function sanitizeFacts(
  rawFacts: Record<string, unknown> | undefined
): Record<string, string | number | boolean> | undefined {
  if (!rawFacts || typeof rawFacts !== 'object') return undefined;
  const out: Record<string, string | number | boolean> = {};
  const entries = Object.entries(rawFacts).slice(0, 8);
  for (const [k, v] of entries) {
    const key = k.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 28);
    if (!key) continue;
    if (typeof v === 'boolean') {
      out[key] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[key] = v;
    } else if (typeof v === 'string') {
      const val = v.trim().slice(0, 80);
      // Block accidental raw emails or Ecuador 10-digit ID/phone numbers in portable token facts
      if (/\S+@\S+\.\S+/.test(val)) continue;
      if (/\b0[89]\d{8}\b/.test(val) || /\b\d{10,13}\b/.test(val)) continue;
      if (val) out[key] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function inferDomainKind(att: UcanCapability[]): UcanDomainKind {
  const first = att[0];
  if (!first) return 'access';
  if (first.can === 'person/verify_phase2' || first.with.startsWith('ayudaec:person:')) return 'person';
  if (first.can === 'pet/validate' || first.with.startsWith('ayudaec:pet:')) return 'pet';
  if (first.can === 'package/track' || first.with.startsWith('ayudaec:lot:')) return 'package';
  if (first.can === 'identity/verify' || first.with.startsWith('ayudaec:identity:')) return 'identity';
  if (first.can === 'mesh/sync' || first.with.startsWith('ayudaec:mesh:')) return 'mesh';
  return 'access';
}

function isPhase2Capability(att: UcanCapability[]): boolean {
  return att.some(
    (c) =>
      c.can === 'person/verify_phase2' ||
      c.can === 'pet/validate' ||
      /^ayudaec:(person|pet|reunification|fase2)/i.test(c.with)
  );
}

function capabilityMatches(child: UcanCapability, parent: UcanCapability): boolean {
  // Check ability attenuation
  const abilityOk =
    parent.can === '*' ||
    parent.can === child.can ||
    (parent.can.endsWith('/*') && child.can.startsWith(parent.can.slice(0, -1)));
  if (!abilityOk) return false;

  // Check resource attenuation
  if (parent.with === 'ayudaec:*' || parent.with === '*') return true;
  if (parent.with === child.with) return true;
  if (parent.with.endsWith(':*')) {
    const prefix = parent.with.slice(0, -1); // keep ':'
    return child.with.startsWith(prefix);
  }
  return false;
}

function signUcanPayload(payload: UcanPayload, privateKey: crypto.KeyObject): string {
  const payloadJson = canonicalStringify(payload);
  const payloadB64 = toBase64Url(payloadJson);
  const signingInput = Buffer.from(`ucan1.${payloadB64}`, 'utf8');
  const signature = crypto.sign(null, signingInput, privateKey);
  return `ucan1.${payloadB64}.${toBase64Url(signature)}`;
}

function trimMapsIfNeeded(): void {
  if (issuedSummaries.size > MAX_SUMMARIES) {
    const keys = Array.from(issuedSummaries.keys());
    for (let i = 0; i < keys.length - MAX_SUMMARIES; i += 1) {
      issuedSummaries.delete(keys[i]);
    }
  }
  if (revocations.size > MAX_REVOCATIONS) {
    const keys = Array.from(revocations.keys());
    for (let i = 0; i < keys.length - MAX_REVOCATIONS; i += 1) {
      revocations.delete(keys[i]);
    }
  }
}

export function getNodeIdentity(): {
  did: string;
  algorithm: 'Ed25519';
  format: 'ucan1 (storacha/ucanto-compatible model)';
  key_persistence: 'env_derived' | 'ephemeral_memory';
  active_revocations: number;
  issued_count: number;
  offline_ready: true;
  phase2_external_links_blocked: true;
} {
  return {
    did: rootNode.did,
    algorithm: 'Ed25519',
    format: 'ucan1 (storacha/ucanto-compatible model)',
    key_persistence: rootNode.deterministic ? 'env_derived' : 'ephemeral_memory',
    active_revocations: revocations.size,
    issued_count: issuedSummaries.size,
    offline_ready: true,
    phase2_external_links_blocked: true,
  };
}

/**
 * Generates a fresh Ed25519 principal keypair for a field device, volunteer, or partner app.
 * The private seed is returned ONCE and never stored on the server.
 */
export function createMeshPrincipal(label: string): {
  did: string;
  label: string;
  algorithm: 'Ed25519';
  private_seed_b64url_once: string;
  created_at: string;
  warning: string;
} {
  const seed = crypto.randomBytes(32);
  const privateKey = privateKeyFromSeed(seed);
  const publicKey = crypto.createPublicKey(privateKey);
  return {
    did: publicKeyToDidKey(publicKey),
    label: label.trim().slice(0, 64) || 'Nodo de campo',
    algorithm: 'Ed25519',
    private_seed_b64url_once: toBase64Url(seed),
    created_at: new Date().toISOString(),
    warning: 'Guarda esta semilla solo en tu dispositivo offline. El servidor no conserva claves privadas externas.',
  };
}

export function issueCapabilityToken(input: {
  audience_did?: string;
  resource_with: string;
  ability_can: UcanAbility;
  ttl_hours?: number;
  label?: string;
  facts?: Record<string, unknown>;
  parent_token?: string;
  issuer_private_seed_b64url?: string;
}): {
  token: string;
  summary: IssuedCapabilitySummary;
  verification: VerifyUcanResult;
} {
  if (!ALLOWED_ABILITIES.has(input.ability_can)) {
    throw new Error(`Capacidad no permitida: ${input.ability_can}`);
  }

  let issuerPrivate = rootNode.privateKey;
  let issuerDid = rootNode.did;

  if (input.issuer_private_seed_b64url && input.issuer_private_seed_b64url.trim()) {
    const seed = fromBase64Url(input.issuer_private_seed_b64url.trim());
    if (seed.length !== 32) {
      throw new Error('La semilla privada Ed25519 debe tener exactamente 32 bytes (base64url).');
    }
    issuerPrivate = privateKeyFromSeed(seed);
    issuerDid = publicKeyToDidKey(crypto.createPublicKey(issuerPrivate));
  }

  const audienceDid = input.audience_did?.trim() || rootNode.did;
  // Validate audience DID syntax strictly
  didKeyToPublicKey(audienceDid);

  const nowSec = Math.floor(Date.now() / 1000);
  const ttlHours = Math.min(Math.max(Number(input.ttl_hours) || 24, 0.25), 24 * 90);
  let expSec = Math.floor(nowSec + ttlHours * 3600);
  let delegatedFromNnc: string | null = null;
  let prf: string[] | undefined;

  const att: UcanCapability[] = [
    {
      with: sanitizeResourceUri(input.resource_with),
      can: input.ability_can,
    },
  ];

  // If delegating from a parent token, enforce attenuation & issuer === parent.aud
  if (input.parent_token && input.parent_token.trim()) {
    const parentResult = verifyCapabilityToken(input.parent_token.trim());
    if (!parentResult.valid || !parentResult.payload) {
      throw new Error(`Token padre inválido para delegación: ${parentResult.error || 'verificación fallida'}`);
    }
    const parent = parentResult.payload;

    // If caller didn't supply a custom issuer seed and rootNode is the parent's audience, rootNode delegates.
    if (issuerDid !== parent.aud) {
      throw new Error(
        `Delegación rechazada: el emisor (${issuerDid.slice(0, 18)}…) debe coincidir con la audiencia del token padre (${parent.aud.slice(0, 18)}…).`
      );
    }

    const covered = att.every((childCap) =>
      parent.att.some((parentCap) => capabilityMatches(childCap, parentCap))
    );
    if (!covered) {
      throw new Error(
        'Escalamiento bloqueado: el permiso solicitado excede el alcance (can/with) del token padre.'
      );
    }

    if (expSec > parent.exp) {
      expSec = parent.exp;
    }
    delegatedFromNnc = parent.nnc;
    prf = [input.parent_token.trim()];
  }

  const nonce = `n${crypto.randomBytes(6).toString('hex')}`;
  const cleanFacts = sanitizeFacts(input.facts);
  const payload: UcanPayload = {
    v: 'ucan1',
    iss: issuerDid,
    aud: audienceDid,
    att,
    nbf: nowSec,
    exp: expSec,
    nnc: nonce,
    ...(cleanFacts ? { fct: cleanFacts } : {}),
    ...(prf ? { prf } : {}),
  };

  const token = signUcanPayload(payload, issuerPrivate);
  const phase2Isolated = isPhase2Capability(att);
  const summary: IssuedCapabilitySummary = {
    nnc: nonce,
    iss: issuerDid,
    aud: audienceDid,
    att,
    domain_kind: inferDomainKind(att),
    nbf: nowSec,
    exp: expSec,
    issued_at: new Date(nowSec * 1000).toISOString(),
    delegated_from_nnc: delegatedFromNnc,
    token_sha256: sha256Hex(token),
    token_bytes: Buffer.byteLength(token, 'utf8'),
    phase2_isolated: phase2Isolated,
    label: (input.label?.trim() || `${att[0].can} -> ${att[0].with}`).slice(0, 100),
  };

  issuedSummaries.set(nonce, summary);
  trimMapsIfNeeded();

  return {
    token,
    summary,
    verification: verifyCapabilityToken(token),
  };
}

function verifyInternal(
  token: string,
  depth: number,
  nowSec: number
): VerifyUcanResult {
  const trimmed = token.trim();
  const baseHash = sha256Hex(trimmed);
  const baseBytes = Buffer.byteLength(trimmed, 'utf8');

  const fail = (
    error: string,
    extra?: Partial<VerifyUcanResult>
  ): VerifyUcanResult => ({
    valid: false,
    error,
    is_revoked: false,
    is_expired: false,
    is_not_yet_valid: false,
    chain_depth: depth,
    phase2_isolated: false,
    token_sha256: baseHash,
    token_bytes: baseBytes,
    payload: null,
    resolved_capabilities: [],
    verified_chain_dids: [],
    expires_at_ec: null,
    ...extra,
  });

  if (!trimmed || trimmed.length > MAX_TOKEN_LENGTH) {
    return fail('Token vacío o supera el tamaño máximo seguro (16 KB).');
  }
  if (depth > MAX_CHAIN_DEPTH) {
    return fail(`Profundidad de delegación excede el máximo (${MAX_CHAIN_DEPTH}).`);
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'ucan1') {
    return fail('Formato inválido: el token debe iniciar con ucan1.<payload>.<firma>.');
  }

  let payload: UcanPayload;
  let signature: Buffer;
  try {
    const rawJson = fromBase64Url(parts[1]).toString('utf8');
    payload = JSON.parse(rawJson) as UcanPayload;
    signature = fromBase64Url(parts[2]);
  } catch {
    return fail('No se pudo decodificar el payload o la firma base64url.');
  }

  if (
    !payload ||
    payload.v !== 'ucan1' ||
    typeof payload.iss !== 'string' ||
    typeof payload.aud !== 'string' ||
    !Array.isArray(payload.att) ||
    payload.att.length === 0 ||
    typeof payload.nbf !== 'number' ||
    typeof payload.exp !== 'number' ||
    typeof payload.nnc !== 'string'
  ) {
    return fail('Estructura de claims UCAN incompleta o alterada.');
  }

  const phase2Isolated = isPhase2Capability(payload.att);
  const expiresAtEc = formatEcuadorTime(payload.exp);

  // 1. Verify Ed25519 signature against iss did:key
  let pubKey: crypto.KeyObject;
  try {
    pubKey = didKeyToPublicKey(payload.iss);
    didKeyToPublicKey(payload.aud);
  } catch (err) {
    return fail((err as Error).message, { payload, phase2_isolated: phase2Isolated, expires_at_ec: expiresAtEc });
  }

  const signingInput = Buffer.from(`ucan1.${parts[1]}`, 'utf8');
  let sigOk = false;
  try {
    sigOk = crypto.verify(null, signingInput, pubKey, signature);
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    return fail('Firma criptográfica Ed25519 inválida (token modificado o falsificado).', {
      payload,
      phase2_isolated: phase2Isolated,
      expires_at_ec: expiresAtEc,
    });
  }

  // 2. Check revocation list (offline CRL)
  const rev = revocations.get(payload.nnc);
  if (rev) {
    return fail(`Token revocado (${rev.reason}).`, {
      is_revoked: true,
      payload,
      phase2_isolated: phase2Isolated,
      expires_at_ec: expiresAtEc,
    });
  }

  // 3. Check time bounds
  if (nowSec + CLOCK_SKEW_SECONDS < payload.nbf) {
    return fail('Token aún no vigente (nbf en el futuro).', {
      is_not_yet_valid: true,
      payload,
      phase2_isolated: phase2Isolated,
      expires_at_ec: expiresAtEc,
    });
  }
  if (nowSec - CLOCK_SKEW_SECONDS > payload.exp) {
    return fail(`Token expirado el ${expiresAtEc}.`, {
      is_expired: true,
      payload,
      phase2_isolated: phase2Isolated,
      expires_at_ec: expiresAtEc,
    });
  }

  // 4. Verify delegation chain (prf) & strict attenuation if present
  const chainDids = [payload.iss];
  let maxDepth = depth;
  if (Array.isArray(payload.prf) && payload.prf.length > 0) {
    const validParents: VerifyUcanResult[] = [];
    for (const parentToken of payload.prf.slice(0, 4)) {
      if (typeof parentToken !== 'string') continue;
      const res = verifyInternal(parentToken, depth + 1, nowSec);
      if (!res.valid || !res.payload) {
        return fail(`Cadena delegada rota: ${res.error || 'prueba padre inválida'}`, {
          is_revoked: res.is_revoked,
          is_expired: res.is_expired,
          chain_depth: res.chain_depth,
          payload,
          phase2_isolated: phase2Isolated || res.phase2_isolated,
          expires_at_ec: expiresAtEc,
        });
      }
      if (res.payload.aud !== payload.iss) {
        return fail('Cadena delegada inválida: el emisor hijo no coincide con la audiencia del padre.', {
          chain_depth: res.chain_depth,
          payload,
          phase2_isolated: phase2Isolated,
          expires_at_ec: expiresAtEc,
        });
      }
      if (payload.exp > res.payload.exp + CLOCK_SKEW_SECONDS) {
        return fail('Escalamiento temporal bloqueado: el token hijo vence después que su padre.', {
          chain_depth: res.chain_depth,
          payload,
          phase2_isolated: phase2Isolated,
          expires_at_ec: expiresAtEc,
        });
      }
      validParents.push(res);
      maxDepth = Math.max(maxDepth, res.chain_depth);
      chainDids.push(...res.verified_chain_dids);
    }

    const allAttCovered = payload.att.every((childCap) =>
      validParents.some((p) =>
        (p.payload?.att || []).some((parentCap) => capabilityMatches(childCap, parentCap))
      )
    );
    if (!allAttCovered) {
      return fail('Escalamiento de alcance bloqueado: el token delegado excede los permisos del padre.', {
        chain_depth: maxDepth,
        payload,
        phase2_isolated: phase2Isolated,
        expires_at_ec: expiresAtEc,
      });
    }
  }

  return {
    valid: true,
    error: null,
    is_revoked: false,
    is_expired: false,
    is_not_yet_valid: false,
    chain_depth: maxDepth,
    phase2_isolated: phase2Isolated,
    token_sha256: baseHash,
    token_bytes: baseBytes,
    payload,
    resolved_capabilities: payload.att,
    verified_chain_dids: Array.from(new Set(chainDids)),
    expires_at_ec: expiresAtEc,
  };
}

export function verifyCapabilityToken(
  token: string,
  requiredCan?: UcanAbility,
  requiredWith?: string
): VerifyUcanResult {
  const result = verifyInternal(token, 0, Math.floor(Date.now() / 1000));
  if (!result.valid) return result;

  if (requiredCan || requiredWith) {
    const req: UcanCapability = {
      can: requiredCan || '*',
      with: requiredWith ? sanitizeResourceUri(requiredWith) : 'ayudaec:*',
    };
    const matched = result.resolved_capabilities.some((held) => {
      if (requiredCan && requiredWith) return capabilityMatches(req, held);
      if (requiredCan) return held.can === '*' || held.can === requiredCan;
      return held.with === 'ayudaec:*' || held.with === req.with || (held.with.endsWith(':*') && req.with.startsWith(held.with.slice(0, -1)));
    });
    if (!matched) {
      return {
        ...result,
        valid: false,
        error: `Capacidad insuficiente: se requiere ${requiredCan || '*'} sobre ${requiredWith || 'ayudaec:*'}.`,
      };
    }
  }
  return result;
}

export function revokeCapability(
  nncOrToken: string,
  reason: string,
  actorRole: string
): RevocationEntry {
  const raw = nncOrToken.trim();
  let targetNnc = raw;
  if (raw.startsWith('ucan1.')) {
    const parts = raw.split('.');
    if (parts.length !== 3) {
      throw new Error('Token inválido para revocar.');
    }
    const decoded = JSON.parse(fromBase64Url(parts[1]).toString('utf8')) as Partial<UcanPayload>;
    if (!decoded.nnc || typeof decoded.nnc !== 'string') {
      throw new Error('No se encontró nonce (nnc) en el token.');
    }
    targetNnc = decoded.nnc;
  }
  if (!/^[a-zA-Z0-9_-]{4,48}$/.test(targetNnc)) {
    throw new Error('Identificador/nonce de token inválido.');
  }

  const entry: RevocationEntry = {
    nnc: targetNnc,
    revoked_at: new Date().toISOString(),
    reason: reason.trim().slice(0, 140) || 'Revocado por coordinación',
    actor_role: actorRole.slice(0, 32),
    revoked_by_did: rootNode.did,
  };
  revocations.set(targetNnc, entry);
  trimMapsIfNeeded();
  return entry;
}

export function listIssuedSummaries(): IssuedCapabilitySummary[] {
  return Array.from(issuedSummaries.values()).sort((a, b) =>
    b.issued_at.localeCompare(a.issued_at)
  );
}

export function listRevocations(): RevocationEntry[] {
  return Array.from(revocations.values()).sort((a, b) =>
    b.revoked_at.localeCompare(a.revoked_at)
  );
}

export function exportMeshBundle(): MeshSyncBundle {
  const unsigned = {
    format: 'ayudaec-mesh-bundle/v1' as const,
    exported_at: new Date().toISOString(),
    node_did: rootNode.did,
    revocations: listRevocations(),
    // Never leak Phase 2 summary labels in shared public mesh bundles if needed — keep compact opaque records
    summaries: listIssuedSummaries().map((s) =>
      s.phase2_isolated ? { ...s, label: 'Registro protegido Fase 2 (sin datos personales)' } : s
    ),
  };
  const digest = sha256Hex(canonicalStringify(unsigned));
  const sig = crypto.sign(null, Buffer.from(digest, 'utf8'), rootNode.privateKey);
  return {
    ...unsigned,
    bundle_sha256: digest,
    bundle_sig: toBase64Url(sig),
  };
}

export function importMeshBundle(raw: unknown): {
  accepted: boolean;
  verified_from_did: string;
  added_revocations: number;
  added_summaries: number;
  already_known: number;
} {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Paquete mesh inválido.');
  }
  const bundle = raw as Partial<MeshSyncBundle>;
  if (
    bundle.format !== 'ayudaec-mesh-bundle/v1' ||
    typeof bundle.node_did !== 'string' ||
    typeof bundle.bundle_sha256 !== 'string' ||
    typeof bundle.bundle_sig !== 'string' ||
    !Array.isArray(bundle.revocations) ||
    !Array.isArray(bundle.summaries)
  ) {
    throw new Error('Estructura de paquete mesh incompatible (esperado ayudaec-mesh-bundle/v1).');
  }

  const unsigned = {
    format: bundle.format,
    exported_at: bundle.exported_at,
    node_did: bundle.node_did,
    revocations: bundle.revocations,
    summaries: bundle.summaries,
  };
  const recomputed = sha256Hex(canonicalStringify(unsigned));
  if (recomputed !== bundle.bundle_sha256) {
    throw new Error('Integridad comprometida: bundle_sha256 no coincide.');
  }

  const senderPubKey = didKeyToPublicKey(bundle.node_did);
  const sigValid = crypto.verify(
    null,
    Buffer.from(recomputed, 'utf8'),
    senderPubKey,
    fromBase64Url(bundle.bundle_sig)
  );
  if (!sigValid) {
    throw new Error('Firma Ed25519 del paquete mesh inválida.');
  }

  let addedRevocations = 0;
  let addedSummaries = 0;
  let alreadyKnown = 0;

  for (const rev of bundle.revocations.slice(0, MAX_REVOCATIONS)) {
    if (!rev || typeof rev.nnc !== 'string' || !/^[a-zA-Z0-9_-]{4,48}$/.test(rev.nnc)) continue;
    if (revocations.has(rev.nnc)) {
      alreadyKnown += 1;
      continue;
    }
    revocations.set(rev.nnc, {
      nnc: rev.nnc,
      revoked_at: typeof rev.revoked_at === 'string' ? rev.revoked_at : new Date().toISOString(),
      reason: typeof rev.reason === 'string' ? rev.reason.slice(0, 140) : 'Sincronizado vía mesh',
      actor_role: typeof rev.actor_role === 'string' ? rev.actor_role.slice(0, 32) : 'mesh_peer',
      revoked_by_did: typeof rev.revoked_by_did === 'string' ? rev.revoked_by_did : bundle.node_did,
    });
    addedRevocations += 1;
  }

  for (const sum of bundle.summaries.slice(0, MAX_SUMMARIES)) {
    if (!sum || typeof sum.nnc !== 'string' || !/^[a-zA-Z0-9_-]{4,48}$/.test(sum.nnc)) continue;
    if (issuedSummaries.has(sum.nnc)) {
      alreadyKnown += 1;
      continue;
    }
    if (!Array.isArray(sum.att) || typeof sum.iss !== 'string' || typeof sum.aud !== 'string') continue;
    issuedSummaries.set(sum.nnc, {
      ...sum,
      label: sum.phase2_isolated
        ? 'Registro protegido Fase 2 (sin datos personales)'
        : String(sum.label || '').slice(0, 100),
    });
    addedSummaries += 1;
  }

  trimMapsIfNeeded();

  return {
    accepted: true,
    verified_from_did: bundle.node_did,
    added_revocations: addedRevocations,
    added_summaries: addedSummaries,
    already_known: alreadyKnown,
  };
}
