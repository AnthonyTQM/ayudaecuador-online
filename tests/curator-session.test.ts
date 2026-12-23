import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { hasCuratorSessionHint, openCuratorSession, readCuratorSession } from '../src/lib/curatorSession.ts';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

const originalFetch = globalThis.fetch;

function serverAnswers(body: unknown, status = 200) {
  globalThis.fetch = async () => Response.json(body, { status });
}

/** The session cookie is HttpOnly: without this mark the app cannot tell that a staff session is still open. */
describe('marca de sesión de curador abierta', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: memoryStorage(), configurable: true });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('un visitante que nunca activó una credencial no tiene marca', () => {
    assert.equal(hasCuratorSessionHint(), false);
  });

  it('sigue ahí en una pestaña nueva y desaparece al cerrar la sesión', async () => {
    serverAnswers({ ok: true, role: 'coordinator' });
    await openCuratorSession('token-de-prueba');
    sessionStorage.clear();
    assert.equal(hasCuratorSessionHint(), true);
    await openCuratorSession('');
    assert.equal(hasCuratorSessionHint(), false);
  });

  it('un token inválido no deja marca', async () => {
    serverAnswers({ error: 'Token de curador inválido.' }, 401);
    await openCuratorSession('token-malo');
    assert.equal(hasCuratorSessionHint(), false);
  });

  it('desaparece cuando el servidor dice que la sesión venció, pero no por un fallo de red', async () => {
    serverAnswers({ ok: true, role: 'coordinator' });
    await openCuratorSession('token-de-prueba');
    globalThis.fetch = async () => {
      throw new TypeError('sin red');
    };
    await readCuratorSession();
    assert.equal(hasCuratorSessionHint(), true);
    serverAnswers({ authenticated: false, role: 'public' });
    await readCuratorSession();
    assert.equal(hasCuratorSessionHint(), false);
  });
});
