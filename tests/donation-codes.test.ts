import assert from 'node:assert/strict';
import test from 'node:test';
import { findDeliveryCode, findFolio, formatDeliveryCode } from '../src/lib/donationCodes.ts';

const FOLIO = 'DON-EC-20261222-A1B2';

test('la etiqueta de donación se reconoce escrita a mano o desde el enlace del QR', () => {
  assert.equal(findFolio(FOLIO.toLowerCase()), FOLIO);
  assert.equal(findFolio(`https://app.ayudaecuador.online/#lote-${FOLIO}.K7QM2P9D`), FOLIO);
  assert.equal(findFolio('sin folio'), null);
});

test('el código de entrega se extrae del enlace o del texto y nunca se confunde con el folio', () => {
  assert.equal(findDeliveryCode('K7QM-2P9D'), 'K7QM2P9D');
  assert.equal(findDeliveryCode('k7qm 2p9d'), 'K7QM2P9D');
  assert.equal(findDeliveryCode(`https://app.ayudaecuador.online/#lote-${FOLIO}.K7QM2P9D`), 'K7QM2P9D');
  assert.equal(findDeliveryCode(FOLIO), null);
  assert.equal(findDeliveryCode('K7QM-2P9D-extra'), null);
  assert.equal(findDeliveryCode(''), null);
});

test('el código se muestra en dos bloques de cuatro para copiarlo sin errores', () => {
  assert.equal(formatDeliveryCode('K7QM2P9D'), 'K7QM-2P9D');
  assert.equal(formatDeliveryCode('k7qm-2p9d'), 'K7QM-2P9D');
});
