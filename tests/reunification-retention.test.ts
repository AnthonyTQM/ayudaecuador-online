import assert from 'node:assert/strict';
import test from 'node:test';
import { getSummary, purgeExpiredCases } from '../server/reunificationStore.ts';

test('la retención de Fase 2 purga casos vencidos y deja el resumen en cero', () => {
  const before = getSummary();
  assert.ok(before.total_cases > 0);
  const removed = purgeExpiredCases(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000);
  assert.equal(removed, before.total_cases);
  const after = getSummary();
  assert.equal(after.total_cases, 0);
  assert.equal(after.pending_review, 0);
  assert.equal(after.pending_claims, 0);
});
