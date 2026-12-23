import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  TEST_ADMIN_TOKEN,
  TEST_CURATOR_TOKEN,
  curatorTokenHeader,
  jsonFetch,
  startTestServer,
  type StartedServer,
} from './helpers.ts';

describe('ontología, Atlas local y autorización', { timeout: 60000 }, () => {
  let server: StartedServer;

  before(async () => {
    server = await startTestServer();
  });

  after(async () => {
    await server?.stop();
  });

  it('rechaza actor_role falsificado al crear tipos, sincronizar Atlas y borrar relaciones', async () => {
    const forgedType = await jsonFetch(`${server.baseUrl}/api/v1/ontology/types`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actor_role: 'super_admin',
        id: 'tipo_falso',
        label: 'Tipo falso',
        flow: 'centros',
        default_ttl_hours: 12,
        default_severity: 'P5_insumos',
        initial_state: 'activo',
        states: [
          { id: 'activo', label: 'Activo', tone: 'normal' },
          { id: 'cerrado', label: 'Cerrado', tone: 'terminal' },
        ],
        actions: [{ id: 'ok', label: 'Activo', to_state: 'activo' }],
      }),
    });
    assert.equal(forgedType.res.status === 401 || forgedType.res.status === 403, true);

    const forgedSync = await jsonFetch(`${server.baseUrl}/api/v1/ontology/atlas/sync?actor_role=coordinator`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actor_role: 'coordinator' }),
    });
    assert.equal(forgedSync.res.status === 401 || forgedSync.res.status === 403, true);

    const forgedDelete = await jsonFetch(`${server.baseUrl}/api/v1/ontology/edges/edg_fake?actor_role=super_admin`, {
      method: 'DELETE',
    });
    assert.equal(forgedDelete.res.status === 401 || forgedDelete.res.status === 403, true);
  });

  it('no exporta ítems no publicados en atlas/sync cuando no hay Fase 1 pública', async () => {
    const listed = await jsonFetch(`${server.baseUrl}/api/v1/intake?include_discarded=true`, {
      headers: curatorTokenHeader(),
    });
    const items = (listed.body.items as Array<{ id: string; code: string; curation_state: string }>) || [];
    for (const item of items.filter((i) => i.curation_state === 'aprobado')) {
      const discarded = await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
        method: 'POST',
        headers: curatorTokenHeader(),
        body: JSON.stringify({ action: 'discard', actor_role: 'public', note: 'Limpieza de prueba' }),
      });
      assert.equal(discarded.res.ok, true, `No se pudo descartar ${item.code}`);
    }

    const queued = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_input: 'Centro de acopio temporal en cola de prueba sin publicar',
        category: 'acopio',
        province: 'Manabí',
        city: 'Manta',
        source_url: 'https://example.org/cola-prueba-atlas',
      }),
    });
    assert.equal(queued.res.status, 201);
    const queuedCode = (queued.body.item as { code: string }).code;

    const sync = await jsonFetch(`${server.baseUrl}/api/v1/ontology/atlas/sync`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({ actor_role: 'super_admin' }),
    });
    assert.equal(sync.res.ok, true);
    assert.equal(sync.body.exported_nodes, 0);
    const codes = ((sync.body.payload_preview as { codes?: string[] })?.codes || []) as string[];
    assert.equal(codes.includes(queuedCode), false);
    assert.equal(JSON.stringify(sync.body).includes(queuedCode), false);
  });

  it('exporta solo códigos aprobados y omite contactos', async () => {
    const created = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_input: 'Acopio aprobado para exportación Atlas de prueba',
        category: 'acopio',
        province: 'Guayas',
        city: 'Guayaquil',
        public_contact: 'WhatsApp 0991112233',
        source_url: 'https://example.org/acopio-aprobado-atlas',
      }),
    });
    const item = created.body.item as { id: string; code: string };
    const approved = await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({ action: 'approve', verification_tier: 'ciudadano' }),
    });
    assert.equal(approved.res.ok, true);

    const sync = await jsonFetch(`${server.baseUrl}/api/v1/ontology/atlas/sync`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({}),
    });
    assert.equal(sync.res.ok, true);
    assert.equal(sync.body.source, 'atlas_local');
    const codes = ((sync.body.payload_preview as { codes?: string[] })?.codes || []) as string[];
    assert.equal(codes.includes(item.code), true);
    const dumped = JSON.stringify(sync.body);
    assert.equal(dumped.includes('0991112233'), false);
    assert.equal(dumped.includes('public_contact'), false);
  });

  it('get_term sin coincidencia no devuelve el primer término', async () => {
    const miss = await jsonFetch(`${server.baseUrl}/api/v1/ontology/mcp/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'get_term', arguments: { term: 'termino_inexistente_xyz' } }),
    });
    assert.equal(miss.res.ok, true);
    const result = miss.body.result as { found?: boolean; term?: string; label?: string };
    assert.equal(result.found, false);
    assert.notEqual(result.term, 'acopio');
    assert.notEqual(result.label, 'Centro de acopio');
  });

  it('un alias parcial no resuelve como coincidencia exacta', async () => {
    const miss = await jsonFetch(`${server.baseUrl}/api/v1/ontology/mcp/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'get_term', arguments: { term: 'punto' } }),
    });
    const result = miss.body.result as { found?: boolean };
    assert.equal(result.found, false);
  });

  it('una cookie de sesión malformada no tumba la petición', async () => {
    const res = await fetch(`${server.baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: 'ayudaec_curator=%E0%A4%A' },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.authenticated, false);
  });

  it('resuelve alias de término hacia acopio', async () => {
    const hit = await jsonFetch(`${server.baseUrl}/api/v1/ontology/mcp/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'get_term', arguments: { term: 'punto de acopio' } }),
    });
    const result = hit.body.result as { found?: boolean; term?: string };
    assert.equal(result.found, true);
    assert.equal(result.term, 'acopio');
  });

  it('filtra objetos Atlas y recorre enlaces sin Fase 2', async () => {
    const created = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_input: 'Centro saturado de prueba Atlas',
        category: 'acopio',
        province: 'Azuay',
        city: 'Cuenca',
        source_url: 'https://example.org/centro-saturado-atlas',
      }),
    });
    const item = created.body.item as { id: string; code: string };
    await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({ action: 'approve' }),
    });
    const saturated = await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({ action: 'transition_state', target_state: 'saturado' }),
    });
    assert.equal(saturated.res.ok, true);

    const filtered = await jsonFetch(`${server.baseUrl}/api/v1/atlas/objects/Centro?status.eq=saturado`);
    assert.equal(filtered.res.ok, true);
    const objects = (filtered.body.objects as Array<{ code: string; status: string }>) || [];
    assert.equal(objects.some((o) => o.code === item.code), true);
    assert.equal(objects.every((o) => o.status === 'saturado'), true);

    const around = await jsonFetch(`${server.baseUrl}/api/v1/atlas/objectSets/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        steps: [
          { type: 'where', objectType: 'Centro', filters: { 'code.eq': item.code } },
          { type: 'search_around', link: 'ubicado_en' },
        ],
      }),
    });
    assert.equal(around.res.ok, true);
    const linked = (around.body.objects as Array<{ type: string; code: string }>) || [];
    assert.equal(linked.length > 0, true);
    assert.equal(linked.every((o) => o.type === 'Territorio'), true);
    assert.equal(JSON.stringify(around.body).toLowerCase().includes('fase2'), false);
  });

  it('rechaza categoría desconocida y transición inválida', async () => {
    const unknown = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_input: 'Reporte con categoría inventada',
        category: 'categoria_fantasma',
        source_url: 'https://example.org/categoria-fantasma',
      }),
    });
    assert.equal(unknown.res.status, 422);

    const via = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_input: 'Vía de prueba para transición inválida',
        category: 'via',
        province: 'Pichincha',
        city: 'Quito',
        source_url: 'https://example.org/via-transicion',
      }),
    });
    const viaItem = via.body.item as { id: string };
    const invalid = await jsonFetch(`${server.baseUrl}/api/v1/intake/${viaItem.id}/action`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({ action: 'transition_state', target_state: 'saturado' }),
    });
    assert.equal(invalid.res.status, 422);
  });

  it('exige doble confirmación en alerta P1', async () => {
    const created = await jsonFetch(`${server.baseUrl}/api/v1/intake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        raw_input: 'Alerta INAMHI de prueba para doble confirmación P1',
        category: 'alerta',
        province: 'Manabí',
        city: 'Manta',
        source_url: 'https://example.org/alerta-p1',
      }),
    });
    const item = created.body.item as { id: string };
    const first = await jsonFetch(`${server.baseUrl}/api/v1/intake/${item.id}/action`, {
      method: 'POST',
      headers: curatorTokenHeader(),
      body: JSON.stringify({
        action: 'transition_state',
        target_state: 'escalada',
        note: 'Impacto en vidas reportado en campo',
      }),
    });
    assert.equal(first.res.status, 409);
    assert.equal(first.body.requires_double_confirm, true);
  });

  it('publica versión de ontología de forma idempotente', async () => {
    const first = await jsonFetch(`${server.baseUrl}/api/v1/ontology/versions/publish`, {
      method: 'POST',
      headers: curatorTokenHeader(TEST_ADMIN_TOKEN),
      body: JSON.stringify({ actor_role: 'public' }),
    });
    assert.equal(first.res.ok, true);
    const second = await jsonFetch(`${server.baseUrl}/api/v1/ontology/versions/publish`, {
      method: 'POST',
      headers: curatorTokenHeader(TEST_ADMIN_TOKEN),
      body: JSON.stringify({}),
    });
    assert.equal(second.res.ok, true);
    assert.equal(second.body.idempotent, true);
    assert.equal(second.body.content_hash, first.body.content_hash);
  });
});
