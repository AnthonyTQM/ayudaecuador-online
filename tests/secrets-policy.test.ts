import assert from 'node:assert/strict';
import test from 'node:test';
import { MIN_SECRET_LENGTH, assertProductionSecrets, secretPolicyProblem } from '../server/securitySecrets.ts';

function strongEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    LOPDP_HMAC_KEY: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    RECEIPT_SIGNING_KEY: 'b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1',
    PHASE2_CONTACT_KEY: 'c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2',
    SESSION_SECRET: 'd4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3',
  };
}

test('solo producción exige el conjunto completo de secretos', () => {
  assert.doesNotThrow(() => assertProductionSecrets({}));
  assert.doesNotThrow(() => assertProductionSecrets({ NODE_ENV: 'development' }));
  assert.doesNotThrow(() => assertProductionSecrets({ NODE_ENV: 'test' }));
  assert.doesNotThrow(() => assertProductionSecrets(strongEnv()));
});

test('producción rechaza cada secreto obligatorio ausente y nombra la variable', () => {
  for (const name of ['LOPDP_HMAC_KEY', 'RECEIPT_SIGNING_KEY', 'PHASE2_CONTACT_KEY', 'SESSION_SECRET']) {
    const env = strongEnv();
    delete env[name];
    assert.throws(
      () => assertProductionSecrets(env),
      (error: Error) => error.message.includes('[seguridad]') && error.message.includes(`Falta ${name}`)
    );
  }
  assert.throws(
    () => assertProductionSecrets({ NODE_ENV: 'production' }),
    (error: Error) => ['LOPDP_HMAC_KEY', 'RECEIPT_SIGNING_KEY', 'PHASE2_CONTACT_KEY', 'SESSION_SECRET'].every((name) => error.message.includes(name))
  );
});

test('rechaza secretos cortos, repetitivos o con apariencia de ejemplo sin imprimir su valor', () => {
  const weakValues = ['corta', 'MY_LONG_PLACEHOLDER_VALUE_FOR_EXAMPLE', 'x'.repeat(48), 'changeme'];
  for (const value of weakValues) {
    const problem = secretPolicyProblem('LOPDP_HMAC_KEY', value);
    assert.ok(problem, `debe rechazar ${value.length} caracteres`);
    if (value.length >= MIN_SECRET_LENGTH) assert.equal(problem.includes(value), false, 'el diagnóstico no debe revelar el valor');
  }
  const env = strongEnv();
  env.RECEIPT_SIGNING_KEY = 'x'.repeat(64);
  assert.throws(
    () => assertProductionSecrets(env),
    (error: Error) => /RECEIPT_SIGNING_KEY/.test(error.message) && /repetitivo|ejemplo/.test(error.message) && !error.message.includes('x'.repeat(64))
  );
});

test('acepta material aleatorio razonable en formatos hex y base64url', () => {
  const env = strongEnv();
  env.LOPDP_HMAC_KEY = 'A1b2_C3d4-E5f6.7890abcdEFGHijklMNOPqrstuvwxyz';
  env.PHASE2_CONTACT_KEY = '9f8e7d6c5b4a39281706f5e4d3c2b1a0';
  assert.doesNotThrow(() => assertProductionSecrets(env));
  assert.equal(secretPolicyProblem('SESSION_SECRET', strongEnv().SESSION_SECRET!), null);
});
