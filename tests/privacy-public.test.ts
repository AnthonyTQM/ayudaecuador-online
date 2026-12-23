import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { jsonFetch, sha256Hex, startTestServer, type StartedServer } from './helpers.ts';

const ROLES = ['super_admin', 'coordinator', 'official_media', 'field_reporter', 'center_admin'] as const;
type Role = (typeof ROLES)[number];
const tokenFor = (role: Role) => `privacy-test-token-${role}`;
const CURATOR_TOKENS = ROLES.map((role) => `${role}:${sha256Hex(tokenFor(role))}`).join(',');
const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6z8AAAAASUVORK5CYII=';

function jsonHeaders(role?: Role): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(role ? { Authorization: `Bearer ${tokenFor(role)}` } : {}),
  };
}

describe('privacidad de las respuestas públicas', { timeout: 60000 }, () => {
  let server: StartedServer;

  before(async () => {
    server = await startTestServer({ CURATOR_TOKENS, PHASE2_AI_ENABLED: 'false', GEMINI_API_KEY: '' });
  });

  after(async () => {
    await server?.stop();
  });

  it('Fase 2 pública solo muestra casos activos ya revisados, sin fotos pendientes ni notas internas', async () => {
    const initial = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases`);
    assert.equal(initial.res.status, 200);
    assert.equal(initial.body.ai_enabled, false);
    assert.deepEqual(initial.body.matches, []);
    assert.deepEqual(initial.body.claims, []);
    assert.deepEqual(initial.body.audit_logs, []);
    for (const item of initial.body.cases as Array<Record<string, unknown>>) {
      assert.ok(item.status === 'active' || item.status === 'potential_match');
      assert.equal(item.review_note, null);
      assert.equal(item.reviewed_by_role, null);
    }
    const pendingSummary = initial.body.summary as Record<string, number>;
    assert.equal(pendingSummary.pending_review, 0);
    assert.equal(pendingSummary.pending_ai_matches, 0);
    assert.equal(pendingSummary.pending_claims, 0);

    const fullName = 'Ana Maria Perez Lopez';
    const internalNote = 'Nota interna sintetica que no debe publicarse';
    const created = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        subject_kind: 'person',
        direction: 'missing',
        is_minor: false,
        full_name: fullName,
        approximate_age: '37',
        physical_description: 'Descripcion sintetica de laboratorio local para prueba de privacidad.',
        province: 'Pichincha',
        canton: 'Quito',
        last_seen_zone: 'Zona sintetica de prueba',
        reporter_name: 'Reportante Sintetico',
        reporter_contact: 'reportante@example.invalid',
        private_verification_detail: 'Seña privada sintetica',
        photo_public_mode: 'visible',
        photo_data_url: PNG_1X1,
        lopdp_consent_accepted: true,
      }),
    });
    assert.equal(created.res.status, 201, JSON.stringify(created.body));
    const id = String((created.body.case as { id: string }).id);

    const hidden = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases?status=pending_review`);
    assert.equal(hidden.res.status, 200);
    assert.equal((hidden.body.cases as Array<{ id: string }>).some((item) => item.id === id), false);
    assert.equal(JSON.stringify(hidden.body).includes(fullName), false);
    assert.equal(JSON.stringify(hidden.body).includes(PNG_1X1), false);
    assert.equal(JSON.stringify(hidden.body).includes(internalNote), false);

    // Un rol válido que no modera Fase 2 sigue viendo únicamente la vista pública.
    const coordinator = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases`, {
      headers: { Authorization: `Bearer ${tokenFor('coordinator')}` },
    });
    assert.equal((coordinator.body.cases as Array<{ id: string }>).some((item) => item.id === id), false);
    assert.deepEqual(coordinator.body.audit_logs, []);

    const staff = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases`, {
      headers: { Authorization: `Bearer ${tokenFor('official_media')}` },
    });
    const staffCase = (staff.body.cases as Array<Record<string, unknown>>).find((item) => item.id === id);
    assert.equal(staffCase?.status, 'pending_review');
    assert.ok((staff.body.audit_logs as unknown[]).length > 0);
    assert.match(String(staff.res.headers.get('cache-control')), /no-store/);

    const approved = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases/${id}/moderate`, {
      method: 'POST',
      headers: jsonHeaders('official_media'),
      body: JSON.stringify({ decision: 'approve', note: internalNote }),
    });
    assert.equal(approved.res.status, 200, JSON.stringify(approved.body));

    const visitor = await jsonFetch(`${server.baseUrl}/api/v2/reunification/cases`);
    const visible = (visitor.body.cases as Array<Record<string, unknown>>).find((item) => item.id === id);
    assert.ok(visible, 'un caso aprobado debe aparecer en la vista pública');
    assert.equal(visible.status, 'active');
    assert.equal(visible.public_display_name, 'Ana P.');
    assert.equal(visible.photo_public_mode, 'blurred_pending');
    assert.equal(visible.photo_preview_url, null);
    assert.equal(visible.review_note, null);
    assert.equal(visible.reviewed_by_role, null);
    assert.equal(JSON.stringify(visitor.body).includes(fullName), false);
    assert.equal(JSON.stringify(visitor.body).includes(internalNote), false);
    assert.equal(JSON.stringify(visitor.body).includes(PNG_1X1), false);
    assert.equal(JSON.stringify(visitor.body).includes('data:image'), false);
  });

  it('intake público solo lista aprobados saneados; la cola y la vigencia exigen credencial de curación', async () => {
    const initial = await jsonFetch(`${server.baseUrl}/api/v1/intake`);
    assert.equal(initial.res.status, 200);
    assert.ok((initial.body.items as unknown[]).length > 0);
    for (const item of initial.body.items as Array<Record<string, unknown>>) {
      assert.equal(item.curation_state, 'aprobado');
      assert.equal(item.raw_text, '');
      assert.equal(item.ocr_text, null);
      assert.equal(item.flyer_image_data_url, null);
      assert.equal(item.curator_note, null);
      assert.equal(item.idempotency_key, null);
    }
    const initialCounts = initial.body.counts as Record<string, number>;
    assert.equal(initialCounts.en_cola, 0);
    assert.equal(initialCounts.por_confirmar, 0);
    assert.equal(initialCounts.descartado, 0);
    assert.equal(initialCounts.aprobado, (initial.body.items as unknown[]).length);

    const privateMarker = `MARCADOR-PRIVADO-SINTETICO-${Date.now()}`;
    const created = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        raw_input: `${privateMarker} texto crudo de un reporte sin revisar`,
        category: 'acopio',
        province: 'Pichincha',
        city: 'Quito',
        public_contact: 'Canal operativo sintetico',
        ocr_text: `${privateMarker}-OCR`,
        flyer_image_data_url: PNG_1X1,
        source_url: 'https://example.org/reporte-privado-sintetico',
      }),
    });
    assert.equal(created.res.status, 201, JSON.stringify(created.body));
    const item = created.body.item as { id: string; curation_state: string };
    assert.equal(item.curation_state, 'en_cola');

    const publicQueue = await jsonFetch(`${server.baseUrl}/api/v1/intake?curation_state=en_cola&include_discarded=true`);
    assert.equal((publicQueue.body.items as Array<{ id: string }>).some((entry) => entry.id === item.id), false);
    assert.equal(JSON.stringify(publicQueue.body).includes(privateMarker), false);
    assert.equal(JSON.stringify(publicQueue.body).includes(PNG_1X1), false);
    const publicCounts = publicQueue.body.counts as Record<string, number>;
    assert.equal(publicCounts.en_cola, 0);
    assert.equal(publicCounts.aprobado, initialCounts.aprobado);
    for (const entry of publicQueue.body.items as Array<Record<string, unknown>>) {
      assert.equal(entry.curation_state, 'aprobado');
    }

    const centerAdmin = await jsonFetch(`${server.baseUrl}/api/v1/intake?curation_state=en_cola`, {
      headers: { Authorization: `Bearer ${tokenFor('center_admin')}` },
    });
    assert.equal((centerAdmin.body.items as Array<{ id: string }>).some((entry) => entry.id === item.id), false);

    const staffQueue = await jsonFetch(`${server.baseUrl}/api/v1/intake?curation_state=en_cola`, {
      headers: { Authorization: `Bearer ${tokenFor('coordinator')}` },
    });
    const queued = (staffQueue.body.items as Array<Record<string, unknown>>).find((entry) => entry.id === item.id);
    assert.ok(queued);
    assert.match(String(queued.raw_text), new RegExp(privateMarker));
    assert.equal(queued.ocr_text, `${privateMarker}-OCR`);
    assert.equal(queued.flyer_image_data_url, PNG_1X1);
    assert.ok((staffQueue.body.counts as Record<string, number>).en_cola >= 1);
    assert.match(String(staffQueue.res.headers.get('cache-control')), /no-store/);

    const anonConfirm = await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ action: 'confirm_active', actor_role: 'super_admin' }),
    });
    assert.equal(anonConfirm.res.status, 401);
    const teamConfirm = await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
      method: 'POST',
      headers: jsonHeaders('field_reporter'),
      body: JSON.stringify({ action: 'confirm_active' }),
    });
    assert.equal(teamConfirm.res.status, 200, JSON.stringify(teamConfirm.body));

    const approvedId = String((initial.body.items as Array<{ id: string }>)[0].id);
    const anonDowngrade = await jsonFetch(`${server.baseUrl}/api/v1/intake/${approvedId}/action`, {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ action: 'mark_needs_verification', actor_role: 'coordinator' }),
    });
    assert.equal(anonDowngrade.res.status, 401);
    const after = await jsonFetch(`${server.baseUrl}/api/v1/intake`);
    assert.ok((after.body.items as Array<{ id: string }>).some((entry) => entry.id === approvedId));
  });

  it('el análisis de Fase 2 con IA está apagado por defecto', async () => {
    for (const path of ['/api/v2/reunification/analyze-photo', '/api/v2/reunification/ai-match']) {
      const { res, body } = await jsonFetch(`${server.baseUrl}${path}`, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ subject_kind: 'person', photo_data_url: PNG_1X1 }),
      });
      assert.equal(res.status, 503);
      assert.match(String(body.error), /desactivado|apagad/i);
    }
  });

  it('con PHASE2_AI_ENABLED=true la compuerta se abre, pero sin GEMINI_API_KEY no se llama al proveedor', async () => {
    const enabled = await startTestServer({ CURATOR_TOKENS, PHASE2_AI_ENABLED: 'true', GEMINI_API_KEY: '' });
    try {
      const { res, body } = await jsonFetch(`${enabled.baseUrl}/api/v2/reunification/analyze-photo`, {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ subject_kind: 'person', photo_data_url: PNG_1X1 }),
      });
      assert.equal(res.status, 503);
      assert.match(String(body.error), /GEMINI_API_KEY/);
    } finally {
      await enabled.stop();
    }
  });
});
