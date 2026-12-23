import crypto from 'node:crypto';
import { getLopdpHmacKey } from './securitySecrets.ts';

export type EntityApprovalStatus =
  | 'pendiente'
  | 'en_revision'
  | 'verificado'
  | 'rechazado'
  | 'suspendido';

export type GovernanceSector = 'publico' | 'privado' | 'ong' | 'ciudadano';

export interface ImmutableAuditEntry {
  readonly seq: number;
  readonly id: string;
  readonly timestamp: string;
  readonly actor_role: string;
  readonly actor_label: string;
  readonly ip_masked: string;
  readonly user_agent: string;
  readonly action: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly note: string;
  readonly prev_hash: string;
  readonly entry_hash: string;
}

export interface EntityDocumentEvidence {
  doc_type: 'ruc' | 'nombramiento' | 'acta_constitucion' | 'carta_aval' | 'cedula_gestor' | 'otro';
  file_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
}

interface InternalEntityApplication {
  id: string;
  code: string;
  idempotency_key: string | null;
  name: string;
  sector: GovernanceSector;
  ruc_or_id_hash: string;
  ruc_masked: string;
  province: string;
  canton: string;
  address_line: string;
  latitude: number | null;
  longitude: number | null;
  representative_name: string;
  private_contact_enc: string;
  documents: EntityDocumentEvidence[];
  status: EntityApprovalStatus;
  assigned_manager_code: string | null;
  assigned_manager_label: string | null;
  review_note: string | null;
  reviewed_by_role: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicEntityApplication {
  id: string;
  code: string;
  name: string;
  sector: GovernanceSector;
  ruc_masked: string;
  province: string;
  canton: string;
  address_line: string;
  latitude: number | null;
  longitude: number | null;
  representative_display: string;
  documents: EntityDocumentEvidence[];
  status: EntityApprovalStatus;
  assigned_manager_code: string | null;
  assigned_manager_label: string | null;
  review_note: string | null;
  reviewed_by_role: string | null;
  created_at: string;
  updated_at: string;
}

export const ENTITY_STATUS_LABELS: Record<EntityApprovalStatus, string> = {
  pendiente: 'Pendiente',
  en_revision: 'En revisión',
  verificado: 'Verificado',
  rechazado: 'Rechazado',
  suspendido: 'Suspendido',
};

const VALID_TRANSITIONS: Record<EntityApprovalStatus, EntityApprovalStatus[]> = {
  pendiente: ['en_revision', 'verificado', 'rechazado'],
  en_revision: ['verificado', 'rechazado', 'suspendido'],
  verificado: ['suspendido'],
  rechazado: ['en_revision'],
  suspendido: ['en_revision', 'verificado'],
};

const ENC_KEY = crypto.createHash('sha256').update(getLopdpHmacKey()).digest();

function encryptPrivateContact(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function maskIp(raw: string | undefined): string {
  if (!raw) return 'desconocida';
  const clean = raw.split(',')[0].trim();
  if (clean.includes('.')) {
    const parts = clean.split('.');
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.x`;
  }
  if (clean.includes(':')) {
    return `${clean.split(':').slice(0, 3).join(':')}:…`;
  }
  return 'local';
}

function maskIdDoc(raw: string): string {
  const digits = raw.replace(/[^0-9A-Za-z]/g, '');
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, digits.length - 4))}${digits.slice(-4)}`;
}

function toShortDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Responsable';
  if (parts.length === 1) return parts[0].slice(0, 28);
  return `${parts[0].slice(0, 20)} ${parts[1][0].toUpperCase()}.`;
}

// ---------------------------------------------------------------------------
// Append-only, hash-chained immutable audit log
// ---------------------------------------------------------------------------
const auditLog: ImmutableAuditEntry[] = [];

export function appendAuditLog(input: {
  actor_role: string;
  actor_label: string;
  ip?: string;
  user_agent?: string;
  action: string;
  target_type: string;
  target_id: string;
  note: string;
}): ImmutableAuditEntry {
  const seq = auditLog.length + 1;
  const prevHash = auditLog.length === 0 ? 'GENESIS' : auditLog[auditLog.length - 1].entry_hash;
  const timestamp = new Date().toISOString();
  const safeNote = input.note.trim().slice(0, 280);
  const safeUa = (input.user_agent || 'web').trim().slice(0, 120);
  const ipMasked = maskIp(input.ip);

  const canonical = JSON.stringify({
    seq,
    timestamp,
    actor_role: input.actor_role,
    actor_label: input.actor_label,
    ip_masked: ipMasked,
    action: input.action,
    target_type: input.target_type,
    target_id: input.target_id,
    note: safeNote,
    prev_hash: prevHash,
  });
  const entryHash = crypto.createHash('sha256').update(canonical).digest('hex');

  const frozen = Object.freeze<ImmutableAuditEntry>({
    seq,
    id: `AUD-${String(seq).padStart(5, '0')}`,
    timestamp,
    actor_role: input.actor_role.slice(0, 40),
    actor_label: input.actor_label.slice(0, 80),
    ip_masked: ipMasked,
    user_agent: safeUa,
    action: input.action.slice(0, 60),
    target_type: input.target_type.slice(0, 40),
    target_id: input.target_id.slice(0, 64),
    note: safeNote,
    prev_hash: prevHash,
    entry_hash: entryHash,
  });

  auditLog.push(frozen);
  return frozen;
}

export function listAuditLogs(filters?: { target_id?: string; limit?: number }): ImmutableAuditEntry[] {
  const target = (filters?.target_id || '').trim();
  const limit = Math.max(1, Math.min(200, filters?.limit ?? 80));
  const items = target ? auditLog.filter((e) => e.target_id === target) : auditLog;
  return [...items].reverse().slice(0, limit);
}

export function verifyAuditChain(): { valid: boolean; total: number; head_hash: string } {
  let prev = 'GENESIS';
  for (const entry of auditLog) {
    if (entry.prev_hash !== prev) {
      return { valid: false, total: auditLog.length, head_hash: entry.entry_hash };
    }
    const canonical = JSON.stringify({
      seq: entry.seq,
      timestamp: entry.timestamp,
      actor_role: entry.actor_role,
      actor_label: entry.actor_label,
      ip_masked: entry.ip_masked,
      action: entry.action,
      target_type: entry.target_type,
      target_id: entry.target_id,
      note: entry.note,
      prev_hash: entry.prev_hash,
    });
    const recomputed = crypto.createHash('sha256').update(canonical).digest('hex');
    if (recomputed !== entry.entry_hash) {
      return { valid: false, total: auditLog.length, head_hash: entry.entry_hash };
    }
    prev = entry.entry_hash;
  }
  return { valid: true, total: auditLog.length, head_hash: prev };
}

// ---------------------------------------------------------------------------
// Entity / Center Manager Registry (starts clean, zero fabricated entities)
// ---------------------------------------------------------------------------
const entityAppsStore: InternalEntityApplication[] = [];

function toPublicApp(app: InternalEntityApplication): PublicEntityApplication {
  return {
    id: app.id,
    code: app.code,
    name: app.name,
    sector: app.sector,
    ruc_masked: app.ruc_masked,
    province: app.province,
    canton: app.canton,
    address_line: app.address_line,
    latitude: app.latitude,
    longitude: app.longitude,
    representative_display: toShortDisplayName(app.representative_name),
    documents: app.documents,
    status: app.status,
    assigned_manager_code: app.assigned_manager_code,
    assigned_manager_label: app.assigned_manager_label,
    review_note: app.review_note,
    reviewed_by_role: app.reviewed_by_role,
    created_at: app.created_at,
    updated_at: app.updated_at,
  };
}

export function listPublicEntityApplications(status?: string): PublicEntityApplication[] {
  const clean = (status || '').trim();
  const rows = clean ? entityAppsStore.filter((a) => a.status === clean) : entityAppsStore;
  return rows.map(toPublicApp);
}

export function registerEntityApplication(input: {
  name: string;
  sector: GovernanceSector;
  ruc_or_id: string;
  province: string;
  canton: string;
  address_line: string;
  latitude?: number | null;
  longitude?: number | null;
  representative_name: string;
  private_contact: string;
  documents: EntityDocumentEvidence[];
  idempotency_key?: string | null;
  ip?: string;
  user_agent?: string;
}): { application: PublicEntityApplication; deduplicated: boolean } {
  const key = input.idempotency_key?.trim() || null;
  if (key) {
    const existing = entityAppsStore.find((a) => a.idempotency_key === key);
    if (existing) return { application: toPublicApp(existing), deduplicated: true };
  }

  const now = new Date().toISOString();
  const code = `ENT-EC-${new Date().getFullYear()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const cleanDocs = input.documents
    .filter((d) => d && d.file_name && /^[a-f0-9]{16,64}$/i.test(d.sha256))
    .slice(0, 6)
    .map((d) => ({
      doc_type: d.doc_type,
      file_name: d.file_name.trim().slice(0, 120),
      mime_type: d.mime_type.trim().slice(0, 80),
      size_bytes: Math.max(0, Math.min(25_000_000, Math.floor(d.size_bytes || 0))),
      sha256: d.sha256.toLowerCase(),
    }));

  const record: InternalEntityApplication = {
    id: `ent_${crypto.randomBytes(6).toString('hex')}`,
    code,
    idempotency_key: key,
    name: input.name.trim().slice(0, 140),
    sector: input.sector,
    ruc_or_id_hash: crypto.createHash('sha256').update(input.ruc_or_id.trim()).digest('hex'),
    ruc_masked: maskIdDoc(input.ruc_or_id),
    province: input.province.trim().slice(0, 80),
    canton: input.canton.trim().slice(0, 80),
    address_line: input.address_line.trim().slice(0, 180),
    latitude: typeof input.latitude === 'number' && Number.isFinite(input.latitude) ? input.latitude : null,
    longitude: typeof input.longitude === 'number' && Number.isFinite(input.longitude) ? input.longitude : null,
    representative_name: input.representative_name.trim().slice(0, 120),
    private_contact_enc: encryptPrivateContact(input.private_contact.trim()),
    documents: cleanDocs,
    status: 'pendiente',
    assigned_manager_code: null,
    assigned_manager_label: null,
    review_note: null,
    reviewed_by_role: null,
    created_at: now,
    updated_at: now,
  };

  entityAppsStore.unshift(record);
  appendAuditLog({
    actor_role: 'applicant',
    actor_label: toShortDisplayName(record.representative_name),
    ip: input.ip,
    user_agent: input.user_agent,
    action: 'entity.registered',
    target_type: 'entity',
    target_id: record.code,
    note: `Solicitud creada (${record.sector}, ${cleanDocs.length} doc(s) con hash SHA-256).`,
  });

  return { application: toPublicApp(record), deduplicated: false };
}

export function transitionEntityStatus(input: {
  id: string;
  next_status: EntityApprovalStatus;
  actor_role: string;
  actor_label: string;
  note?: string;
  ip?: string;
  user_agent?: string;
}): { application?: PublicEntityApplication; error?: string; statusCode?: number } {
  const app = entityAppsStore.find((a) => a.id === input.id || a.code === input.id);
  if (!app) return { error: 'Solicitud de entidad no encontrada.', statusCode: 404 };
  const allowed = VALID_TRANSITIONS[app.status] || [];
  if (!allowed.includes(input.next_status)) {
    return {
      error: `Transición no válida desde "${app.status}" hacia "${input.next_status}".`,
      statusCode: 422,
    };
  }

  const prev = app.status;
  app.status = input.next_status;
  app.reviewed_by_role = input.actor_role;
  app.review_note = input.note?.trim().slice(0, 240) || null;
  app.updated_at = new Date().toISOString();

  appendAuditLog({
    actor_role: input.actor_role,
    actor_label: input.actor_label,
    ip: input.ip,
    user_agent: input.user_agent,
    action: `entity.status_${input.next_status}`,
    target_type: 'entity',
    target_id: app.code,
    note: `${prev} -> ${input.next_status}. ${app.review_note || ''}`.trim(),
  });

  return { application: toPublicApp(app) };
}

export function assignEntityManager(input: {
  id: string;
  manager_label: string;
  actor_role: string;
  actor_label: string;
  ip?: string;
  user_agent?: string;
}): { application?: PublicEntityApplication; error?: string; statusCode?: number } {
  const app = entityAppsStore.find((a) => a.id === input.id || a.code === input.id);
  if (!app) return { error: 'Entidad no encontrada.', statusCode: 404 };
  if (app.status !== 'verificado') {
    return {
      error: 'Solo se puede asignar un Gestor de Centro a una entidad en estado "Verificado".',
      statusCode: 422,
    };
  }

  const managerCode = `GES-EC-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  app.assigned_manager_code = managerCode;
  app.assigned_manager_label = toShortDisplayName(input.manager_label);
  app.updated_at = new Date().toISOString();

  appendAuditLog({
    actor_role: input.actor_role,
    actor_label: input.actor_label,
    ip: input.ip,
    user_agent: input.user_agent,
    action: 'entity.manager_assigned',
    target_type: 'entity',
    target_id: app.code,
    note: `Asignado Gestor de Centro ${managerCode} (${app.assigned_manager_label}).`,
  });

  return { application: toPublicApp(app) };
}
