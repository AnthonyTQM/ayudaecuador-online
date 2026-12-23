import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { jsonFetch, sha256Hex, startTestServer, type StartedServer } from './helpers.ts';

const ROLES = ['super_admin', 'coordinator', 'official_media', 'field_reporter', 'center_admin'] as const;
type Role = (typeof ROLES)[number];
const tokenFor = (role: Role) => `privacy-donations-token-${role}`;
const CURATOR_TOKENS = ROLES.map((role) => `${role}:${sha256Hex(tokenFor(role))}`).join(',');
const DELIVERY_ROLES: Role[] = ['super_admin', 'coordinator', 'center_admin', 'field_reporter'];
const CENTER = 'mtdh-azuay-cuenca-sucre';
const DONOR_NAME = 'Donante Confidencial Alfa';
const DONOR_CONTACT = 'donante.privado@example.invalid';
const RECEIVER_NAME = 'Receptora Confidencial Beta';
const RECEIVER_NOTE = 'Nota privada de entrega que no debe publicarse';
const EVIDENCE_SHA = 'ab'.repeat(32);

function headers(role?: Role): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(role ? { Authorization: `Bearer ${tokenFor(role)}` } : {}),
  };
}

describe('donaciones: los nombres y la evidencia quedan fuera de toda vista pública', { timeout: 60000 }, () => {
  let server: StartedServer;
  let lot: { folio: string; status: string };
  let deliveryCode: string;

  before(async () => {
    server = await startTestServer({ CURATOR_TOKENS });
  });

  after(async () => {
    await server?.stop();
  });

  it('la creación, el listado público y la etiqueta no devuelven el nombre del donante ni secretos', async () => {
    const created = await jsonFetch(`${server.baseUrl}/api/v1/donations`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        actor_type: 'persona',
        donor_name: DONOR_NAME,
        donor_contact: DONOR_CONTACT,
        intent: 'donar_bienes',
        category: 'agua',
        item_description: 'Agua privacidad para prueba de DTO',
        quantity: '3 cajas',
        origin_province: 'Azuay',
        target_center_slug: CENTER,
      }),
    });
    assert.equal(created.res.status, 201, JSON.stringify(created.body));
    lot = created.body.donation as { folio: string; status: string };
    deliveryCode = String(created.body.delivery_code);
    const createdDonation = created.body.donation as Record<string, unknown>;
    for (const hidden of ['donor_name', 'private_contact_enc', 'delivery_code_hash', 'delivery_code']) {
      assert.equal(hidden in createdDonation, false, `${hidden} no debe salir al crear`);
    }
    assert.equal(JSON.stringify(created.body).includes(DONOR_NAME), false);
    assert.equal(JSON.stringify(created.body).includes(DONOR_CONTACT), false);

    const listed = await jsonFetch(`${server.baseUrl}/api/v1/donations`);
    assert.equal(listed.res.status, 200);
    assert.equal(listed.body.pii_redacted, true);
    const publicLot = (listed.body.donations as Array<Record<string, unknown>>).find((item) => item.folio === lot.folio);
    assert.ok(publicLot);
    for (const hidden of ['donor_name', 'private_contact_enc', 'delivery_code_hash', 'delivery_code']) {
      assert.equal(hidden in publicLot, false, `${hidden} no debe salir en el listado público`);
    }
    assert.equal(JSON.stringify(listed.body).includes(DONOR_NAME), false);
    assert.equal(JSON.stringify(listed.body).includes(DONOR_CONTACT), false);

    const label = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/qr`);
    assert.equal(label.res.status, 200);
    const labelDonation = label.body.donation as Record<string, unknown>;
    assert.equal('donor_name' in labelDonation, false);
    assert.equal(JSON.stringify(label.body).includes(DONOR_NAME), false);
    assert.equal(JSON.stringify(label.body).includes(DONOR_CONTACT), false);
  });

  it('la búsqueda pública no sirve para inferir el nombre del donante', async () => {
    const publicSearch = async (value: string) => {
      const { res, body } = await jsonFetch(`${server.baseUrl}/api/v1/donations?q=${encodeURIComponent(value)}`);
      assert.equal(res.status, 200);
      return body.donations as Array<{ folio: string }>;
    };
    assert.equal((await publicSearch(DONOR_NAME)).some((item) => item.folio === lot.folio), false);
    assert.equal((await publicSearch('Confidencial Alfa')).some((item) => item.folio === lot.folio), false);
    assert.equal((await publicSearch('Agua privacidad')).some((item) => item.folio === lot.folio), true);
    assert.equal((await publicSearch(lot.folio)).some((item) => item.folio === lot.folio), true);
  });

  it('al confirmar por QR la respuesta pública, el historial y la etiqueta ocultan receptor, nota y huella', async () => {
    const confirmed = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/confirm-qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'privacy-check-1' },
      body: JSON.stringify({
        delivery_code: deliveryCode,
        receiver_name: RECEIVER_NAME,
        receiver_note: RECEIVER_NOTE,
        signature_data_url: 'data:image/png;base64,iVBORw0KGgo=',
        evidence_photo_sha256: EVIDENCE_SHA,
      }),
    });
    assert.equal(confirmed.res.status, 200, JSON.stringify(confirmed.body));
    const donation = confirmed.body.donation as Record<string, any>;
    assert.equal(donation.status, 'verificado');
    assert.deepEqual(Object.keys(donation.qr_confirmation).sort(), ['confirmed_at', 'has_signature', 'source_mode']);
    assert.equal(donation.qr_confirmation.has_signature, true);
    for (const secret of [DONOR_NAME, RECEIVER_NAME, RECEIVER_NOTE, EVIDENCE_SHA]) {
      assert.equal(JSON.stringify(confirmed.body).includes(secret), false, `la confirmación no debe incluir ${secret}`);
    }

    const checkPublic = (payload: Record<string, any>) => {
      const item = (payload.donations as Array<Record<string, any>>).find((entry) => entry.folio === lot.folio);
      assert.ok(item);
      assert.equal(item.status, 'verificado');
      assert.equal('donor_name' in item, false);
      assert.deepEqual(Object.keys(item.qr_confirmation).sort(), ['confirmed_at', 'has_signature', 'source_mode']);
      assert.ok(item.history.length >= 2);
      for (const entry of item.history as Array<Record<string, unknown>>) {
        assert.deepEqual(Object.keys(entry).sort(), ['status', 'timestamp']);
      }
      const text = JSON.stringify(payload);
      for (const secret of [DONOR_NAME, DONOR_CONTACT, RECEIVER_NAME, RECEIVER_NOTE, EVIDENCE_SHA]) {
        assert.equal(text.includes(secret), false, `la vista pública no debe incluir ${secret}`);
      }
    };

    const listed = await jsonFetch(`${server.baseUrl}/api/v1/donations`);
    checkPublic(listed.body);

    const label = await jsonFetch(`${server.baseUrl}/api/v1/donations/${lot.folio}/qr`);
    assert.equal(label.res.status, 200);
    assert.equal('donor_name' in (label.body.donation as Record<string, unknown>), false);
    assert.deepEqual(Object.keys((label.body.donation as Record<string, any>).qr_confirmation).sort(), ['confirmed_at', 'has_signature', 'source_mode']);
    for (const secret of [RECEIVER_NAME, RECEIVER_NOTE, EVIDENCE_SHA]) {
      assert.equal(JSON.stringify(label.body).includes(secret), false, `la etiqueta no debe incluir ${secret}`);
    }

    // La auditoría de gobernanza es pública: el nombre del receptor no puede colarse como actor_label ni en la nota automática.
    const audit = await jsonFetch(`${server.baseUrl}/api/v1/audit?target_id=${lot.folio}`);
    assert.equal(audit.res.status, 200);
    const confirmedEntry = (audit.body.entries as Array<Record<string, unknown>>).find(
      (entry) => entry.action === 'donation.qr_confirmed'
    );
    assert.equal(confirmedEntry?.actor_label, 'Recepción confirmada por QR');
    const auditText = JSON.stringify(audit.body);
    for (const secret of [DONOR_NAME, DONOR_CONTACT, RECEIVER_NAME, RECEIVER_NOTE, EVIDENCE_SHA]) {
      assert.equal(auditText.includes(secret), false, `la auditoría de la donación no debe incluir ${secret}`);
    }
  });

  it('la vista interna exige credencial de entregas, conserva los detalles operativos y no filtra secretos', async () => {
    const internal = `${server.baseUrl}/api/v1/donations?include_private=true`;
    assert.equal((await jsonFetch(internal)).res.status, 401);
    assert.equal((await jsonFetch(internal, { headers: { Authorization: `Bearer ${tokenFor('official_media')}` } })).res.status, 403);
    assert.equal((await jsonFetch(`${internal}&q=${encodeURIComponent(DONOR_NAME)}`)).res.status, 401);

    // Sin include_private, incluso el equipo recibe únicamente el DTO público.
    const staffDefault = await jsonFetch(`${server.baseUrl}/api/v1/donations?q=${encodeURIComponent(DONOR_NAME)}`, {
      headers: { Authorization: `Bearer ${tokenFor('coordinator')}` },
    });
    assert.equal(staffDefault.res.status, 200);
    assert.equal((staffDefault.body.donations as unknown[]).length, 0, 'la búsqueda por nombre exige la vista interna');

    for (const role of DELIVERY_ROLES) {
      const { res, body } = await jsonFetch(internal, { headers: { Authorization: `Bearer ${tokenFor(role)}` } });
      assert.equal(res.status, 200, `${role}: ${JSON.stringify(body)}`);
      assert.equal(body.pii_redacted, false);
      assert.equal(body.scope, 'delivery_team');
      assert.equal(body.requested_by, role);
      assert.match(String(res.headers.get('cache-control')), /no-store, private/);
      const staffLot = (body.donations as Array<Record<string, any>>).find((item) => item.folio === lot.folio);
      assert.ok(staffLot);
      assert.equal(staffLot.donor_name, DONOR_NAME);
      assert.equal(staffLot.qr_confirmation.receiver_name, RECEIVER_NAME);
      assert.equal(staffLot.qr_confirmation.receiver_note, RECEIVER_NOTE);
      assert.equal(staffLot.qr_confirmation.evidence_photo_sha256, EVIDENCE_SHA);
      assert.equal(staffLot.history.some((entry: { note?: string }) => entry.note?.includes(RECEIVER_NAME)), true);
      for (const secret of ['private_contact_enc', 'delivery_code_hash', 'delivery_code']) {
        assert.equal(secret in staffLot, false, `${secret} no debe salir ni en la vista interna`);
      }
      assert.equal(JSON.stringify(body).includes(DONOR_CONTACT), false);
      assert.equal(JSON.stringify(body).includes(deliveryCode), false);
    }

    const coordinator = { Authorization: `Bearer ${tokenFor('coordinator')}` };
    const byDonor = await jsonFetch(`${internal}&q=${encodeURIComponent('Confidencial Alfa')}`, { headers: coordinator });
    assert.equal(byDonor.res.status, 200);
    assert.equal((byDonor.body.donations as Array<{ folio: string }>).some((item) => item.folio === lot.folio), true);
    const byReceiver = await jsonFetch(`${internal}&q=${encodeURIComponent('Receptora Confidencial')}`, { headers: coordinator });
    assert.equal(byReceiver.res.status, 200);
    assert.equal((byReceiver.body.donations as Array<{ folio: string }>).some((item) => item.folio === lot.folio), true);
  });
});
