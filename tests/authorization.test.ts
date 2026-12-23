import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { jsonFetch, sha256Hex, startTestServer, type StartedServer } from './helpers.ts';

const ROLES = ['super_admin', 'coordinator', 'official_media', 'field_reporter', 'center_admin'] as const;
type Role = (typeof ROLES)[number];

const tokenFor = (role: Role) => `authz-test-token-${role}`;
const CURATOR_TOKENS = ROLES.map((role) => `${role}:${sha256Hex(tokenFor(role))}`).join(',');

type Body = Record<string, unknown>;

function jsonHeaders(role?: Role): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(role ? { Authorization: `Bearer ${tokenFor(role)}` } : {}),
  };
}

const EDITORIAL: Role[] = ['super_admin', 'official_media'];
const GOVERNANCE: Role[] = ['super_admin', 'coordinator', 'official_media'];
const PLATFORM: Role[] = ['super_admin', 'coordinator'];
const CURATORS: Role[] = ['super_admin', 'coordinator', 'official_media', 'field_reporter'];

/** Every route targets a missing record or an incomplete body: an authorized caller gets 404/422, never 401/403. */
const PROTECTED_ROUTES: Array<{ method: string; path: string; allowed: Role[]; body?: Body }> = [
  { method: 'PATCH', path: '/api/v1/sources/no-existe/review', allowed: GOVERNANCE, body: { action: 'approve', reason: 'Motivo de prueba' } },
  { method: 'PATCH', path: '/api/v1/emergencies/no-existe/status', allowed: EDITORIAL, body: { status: 'cerrada' } },
  { method: 'PATCH', path: '/api/v1/factcheck/no-existe/review', allowed: EDITORIAL, body: { verdict: 'falso_manipulado', explanation: 'Explicación de prueba' } },
  { method: 'POST', path: '/api/v1/intelligence/rss-sources', allowed: EDITORIAL },
  { method: 'DELETE', path: '/api/v1/intelligence/rss-sources/no-existe', allowed: EDITORIAL },
  { method: 'PATCH', path: '/api/v1/volunteers/activities/no-existe/verify', allowed: [...GOVERNANCE, 'center_admin'], body: { status: 'verificado' } },
  { method: 'PATCH', path: '/api/v1/governance/entities/no-existe/status', allowed: GOVERNANCE, body: { status: 'verificado' } },
  { method: 'POST', path: '/api/v1/governance/entities/no-existe/assign-manager', allowed: GOVERNANCE, body: { manager_label: 'Gestor de prueba' } },
  { method: 'PATCH', path: '/api/v1/infrastructure/no-existe', allowed: [...GOVERNANCE, 'center_admin'], body: { status: 'cerrado' } },
  { method: 'POST', path: '/api/v2/reunification/claims/no-existe/review', allowed: EDITORIAL, body: { decision: 'reject' } },
  { method: 'POST', path: '/api/v2/reunification/cases/no-existe/moderate', allowed: EDITORIAL, body: { decision: 'archive' } },
  { method: 'POST', path: '/api/v2/reunification/matches/no-existe/review', allowed: EDITORIAL, body: { decision: 'dismiss' } },
  { method: 'POST', path: '/api/v1/paquidermus/apps', allowed: PLATFORM },
  { method: 'POST', path: '/api/v1/paquidermus/apps/no-existe/rotate', allowed: PLATFORM },
  { method: 'POST', path: '/api/v1/paquidermus/apps/no-existe/revoke', allowed: PLATFORM },
  { method: 'POST', path: '/api/v1/ucan/issue', allowed: CURATORS },
  { method: 'POST', path: '/api/v1/ucan/revoke', allowed: CURATORS },
  { method: 'POST', path: '/api/v1/redir/branded-domain', allowed: CURATORS },
  { method: 'POST', path: '/api/v1/federated/custody/create', allowed: [...ROLES] },
];

/** A token nobody granted: its author signs full permissions for itself and addresses them to the node. */
function selfSignedToken(author: { did: string; private_seed_b64url_once: string }, audience: string): string {
  const seed = Buffer.from(author.private_seed_b64url_once, 'base64url');
  const key = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const now = Math.floor(Date.now() / 1000);
  // Keys in alphabetical order: the server signs and checks canonical JSON.
  const payload = JSON.stringify({
    att: [{ can: '*', with: 'ayudaec:*' }],
    aud: audience,
    exp: now + 3600,
    iss: author.did,
    nbf: now,
    nnc: 'nfabricado01',
    v: 'ucan1',
  });
  const signed = `ucan1.${Buffer.from(payload).toString('base64url')}`;
  return `${signed}.${crypto.sign(null, Buffer.from(signed), key).toString('base64url')}`;
}

/** One server per suite keeps each one under the per-IP rate limit. */
function useServer() {
  let server: StartedServer;

  before(async () => {
    server = await startTestServer({ CURATOR_TOKENS });
  });

  after(async () => {
    await server?.stop();
  });

  return (method: string, path: string, body?: Body, headers = jsonHeaders()) =>
    jsonFetch(`${server.baseUrl}${path}`, {
      method,
      headers,
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
    });
}

describe('rutas protegidas: credencial y rol', { timeout: 60000 }, () => {
  const call = useServer();

  for (const route of PROTECTED_ROUTES) {
    const label = `${route.method} ${route.path}`;

    it(`${label}: rechaza a quien solo declara super_admin`, async () => {
      const { res } = await call(route.method, `${route.path}?actor_role=super_admin`, {
        ...route.body,
        actor_role: 'super_admin',
      });
      assert.equal(res.status, 401);
    });

    it(`${label}: aplica el rol de la credencial, no el declarado`, async () => {
      for (const role of ROLES) {
        const allowed = route.allowed.includes(role);
        const declared = allowed ? 'public' : 'super_admin';
        const { res } = await call(route.method, route.path, { ...route.body, actor_role: declared }, jsonHeaders(role));
        if (allowed) assert.ok([404, 422].includes(res.status), `${role} debía pasar y recibió ${res.status}`);
        else assert.equal(res.status, 403, `${role} no debía pasar`);
      }
    });
  }

});

describe('un rol declarado no cambia datos ni registros', { timeout: 60000 }, () => {
  const call = useServer();

  it('la cookie de sesión de curador también autoriza', async () => {
    const login = await call('POST', '/api/v1/auth/curator-session', { token: tokenFor('official_media') });
    const cookie = String(login.res.headers.get('set-cookie')).split(';')[0];
    const { res } = await call('PATCH', '/api/v1/emergencies/no-existe/status', { status: 'cerrada' }, {
      ...jsonHeaders(),
      Cookie: cookie,
    });
    assert.equal(res.status, 404);
  });

  it('un gestor de centro abre sesión pero no puede curar reportes', async () => {
    const login = await call('POST', '/api/v1/auth/curator-session', { token: tokenFor('center_admin') });
    assert.equal(login.body.role, 'center_admin');
    const cookie = String(login.res.headers.get('set-cookie')).split(';')[0];
    const me = await call('GET', '/api/v1/auth/me', undefined, { Cookie: cookie });
    assert.equal(me.body.role, 'center_admin');
    const { res } = await call('POST', '/api/v1/intake/no-existe/action', { action: 'approve' }, jsonHeaders('center_admin'));
    assert.equal(res.status, 403);
  });

  it('un caso de Fase 2 no cambia con un rol falso y registra el rol real', async () => {
    const moderator = jsonHeaders('official_media');
    const readCase = async () => {
      const { body } = await call('GET', '/api/v2/reunification/cases', undefined, moderator);
      return (body.cases as Array<{ id: string; status: string }>).find((c) => c.id === 'reu-p-1001');
    };
    const original = await readCase();
    await call('POST', '/api/v2/reunification/cases/reu-p-1001/moderate', { decision: 'archive', actor_role: 'super_admin' });
    assert.deepEqual(await readCase(), original);

    const real = await call(
      'POST',
      '/api/v2/reunification/cases/reu-p-1001/moderate',
      { decision: 'archive', actor_role: 'super_admin' },
      moderator
    );
    assert.equal(real.res.status, 200);
    const { body } = await call('GET', '/api/v2/reunification/cases', undefined, moderator);
    const [latest] = body.audit_logs as Array<{ actor_role: string }>;
    assert.equal(latest.actor_role, 'official_media');
  });

  it('una verificación de rumores solo se publica con credencial editorial', async () => {
    const claim = {
      headline: 'Rumor de prueba sobre una represa',
      claim_summary: 'Un audio afirma que la represa colapsó esta mañana.',
      media_kind: 'texto',
      verdict: 'falso_manipulado',
      explanation: 'La entidad responsable lo desmintió.',
      actor_role: 'super_admin',
    };
    const forged = await call('POST', '/api/v1/factcheck', claim);
    assert.equal(forged.res.status, 201);
    assert.equal((forged.body.item as Body).published_at, null);

    const real = await call('POST', '/api/v1/factcheck', { ...claim, claim_summary: 'Otro audio con la misma afirmación falsa.' }, jsonHeaders('official_media'));
    assert.notEqual((real.body.item as Body).published_at, null);
    assert.equal((real.body.item as Body).reviewed_by_role, 'official_media');
  });

  it('una emergencia solo se valida con credencial editorial', async () => {
    const emergency = {
      title: 'Emergencia de prueba por inundación',
      category: 'inundaciones',
      alert_level: 'roja',
      provinces: ['Manabí'],
      issuing_org: 'Entidad de prueba',
      summary: 'Descripción de prueba suficientemente larga.',
      source_url: 'https://1.1.1.1/aviso',
      validate_now: true,
      actor_role: 'super_admin',
    };
    const forged = await call('POST', '/api/v1/emergencies', emergency);
    assert.equal(forged.res.status, 201);
    assert.equal((forged.body.emergency as Body).status, 'pendiente_validacion');
    assert.equal((forged.body.emergency as Body).submitted_by_role, 'public');

    const real = await call('POST', '/api/v1/emergencies', emergency, jsonHeaders('official_media'));
    assert.equal((real.body.emergency as Body).status, 'activa_verificada');
  });

  it('una fuente nueva queda en cuarentena si el rol es solo declarado', async () => {
    const source = {
      title: 'Fuente de prueba',
      issuer_name: 'Emisor de prueba',
      province: 'Loja',
      requested_tier: 1,
      actor_role: 'super_admin',
    };
    const forged = await call('POST', '/api/v1/sources', { ...source, address_summary: 'Calle Falsa 123 y Avenida Uno' });
    assert.equal((forged.body.source as Body).verification_status, 'cuarentena_no_verificada');
    assert.equal((forged.body.source as Body).submitted_by_role, 'public');

    const real = await call('POST', '/api/v1/sources', { ...source, address_summary: 'Parque Central, bloque norte, piso 2' }, jsonHeaders('coordinator'));
    assert.equal((real.body.source as Body).verification_status, 'verificada');
    assert.equal((real.body.source as Body).verified_by_role, 'coordinator');
  });

  it('nadie lee, responde ni bloquea conversaciones ajenas declarando un rol', async () => {
    const identity = async (name: string, doc: string) => {
      const { body } = await call('POST', '/api/v1/identity/session', { full_name: name, id_document: doc });
      return { 'Content-Type': 'application/json', Authorization: `Bearer ${body.token}` };
    };
    const owner = await identity('Persona Uno', '0000000001');
    const stranger = await identity('Persona Dos', '0000000002');
    const created = await call('POST', '/api/v1/messages/threads', {
      target_slug: 'centro-prueba',
      subject: 'Consulta privada',
      message: 'Mensaje privado de prueba.',
    }, owner);
    const threadId = (created.body.thread as { id: string }).id;
    const list = '/api/v1/messages/threads?target_slug=centro-prueba';
    const forged = { actor_role: 'super_admin' };

    assert.equal((await call('GET', `${list}&actor_role=super_admin`)).res.status, 401);
    assert.equal((await call('GET', `${list}&actor_role=super_admin`, undefined, stranger)).body.count, 0);
    assert.equal((await call('POST', `/api/v1/messages/threads/${threadId}/reply`, { ...forged, message: 'Intruso' }, stranger)).res.status, 403);
    assert.equal((await call('PATCH', `/api/v1/messages/threads/${threadId}/flag`, { ...forged, status: 'bloqueado' }, stranger)).res.status, 403);

    // A moderator may hold a messaging identity too: that one travels in Authorization.
    const moderator = { ...stranger, 'X-Curator-Token': tokenFor('coordinator') };
    assert.equal((await call('GET', list, undefined, moderator)).body.count, 1);
    assert.equal((await call('GET', list, undefined, owner)).body.count, 1);
  });

  it('un nodo federado no puede declarar más permiso que el de su credencial', async () => {
    const sync = async (id: string, headers: Record<string, string>, declared = 'super_admin') => {
      const { body } = await call('POST', '/api/v1/federated/deltas/sync', {
        event: {
          event_id: `ev-${id}`,
          idempotency_key: `authz-${id}`,
          origin_node_id: 'nodo-prueba',
          origin_layer: 'cpanel_subnode',
          entity_type: 'identity',
          entity_id: `persona-${id}`,
          next_state: 'verified',
          actor_role: declared,
          human_signed: true,
        },
      }, headers);
      return (body.results as Array<{ outcome: string }>)[0].outcome;
    };
    assert.equal(await sync('anonimo', jsonHeaders()), 'rejected_rbac');
    assert.equal(await sync('reportero', jsonHeaders('field_reporter')), 'rejected_rbac');
    assert.equal(await sync('coordinador', jsonHeaders('coordinator')), 'applied');
    // A coordinator node relaying a reporter's event must not upgrade it.
    assert.equal(await sync('relevo', jsonHeaders('coordinator'), 'reporter'), 'rejected_rbac');
  });

  it('un nodo sin credencial no puede marcar una entrega como revocada', async () => {
    const revoke = async (id: string, headers: Record<string, string>) => {
      const { body } = await call('POST', '/api/v1/federated/deltas/sync', {
        event: {
          event_id: `ev-rev-${id}`,
          idempotency_key: `authz-rev-${id}`,
          origin_node_id: 'nodo-prueba',
          origin_layer: 'edge_radio',
          entity_type: 'custody_lot',
          entity_id: `LOT-${id}`,
          next_state: 'revoked',
          actor_role: 'coordinator',
        },
      }, headers);
      return (body.results as Array<{ outcome: string }>)[0].outcome;
    };
    assert.equal(await revoke('A', jsonHeaders()), 'rejected_rbac');
    assert.equal(await revoke('B', jsonHeaders('center_admin')), 'rejected_rbac');
    assert.equal(await revoke('C', jsonHeaders('coordinator')), 'applied');
  });

  it('un lote en custodia no se mueve ni se revoca con un rol falso', async () => {
    const created = await call('POST', '/api/v1/federated/custody/create', {
      cargo_summary: 'Agua de prueba',
      origin_center: 'Centro A',
      destination_center: 'Centro B',
      actor_role: 'super_admin',
    }, jsonHeaders('center_admin'));
    const lot = created.body.lot as { lot_id: string; receipts: Array<{ actor_role: string }> };
    assert.equal(lot.receipts[0].actor_role, 'center_admin');

    const revoke = { next_status: 'revoked', actor_role: 'super_admin' };
    const path = `/api/v1/federated/custody/${lot.lot_id}/transition`;
    assert.equal((await call('POST', path, revoke)).res.status, 401);
    assert.equal((await call('POST', path, { next_status: 'packed', actor_role: 'super_admin' })).res.status, 401);
    assert.equal((await call('POST', path, revoke, jsonHeaders('center_admin'))).res.status, 403);
    assert.equal((await call('POST', path, revoke, jsonHeaders('coordinator'))).res.status, 200);
  });

  it('la auditoría de entidades muestra el rol real aunque el cliente envíe otra etiqueta', async () => {
    const created = await call('POST', '/api/v1/governance/entities', {
      name: 'Entidad de prueba',
      sector: 'ong',
      ruc_or_id: '0000000000001',
      province: 'Loja',
      address_line: 'Calle de prueba 123',
      representative_name: 'Representante Prueba',
      private_contact: 'prueba@example.org',
    });
    const entity = created.body.entity as { id: string };
    const reviewed = await call(
      'PATCH',
      `/api/v1/governance/entities/${entity.id}/status`,
      { status: 'en_revision', actor_role: 'super_admin', actor_label: 'Rol super_admin' },
      jsonHeaders('coordinator')
    );
    assert.equal(reviewed.res.status, 200);
    const { body: audit } = await call('GET', '/api/v1/audit?limit=60');
    const entry = (audit.entries as Array<{ action: string; actor_role: string; actor_label: string }>).find(
      (e) => e.actor_role === 'coordinator'
    );
    assert.equal(entry?.actor_label, 'Rol coordinator');
  });

  it('una donación no cambia con un rol falso y la auditoría registra la credencial real', async () => {
    const { body: directory } = await call('GET', '/api/public/centers');
    const [center] = directory.centers as Array<{ slug: string }>;
    const created = await call('POST', '/api/v1/donations', {
      donor_name: 'Donante de prueba',
      donor_contact: 'prueba@example.org',
      item_description: 'Agua embotellada',
      quantity: '10 cajas',
      target_center_slug: center.slug,
    });
    const folio = (created.body.donation as { folio: string }).folio;
    const forged = await call('PATCH', `/api/v1/donations/${folio}/status`, { status: 'en_transito', actor_role: 'super_admin' });
    assert.equal(forged.res.status, 401);
    const updated = await call(
      'PATCH',
      `/api/v1/donations/${folio}/status`,
      { status: 'en_transito', actor_role: 'public' },
      jsonHeaders('center_admin')
    );
    assert.equal(updated.res.status, 200);
    const { body: audit } = await call('GET', `/api/v1/audit?target_id=${folio}`);
    const entry = (audit.entries as Array<{ action: string; actor_role: string }>).find((e) => e.action === 'donation.status_en_transito');
    assert.equal(entry?.actor_role, 'center_admin');

    const link = await call('POST', '/api/v1/redir/custom-link', {
      kind: 'center',
      target_key: 'centro-authz-prueba',
      canonical_path: '/#centro-authz-prueba',
      actor_role: 'super_admin',
    });
    assert.equal((link.body.short_link as Body).created_by_role, 'public');
  });

  it('delegar con un token padre válido sigue funcionando sin credencial', async () => {
    const { body: principal } = await call('POST', '/api/v1/ucan/principal', { label: 'Nodo de prueba' });
    const capability = { resource_with: 'ayudaec:lot:LOT-101', ability_can: 'package/track' };
    const root = await call('POST', '/api/v1/ucan/issue', { ...capability, audience_did: principal.did }, jsonHeaders('coordinator'));
    assert.equal(root.res.status, 201);
    const delegated = await call('POST', '/api/v1/ucan/issue', {
      ...capability,
      parent_token: root.body.token,
      issuer_private_seed_b64url: principal.private_seed_b64url_once,
    });
    assert.equal(delegated.res.status, 201);
  });
});

describe('accesos que no dependen de mentir sobre el rol', { timeout: 60000 }, () => {
  const call = useServer();

  async function identity(name: string, doc: string) {
    const { body } = await call('POST', '/api/v1/identity/session', { full_name: name, id_document: doc });
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${body.token}` };
  }

  async function openThread(owner: Record<string, string>) {
    const { body } = await call('POST', '/api/v1/messages/threads', {
      target_slug: 'centro-prueba',
      subject: 'Consulta privada',
      message: 'Mensaje privado de prueba.',
    }, owner);
    return body.thread as { id: string; folio: string };
  }

  async function sendDelta(event: Body, headers = jsonHeaders()) {
    const { body } = await call('POST', '/api/v1/federated/deltas/sync', {
      event: { event_id: `ev-${event.idempotency_key}`, origin_node_id: 'nodo-prueba', origin_layer: 'edge_radio', ...event },
    }, headers);
    return (body.results as Array<{ outcome: string }>)[0].outcome;
  }

  it('denunciar una conversación ajena no la devuelve ni la modifica', async () => {
    const owner = await identity('Persona Uno', '0000000001');
    const stranger = await identity('Persona Dos', '0000000002');
    const thread = await openThread(owner);
    const flag = await call('PATCH', `/api/v1/messages/threads/${thread.folio}/flag`, { status: 'denunciado' }, stranger);
    assert.equal(flag.res.status, 404);
    assert.equal(flag.body.thread, undefined);
    const own = await call('PATCH', `/api/v1/messages/threads/${thread.folio}/flag`, { status: 'denunciado' }, owner);
    assert.equal(own.res.status, 200);
  });

  it('quien abrió una conversación bloqueada no puede desbloquearla', async () => {
    const owner = await identity('Persona Tres', '0000000003');
    const thread = await openThread(owner);
    const path = `/api/v1/messages/threads/${thread.id}`;
    await call('PATCH', `${path}/flag`, { status: 'bloqueado' }, jsonHeaders('coordinator'));
    assert.equal((await call('PATCH', `${path}/flag`, { status: 'denunciado' }, owner)).res.status, 403);
    assert.equal((await call('POST', `${path}/reply`, { message: 'Sigo aquí' }, owner)).res.status, 403);
  });

  it('la auditoría registra como moderador a quien modera aunque también tenga identidad de mensajería', async () => {
    const owner = await identity('Persona Cuatro', '0000000004');
    const thread = await openThread(owner);
    const moderator = { ...(await identity('Persona Cinco', '0000000005')), 'X-Curator-Token': tokenFor('coordinator') };
    await call('POST', `/api/v1/messages/threads/${thread.id}/reply`, { message: 'Respuesta del equipo' }, moderator);
    await call('PATCH', `/api/v1/messages/threads/${thread.id}/flag`, { status: 'bloqueado' }, moderator);
    const { body } = await call('GET', `/api/v1/audit?target_id=${thread.folio}`);
    const roleOf = (action: string) =>
      (body.entries as Array<{ action: string; actor_role: string }>).find((e) => e.action === action)?.actor_role;
    assert.equal(roleOf('message.replied'), 'coordinator');
    assert.equal(roleOf('message.thread_bloqueado'), 'coordinator');
  });

  it('una entrega rechazada por falta de credencial se puede reenviar con ella', async () => {
    const delivery = {
      idempotency_key: 'reintento-1',
      entity_type: 'custody_lot',
      entity_id: 'LOT-REINTENTO',
      next_state: 'delivered_verified',
      actor_role: 'center_admin',
    };
    assert.equal(await sendDelta(delivery), 'rejected_rbac');
    assert.equal(await sendDelta(delivery, jsonHeaders('center_admin')), 'applied');
    assert.equal(await sendDelta(delivery, jsonHeaders('center_admin')), 'duplicate_ignored');
  });

  it('un nodo sin credencial no puede cerrar para siempre ningún registro', async () => {
    const close = (key: string, entityType: string, nextState: string) =>
      sendDelta({ idempotency_key: key, entity_type: entityType, entity_id: key, next_state: nextState });
    assert.equal(await close('cierre-centro', 'center', 'custody_closed'), 'rejected_rbac');
    assert.equal(await close('cierre-espacio', 'custody_lot', 'delivered_verified '), 'rejected_rbac');
    assert.equal(await close('aviso-normal', 'incident', 'reportado'), 'applied');
  });

  it('el nodo no firma permisos a partir de un token padre fabricado', async () => {
    const { body: status } = await call('GET', '/api/v1/ucan/node');
    const nodeDid = (status.node as { did: string }).did;
    const { body: attacker } = await call('POST', '/api/v1/ucan/principal', { label: 'Atacante' });
    const forgedParent = selfSignedToken(attacker as { did: string; private_seed_b64url_once: string }, nodeDid);
    const check = await call('POST', '/api/v1/ucan/verify', { token: forgedParent });
    assert.equal(check.body.valid, true, 'el token fabricado debe estar bien firmado para que la prueba valga');
    const signed = await call('POST', '/api/v1/ucan/issue', {
      resource_with: 'ayudaec:*',
      ability_can: '*',
      parent_token: forgedParent,
    });
    assert.equal(signed.res.status, 401);
  });

  it('delegar desde un token que emitió el propio nodo sigue funcionando sin credencial', async () => {
    const capability = { resource_with: 'ayudaec:lot:LOT-102', ability_can: 'package/track' };
    const { body: parent } = await call('POST', '/api/v1/ucan/issue', capability, jsonHeaders('coordinator'));
    const { res } = await call('POST', '/api/v1/ucan/issue', { ...capability, parent_token: parent.token });
    assert.equal(res.status, 201);
  });
});
