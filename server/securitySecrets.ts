import crypto from 'node:crypto';

/**
 * Política central de secretos del servidor.
 *
 * Producción falla cerrada: LOPDP_HMAC_KEY, RECEIPT_SIGNING_KEY, PHASE2_CONTACT_KEY y
 * SESSION_SECRET deben existir, tener longitud suficiente y no ser valores de ejemplo.
 * Desarrollo y pruebas pueden usar valores efímeros (o estables solo para datos locales
 * persistidos) con una advertencia única. Ningún mensaje imprime el valor de un secreto.
 */

export const MIN_SECRET_LENGTH = 32;

const REQUIRED_PRODUCTION_SECRETS = [
  { name: 'LOPDP_HMAC_KEY', purpose: 'HMAC LOPDP y cifrado de contactos de donantes, entidades y voluntarios' },
  { name: 'RECEIPT_SIGNING_KEY', purpose: 'firma de recibos, custodia federada y semilla UCAN' },
  { name: 'PHASE2_CONTACT_KEY', purpose: 'cifrado de contactos y pruebas privadas de Fase 2' },
  { name: 'SESSION_SECRET', purpose: 'firma de la cookie de sesión del equipo' },
] as const;

const PLACEHOLDER_VALUE = /^(?:MY_[A-Z0-9_]+|changeme|change-me|replace-me|your[-_]?(?:secret|key)|example|sample|secret|development|test)$/i;

function isProduction(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV?.trim().toLowerCase() === 'production';
}

/** Devuelve el problema de un secreto sin incluir jamás su valor en el texto. */
export function secretPolicyProblem(name: string, rawValue: string | undefined): string | null {
  const value = rawValue?.trim() || '';
  if (!value) return `Falta ${name}.`;
  if (value.length < MIN_SECRET_LENGTH) {
    return `${name} es demasiado corta: usa al menos ${MIN_SECRET_LENGTH} caracteres aleatorios.`;
  }
  if (PLACEHOLDER_VALUE.test(value) || /^(.)\1+$/.test(value)) {
    return `${name} parece un valor de ejemplo o repetitivo; genera uno aleatorio real.`;
  }
  return null;
}

/** Valida el conjunto completo. Es una función pura para poder probarla con entornos sintéticos. */
export function assertProductionSecrets(env: NodeJS.ProcessEnv = process.env): void {
  if (!isProduction(env)) return;
  const problems: string[] = [];
  for (const secret of REQUIRED_PRODUCTION_SECRETS) {
    const problem = secretPolicyProblem(secret.name, env[secret.name]);
    if (problem) problems.push(`${problem} (${secret.purpose})`);
  }
  if (problems.length > 0) {
    throw new Error(
      `[seguridad] No se inicia en producción con secretos ausentes o débiles:\n` +
        problems.map((problem) => `- ${problem}`).join('\n') +
        '\nGenera cada valor con: openssl rand -hex 32'
    );
  }
}

const warned = new Set<string>();
const cache = new Map<string, string>();

/**
 * En desarrollo con persistencia local activa se usa un valor estable solo-dev para que
 * los datos cifrados sobrevivan al reinicio. En pruebas sin persistencia, o en desarrollo
 * sin disco, se usa entropía nueva por proceso. Nunca se usa fuera de producción real.
 */
function devFallback(envName: string, purpose: string): string {
  const nodeEnv = process.env.NODE_ENV?.trim().toLowerCase();
  const persistenceActive =
    process.env.PERSISTENCE_DISABLED !== '1' &&
    (nodeEnv !== 'test' || Boolean(process.env.PERSISTENCE_DIR?.trim()));
  const value = persistenceActive
    ? `dev-only-${envName.toLowerCase()}-${purpose}-ayudaecuador`
    : crypto.randomBytes(32).toString('hex');
  if (nodeEnv !== 'test' && !warned.has(envName)) {
    warned.add(envName);
    console.warn(
      `[seguridad] Usando un valor de desarrollo para ${envName}. ` +
        'Define un secreto aleatorio real antes de desplegar en producción.'
    );
  }
  return value;
}

function cachedSecret(envName: string, purpose: string, compute: () => string): string {
  assertProductionSecrets();
  const previous = cache.get(envName);
  if (previous) return previous;
  const value = compute();
  cache.set(envName, value);
  return value;
}

/** Clave raíz para HMAC LOPDP, IP y derivaciones de cifrado de Fase 1. */
export function getLopdpHmacKey(): string {
  return cachedSecret('LOPDP_HMAC_KEY', 'lopdp', () => {
    assertProductionSecrets();
    const configured = process.env.LOPDP_HMAC_KEY?.trim();
    if (configured) return configured;
    return devFallback('LOPDP_HMAC_KEY', 'lopdp');
  });
}

/** Firma recibos de voluntarios y custodia federada. UCAN deriva su semilla de esta misma variable. */
export function getReceiptSigningKey(): string {
  return cachedSecret('RECEIPT_SIGNING_KEY', 'recibos', () => {
    assertProductionSecrets();
    const configured = process.env.RECEIPT_SIGNING_KEY?.trim();
    if (configured) return configured;
    return devFallback('RECEIPT_SIGNING_KEY', 'recibos');
  });
}

/** Clave independiente de Fase 2. En desarrollo conserva compatibilidad con LOPDP si solo esa está definida. */
export function getPhase2ContactKey(): string {
  return cachedSecret('PHASE2_CONTACT_KEY', 'fase2', () => {
    assertProductionSecrets();
    const configured = process.env.PHASE2_CONTACT_KEY?.trim();
    if (configured) return configured;
    // Producción nunca llega aquí: assertProductionSecrets exige PHASE2_CONTACT_KEY explícita.
    const legacyDevFallback = process.env.LOPDP_HMAC_KEY?.trim();
    if (legacyDevFallback) return legacyDevFallback;
    return devFallback('PHASE2_CONTACT_KEY', 'fase2');
  });
}

/** Firma la cookie HttpOnly del equipo. Se exige estable en producción para no invalidar sesiones al reiniciar. */
export function getSessionSecret(): string {
  return cachedSecret('SESSION_SECRET', 'sesion', () => {
    assertProductionSecrets();
    const configured = process.env.SESSION_SECRET?.trim();
    if (configured) return configured;
    return devFallback('SESSION_SECRET', 'sesion');
  });
}
