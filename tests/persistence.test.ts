import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { curatorTokenHeader, jsonFetch, startTestServer, type StartedServer } from './helpers.ts';

test('persiste donaciones, reportes, emergencias, verificaciones y enlaces al reiniciar', { timeout: 90000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayudaec-persist-'));
  const env = { PERSISTENCE_DIR: dataDir };
  let server: StartedServer | null = await startTestServer(env);

  try {
    const post = async (route: string, payload: Record<string, unknown>) => {
      const { res, body } = await jsonFetch(`${server!.baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: res.status, body: body as Record<string, any> };
    };

    // 1. Reporte ciudadano (intake)
    const intake = await post('/api/v1/intake', {
      raw_input: 'Centro de acopio de prueba persistente en Manta. Recibe agua y alimentos.',
      category: 'acopio',
      province: 'Manabí',
      city: 'Manta',
      source_url: 'https://example.org/persistencia-intake',
    });
    assert.equal(intake.status, 201, JSON.stringify(intake.body));
    const intakeCode = String(intake.body.item?.code || '');
    assert.ok(intakeCode, 'el reporte debe tener código');

    // 2. Reporte de infraestructura
    const infra = await post('/api/v1/infrastructure', {
      category: 'via_colapsada',
      urgency: 'alta',
      title: 'Vía de prueba persistente',
      description: 'Vía de prueba para verificar que los datos sobreviven al reinicio del servidor.',
      province: 'Manabí',
      canton: 'Manta',
      latitude: -0.95,
      longitude: -80.73,
    });
    assert.equal(infra.status, 201, JSON.stringify(infra.body));
    const infraFolio = String(infra.body.report?.folio || '');
    assert.ok(infraFolio, 'el reporte de infraestructura debe tener folio');

    // 3. Donación con enlace corto QR
    const donation = await post('/api/v1/donations', {
      actor_type: 'persona',
      donor_name: 'Prueba Persistencia',
      donor_contact: 'persistencia@example.org',
      intent: 'donar_insumos',
      category: 'agua',
      item_description: 'Botellones de agua de 20 litros',
      quantity: '5 botellones',
      origin_province: 'Pichincha',
      target_center_slug: 'mtdh-azuay-cuenca-sucre',
    });
    assert.equal(donation.status, 201, JSON.stringify(donation.body));
    const donationFolio = String(donation.body.donation?.folio || '');
    const shortUrl = String(donation.body.donation?.short_url || '');
    const deliveryCode = String(donation.body.delivery_code || '');
    assert.ok(donationFolio && shortUrl.startsWith('/r/'), 'la donación debe tener folio y short_url');
    assert.match(deliveryCode, /^[2-9A-HJKMNP-Z]{8}$/);

    // 4. Emergencia editorial
    const emergency = await post('/api/v1/emergencies', {
      title: 'Emergencia de prueba persistente',
      category: 'inundaciones',
      alert_level: 'amarilla',
      provinces: ['Manabí'],
      cantons: 'Manta',
      issuing_org: 'Prueba de persistencia',
      summary: 'Resumen de prueba para verificar que la emergencia sobrevive al reinicio del servidor.',
      event_date: '2026-12-22',
      source_label: 'Fuente de prueba',
      source_url: 'https://example.org/persistencia-emergencia',
    });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    const emergencyCode = String(emergency.body.emergency?.code || '');
    assert.ok(emergencyCode, 'la emergencia debe tener código');

    // 5. Verificación (fact-check)
    const factCheck = await post('/api/v1/factcheck', {
      headline: 'Verificación de prueba persistente',
      claim_summary: 'Afirmación de prueba para comprobar que las verificaciones sobreviven al reinicio.',
      media_kind: 'texto',
      platform: 'web',
      province: 'Manabí',
      submitted_by_name: 'Prueba de persistencia',
    });
    assert.equal(factCheck.status, 201, JSON.stringify(factCheck.body));
    const factCheckFolio = String(factCheck.body.item?.folio || '');
    assert.ok(factCheckFolio, 'la verificación debe tener folio');

    for (const name of ['donations', 'intake', 'infrastructure', 'editorial', 'short_links']) {
      assert.ok(fs.existsSync(path.join(dataDir, `${name}.json`)), `debe existir ${name}.json`);
    }
    const donationSnapshot = fs.readFileSync(path.join(dataDir, 'donations.json'), 'utf8');
    assert.equal(donationSnapshot.includes(deliveryCode), false, 'el código de entrega no debe guardarse en claro');
    assert.equal(donationSnapshot.includes('delivery_code_hash'), true, 'el snapshot debe conservar solo el hash del código');

    // Reinicio real del servidor con el mismo directorio de persistencia.
    await server.stop();
    server = await startTestServer(env);

    const get = async (route: string, headers?: Record<string, string>) => {
      const { res, body } = await jsonFetch(`${server!.baseUrl}${route}`, headers ? { headers } : undefined);
      assert.equal(res.status, 200, `${route} respondió ${res.status}`);
      return body as Record<string, any>;
    };

    const donations = await get('/api/v1/donations');
    assert.ok(
      (donations.donations as Array<Record<string, any>>).some((lot) => lot.folio === donationFolio),
      'la donación debe seguir después del reinicio'
    );

    const redirect = await fetch(`${server.baseUrl}${shortUrl}`, { redirect: 'manual' });
    assert.equal(redirect.status, 302, 'el enlace corto de la donación debe seguir resolviendo');
    assert.match(redirect.headers.get('location') || '', /#lote-/);

    const confirmed = await jsonFetch(`${server.baseUrl}/api/v1/donations/${donationFolio}/confirm-qr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiver_name: 'Receptor persistente', delivery_code: deliveryCode }),
    });
    assert.equal(confirmed.res.status, 200, JSON.stringify(confirmed.body));
    assert.equal((confirmed.body.donation as { status: string }).status, 'verificado');

    const intakeList = await get('/api/v1/intake?include_discarded=true', curatorTokenHeader());
    assert.ok(
      (intakeList.items as Array<Record<string, any>>).some((item) => item.code === intakeCode),
      'el reporte ciudadano debe seguir después del reinicio'
    );

    const infraList = await get('/api/v1/infrastructure');
    assert.ok(
      (infraList.reports as Array<Record<string, any>>).some((report) => report.folio === infraFolio),
      'el reporte de infraestructura debe seguir después del reinicio'
    );

    const emergencies = await get('/api/v1/emergencies');
    assert.ok(
      (emergencies.emergencies as Array<Record<string, any>>).some((item) => item.code === emergencyCode),
      'la emergencia debe seguir después del reinicio'
    );

    const factChecks = await get('/api/v1/factcheck');
    assert.ok(
      (factChecks.items as Array<Record<string, any>>).some((item) => item.folio === factCheckFolio),
      'la verificación debe seguir después del reinicio'
    );
  } finally {
    if (server) await server.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
