import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { jsonFetch, sha256Hex, startTestServer, type StartedServer } from './helpers.ts';

const ROLES = ['super_admin', 'coordinator', 'official_media', 'field_reporter', 'center_admin'] as const;
type Role = (typeof ROLES)[number];
const tokenFor = (role: Role) => `donation-test-token-${role}`;
const CURATOR_TOKENS = ROLES.map((role) => `${role}:${sha256Hex(tokenFor(role))}`).join(',');
const DELIVERY_ROLES: Role[] = ['super_admin', 'coordinator', 'center_admin', 'field_reporter'];
const CENTER = 'mtdh-azuay-cuenca-sucre';

function headers(role?: Role): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(role ? { Authorization: `Bearer ${tokenFor(role)}` } : {}),
  };
}

let serial = 0;
async function createDonation(baseUrl: string, role?: Role) {
  serial += 1;
  return jsonFetch(`${baseUrl}/api/v1/donations`, {
    method: 'POST',
    headers: headers(role),
    body: JSON.stringify({
      actor_type: 'persona',
      donor_name: `Donante Sintetico ${serial}`,
      donor_contact: `sintetico-${serial}@example.invalid`,
      intent: 'donar_bienes',
      category: 'agua',
      item_description: 'Botellones de agua para prueba de seguridad',
      quantity: '2 botellones',
      origin_province: 'Azuay',
      target_center_slug: CENTER,
    }),
  });
}

function createdLot(response: Awaited<ReturnType<typeof jsonFetch>>) {
  return response.body.donation as { folio: string; status: string };
}

describe('donaciones: entrega verificable y cambios solo autorizados', { timeout: 60000 }, () => {
  let server: StartedServer;

  before(async () => {
    server = await startTestServer({ CURATOR_TOKENS });
  });

  after(async () => {
    await server?.stop();
  });

  it('entrega el código una sola vez y nunca lo mezcla con el hash o el contacto privado', async () => {
    const created = await createDonation(server.baseUrl);
    assert.equal(created.res.status, 201, JSON.stringify(created.body));
    const code = String(created.body.delivery_code || '');
    const lot = createdLot(created);
    assert.match(code, /^[2-9A-HJKMNP-Z]{8}$/);
    assert.equal(code.includes('0') || code.includes('1') || /[ILO]/.test(code), false);
    assert.equal('delivery_code_hash' in lot, false);
    assert.equal('private_contact_enc' in lot, false);
    assert.equal('delivery_code' in lot, false);

    const listed = await jsonFetch(`${server.baseUrl}/api/v1/donations`);
    const publicLot = (listed.body.donations as Array<Record<string, unknown>>).find((item) => item.folio === lot.folio);
    assert.ok(publicLot);
    assert.equal('delivery_code_hash' in publicLot, false);
    assert.equal('delivery_code' in publicLot, false);
    assert.equal('private_contact_enc' in publicLot, false);
    assert.equal(JSON.stringify(publicLot).includes(code), false);

    const plainLabel = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/qr`);
    assert.equal(plainLabel.res.status, 200);
    assert.equal(String(plainLabel.body.target_url).endsWith(`#lote-${lot.folio}`), true);
    assert.equal(String(plainLabel.body.target_url).includes(code), false);

    const holderLabel = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/qr`, {
      headers: { 'X-Delivery-Code': code.toLowerCase() },
    });
    assert.equal(holderLabel.res.status, 200);
    assert.equal(String(holderLabel.body.target_url).endsWith(`#lote-${lot.folio}.${code}`), true);
  });

  it('rechaza cambiar estados con rol declarado o con un rol ajeno a entregas', async () => {
    const created = await createDonation(server.baseUrl);
    const lot = createdLot(created);

    const forged = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/status`, {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify({ status: 'en_transito', actor_role: 'super_admin' }),
    });
    assert.equal(forged.res.status, 401);

    const media = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/status`, {
      method: 'PATCH',
      headers: headers('official_media'),
      body: JSON.stringify({ status: 'en_transito', actor_role: 'super_admin' }),
    });
    assert.equal(media.res.status, 403);

    const listed = await jsonFetch(`${server.baseUrl}/api/v1/donations`);
    const unchanged = (listed.body.donations as Array<{ folio: string; status: string }>).find((item) => item.folio === lot.folio);
    assert.equal(unchanged?.status, 'comprometido');
  });

  it('cada rol del equipo de entregas avanza el lote y la auditoría registra el rol real', async () => {
    for (const role of DELIVERY_ROLES) {
      const created = await createDonation(server.baseUrl);
      const lot = createdLot(created);
      const updated = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/status`, {
        method: 'PATCH',
        headers: headers(role),
        body: JSON.stringify({ status: 'almacenado', actor_role: 'public', note: 'Prueba de rol real' }),
      });
      assert.equal(updated.res.status, 200, `${role}: ${JSON.stringify(updated.body)}`);
      assert.equal((updated.body.donation as { status: string }).status, 'almacenado');

      const audit = await jsonFetch(`${server.baseUrl}/api/v1/audit?target_id=${lot.folio}`);
      const entry = (audit.body.entries as Array<{ action: string; actor_role: string }>).find(
        (item) => item.action === 'donation.status_almacenado'
      );
      assert.equal(entry?.actor_role, role);
    }
  });

  it('confirmar por QR exige el código de esa etiqueta o una credencial de entregas', async () => {
    const createdA = await createDonation(server.baseUrl);
    const a = createdLot(createdA);
    const codeA = String(createdA.body.delivery_code);
    const createdB = await createDonation(server.baseUrl);
    const b = createdLot(createdB);
    const codeB = String(createdB.body.delivery_code);
    const confirm = (lot: { folio: string }, body: Record<string, unknown>, role?: Role, key?: string) =>
      jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/confirm-qr`, {
        method: 'POST',
        headers: { ...headers(role), ...(key ? { 'Idempotency-Key': key } : {}) },
        body: JSON.stringify({ receiver_name: 'Receptor Sintetico', ...body }),
      });

    assert.equal((await confirm(a, {})).res.status, 403);
    assert.equal((await confirm(a, { delivery_code: 'AAAAAAAA' })).res.status, 403);
    assert.equal((await confirm(a, { delivery_code: codeB })).res.status, 403);
    assert.equal((await confirm(a, { delivery_code: 12345678 })).res.status, 403);
    assert.equal((await confirm(a, { delivery_code: `${codeA.slice(0, 4)}-${codeA.slice(4)}`.toLowerCase() }, undefined, 'reintento-1')).res.status, 200);

    const listed = await jsonFetch(`${server.baseUrl}/api/v1/donations`);
    const verified = (listed.body.donations as Array<Record<string, any>>).find((item) => item.folio === a.folio);
    assert.equal(verified?.status, 'verificado');
    assert.equal('receiver_name' in (verified?.qr_confirmation || {}), false);
    assert.deepEqual(Object.keys(verified?.qr_confirmation || {}).sort(), ['confirmed_at', 'has_signature', 'source_mode']);
    assert.equal('delivery_code_hash' in (verified || {}), false);

    const repeated = await confirm(a, { delivery_code: codeA }, undefined, 'reintento-1');
    assert.equal(repeated.res.status, 200);
    assert.equal(repeated.body.deduplicated, true);

    const conflicting = await confirm(a, { delivery_code: codeA });
    assert.equal(conflicting.res.status, 409);
    assert.equal((await confirm(b, {}, 'official_media')).res.status, 403);
    assert.equal((await confirm(b, {}, 'field_reporter')).res.status, 200);
  });
});
