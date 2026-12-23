import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { getFreePort, jsonFetch, startTestServer } from './helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SECRET_NAMES = ['LOPDP_HMAC_KEY', 'RECEIPT_SIGNING_KEY', 'PHASE2_CONTACT_KEY', 'SESSION_SECRET'] as const;
const strong = () => crypto.randomBytes(32).toString('hex');

interface RunResult {
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

function runNode(args: string[], env: NodeJS.ProcessEnv, timeoutMs = 15000): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', (error) => { stderr += String(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, stdout, stderr });
    });
  });
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SECRET_NAMES) delete env[name];
  delete env.PERSISTENCE_DIR;
  env.PERSISTENCE_DISABLED = '1';
  env.DISABLE_HMR = 'true';
  env.CURATOR_TOKENS = '';
  env.GEMINI_API_KEY = '';
  return env;
}

async function productionEnv(): Promise<NodeJS.ProcessEnv> {
  const env = cleanEnv();
  env.NODE_ENV = 'production';
  env.PORT = String(await getFreePort());
  env.LOPDP_HMAC_KEY = strong();
  env.RECEIPT_SIGNING_KEY = strong();
  env.PHASE2_CONTACT_KEY = strong();
  env.SESSION_SECRET = strong();
  return env;
}

test('el servidor de producción se niega a iniciar si falta cada secreto obligatorio', { timeout: 90000 }, async (t) => {
  for (const missing of SECRET_NAMES) {
    await t.test(`sin ${missing}`, async () => {
      const env = await productionEnv();
      delete env[missing];
      const result = await runNode(['--import', 'tsx', 'server.ts'], env);
      assert.equal(result.timedOut, false, 'debe fallar rápido, no quedar colgado');
      assert.notEqual(result.code, 0, 'el proceso debe terminar con error');
      const output = `${result.stdout}\n${result.stderr}`;
      assert.match(output, /\[seguridad\]/);
      assert.ok(output.includes(`Falta ${missing}`), `el diagnóstico debe nombrar ${missing}`);
      assert.equal(/Server listening/i.test(output), false, 'no debe abrir el puerto');
    });
  }
});

test('el servidor de producción rechaza un secreto repetitivo sin revelar su valor', { timeout: 30000 }, async () => {
  const env = await productionEnv();
  const weakValue = 'z'.repeat(64);
  env.LOPDP_HMAC_KEY = weakValue;
  const result = await runNode(['--import', 'tsx', 'server.ts'], env);
  assert.equal(result.timedOut, false);
  assert.notEqual(result.code, 0);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.match(output, /LOPDP_HMAC_KEY/);
  assert.match(output, /repetitivo|ejemplo/i);
  assert.equal(output.includes(weakValue), false, 'el mensaje de error nunca imprime el secreto');
  assert.equal(/Server listening/i.test(output), false);
});

test('con secretos fuertes el servidor de producción arranca y deriva la identidad UCAN de la firma de recibos', { timeout: 30000 }, async () => {
  const env = {
    NODE_ENV: 'production',
    PERSISTENCE_DISABLED: '1',
    LOPDP_HMAC_KEY: strong(),
    RECEIPT_SIGNING_KEY: strong(),
    PHASE2_CONTACT_KEY: strong(),
    SESSION_SECRET: strong(),
  };
  const server = await startTestServer(env);
  try {
    const health = await fetch(`${server.baseUrl}/api/v1/health`);
    assert.equal(health.status, 200);
    const ucan = await jsonFetch(`${server.baseUrl}/api/v1/ucan/node`);
    assert.equal(ucan.res.status, 200);
    assert.equal((ucan.body.node as { key_persistence: string }).key_persistence, 'env_derived');
  } finally {
    await server.stop();
  }
});

test('fuera de producción usa valores de desarrollo explícitos, avisa una vez y no reutiliza la cadena fija histórica', { timeout: 45000 }, async () => {
  const probe = [
    "import crypto from 'node:crypto';",
    "import { getLopdpHmacKey, getReceiptSigningKey, getPhase2ContactKey, getSessionSecret } from './server/securitySecrets.ts';",
    'const keys = [getLopdpHmacKey(), getReceiptSigningKey(), getPhase2ContactKey(), getSessionSecret()];',
    'getLopdpHmacKey(); getReceiptSigningKey(); getPhase2ContactKey(); getSessionSecret();',
    "console.log('PROBE ' + JSON.stringify({ lengths: keys.map((key) => key.length), distinct: new Set(keys).size, legacyFixed: keys.includes('ephemeral-dev-donations-key'), fingerprint: crypto.createHash('sha256').update(keys.join('|')).digest('hex').slice(0, 16) }));",
  ].join('\n');
  const parseFingerprint = (result: RunResult) => {
    assert.equal(result.timedOut, false);
    assert.equal(result.code, 0, result.stderr);
    const line = result.stdout.split(/\r?\n/).find((entry) => entry.startsWith('PROBE '));
    assert.ok(line, 'la sonda debe imprimir su resultado');
    const data = JSON.parse(line.slice('PROBE '.length)) as { lengths: number[]; distinct: number; legacyFixed: boolean; fingerprint: string };
    assert.ok(data.lengths.every((length) => length >= 32));
    assert.equal(data.distinct, 4, 'cada propósito usa material distinto');
    assert.equal(data.legacyFixed, false, 'nunca usa la cadena fija histórica');
    return { fingerprint: data.fingerprint, stderr: result.stderr, stdout: result.stdout };
  };

  const ephemeralEnv = cleanEnv();
  ephemeralEnv.NODE_ENV = 'development';
  ephemeralEnv.PERSISTENCE_DISABLED = '1';
  const first = parseFingerprint(await runNode(['--import', 'tsx', '--input-type=module', '--eval', probe], ephemeralEnv));
  const second = parseFingerprint(await runNode(['--import', 'tsx', '--input-type=module', '--eval', probe], ephemeralEnv));
  assert.notEqual(first.fingerprint, second.fingerprint, 'sin persistencia las claves de desarrollo son efímeras por proceso');
  const warnings = first.stderr.split(/\r?\n/).filter((line) => line.includes('[seguridad]'));
  assert.equal(warnings.length, 4, 'una advertencia por variable, no una por cada lectura');
  for (const name of SECRET_NAMES) {
    assert.equal(warnings.filter((line) => line.includes(`para ${name}.`)).length, 1, `debe advertir una sola vez por ${name}`);
    assert.equal(first.stdout.includes('dev-only-'), false, 'las claves nunca se imprimen');
  }

  const persistentEnv = { ...ephemeralEnv, PERSISTENCE_DISABLED: '' };
  const third = parseFingerprint(await runNode(['--import', 'tsx', '--input-type=module', '--eval', probe], persistentEnv));
  const fourth = parseFingerprint(await runNode(['--import', 'tsx', '--input-type=module', '--eval', probe], persistentEnv));
  assert.equal(third.fingerprint, fourth.fingerprint, 'con persistencia local de desarrollo las claves son estables entre reinicios');
  assert.notEqual(third.fingerprint, first.fingerprint);
});
