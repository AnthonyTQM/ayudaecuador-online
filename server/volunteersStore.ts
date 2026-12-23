import crypto from 'node:crypto';
import { listSources } from './sourcesStore.ts';
import { getReceiptSigningKey } from './securitySecrets.ts';

export type VolunteerSkill =
  | 'logistica'
  | 'primeros_auxilios'
  | 'rescate'
  | 'transporte'
  | 'soporte_ti'
  | 'comunicacion'
  | 'verificacion'
  | 'veterinaria'
  | 'salud_mental'
  | 'cocina_albergue';

export type VolunteerAvailability = 'inmediata' | 'fines_de_semana' | 'turnos_nocturnos' | 'remoto';

export type ActivityCategory =
  | 'entrega_insumos'
  | 'registro_centro'
  | 'apoyo_medico'
  | 'rescate_apoyo'
  | 'verificacion_campo'
  | 'soporte_tecnico'
  | 'traslado'
  | 'tarea_equipo_voluntario'
  | 'otro';

export type ActivitySyncStatus = 'pendiente_verificacion' | 'verificado' | 'rechazado';

export type WorkerKind = 'humano_en_sitio' | 'movil_pwa' | 'pc_cliente' | 'bot_verificado';

export interface VolunteerRecordInternal {
  id: string;
  code: string;
  idempotency_key: string | null;
  full_name: string;
  public_display_name: string;
  province: string;
  canton: string;
  skills: VolunteerSkill[];
  availability: VolunteerAvailability;
  organization: string;
  private_contact: string;
  registered_at: string;
  offline_created_at: string | null;
}

export interface PublicVolunteerProfile {
  id: string;
  code: string;
  display_name: string;
  province: string;
  canton: string;
  skills: VolunteerSkill[];
  availability: VolunteerAvailability;
  organization: string;
  registered_at: string;
  verified_hours: number;
  activities_count: number;
}

/**
 * Signed, hash-chained attribution record inspired by Sealbound sealed receipts.
 * Guarantees who registered an activity first, from what device kind, and detects
 * tampering or duplicate credit claims across mobile and volunteer PC clients.
 */
export interface VolunteerActivityRecord {
  id: string;
  folio: string;
  chain_index: number;
  idempotency_key: string | null;
  volunteer_code: string;
  volunteer_display_name: string;
  worker_kind: WorkerKind;
  worker_device_id: string | null;
  province: string;
  center_slug: string | null;
  category: ActivityCategory;
  summary: string;
  hours: number;
  status: ActivitySyncStatus;
  evidence_sha256: string | null;
  content_fingerprint: string;
  possible_duplicate_of_folio: string | null;
  prev_receipt_hash: string;
  receipt_hash: string;
  receipt_hmac: string;
  source_mode: 'online' | 'offline_sync';
  client_created_at: string;
  synced_at: string;
  verified_by_role: string | null;
  verified_note: string | null;
}

export interface WorkerMicroTask {
  task_id: string;
  kind: 'verificar_fuente_cuarentena' | 'extraer_texto_publico' | 'detectar_duplicado' | 'validar_horarios';
  title: string;
  description: string;
  province: string;
  target_ref: string;
  estimated_minutes: number;
  status: 'disponible' | 'asignada' | 'enviada_revision';
  claimed_by_code: string | null;
  claimed_at: string | null;
  submitted_folio: string | null;
  result_sha256: string | null;
}

export const VOLUNTEER_SKILLS: Array<{ id: VolunteerSkill; label: string }> = [
  { id: 'logistica', label: 'Logística y acopio' },
  { id: 'primeros_auxilios', label: 'Primeros auxilios' },
  { id: 'rescate', label: 'Rescate y campo' },
  { id: 'transporte', label: 'Transporte / 4x4' },
  { id: 'soporte_ti', label: 'Soporte técnico / datos' },
  { id: 'comunicacion', label: 'Radio / comunicación' },
  { id: 'verificacion', label: 'Verificación de fuentes' },
  { id: 'veterinaria', label: 'Atención veterinaria' },
  { id: 'salud_mental', label: 'Acompañamiento psicosocial' },
  { id: 'cocina_albergue', label: 'Cocina y albergues' },
];

export const ACTIVITY_CATEGORIES: Array<{ id: ActivityCategory; label: string }> = [
  { id: 'entrega_insumos', label: 'Entrega de insumos' },
  { id: 'registro_centro', label: 'Actualización de centro' },
  { id: 'apoyo_medico', label: 'Apoyo médico / triaje' },
  { id: 'rescate_apoyo', label: 'Apoyo a brigada de rescate' },
  { id: 'verificacion_campo', label: 'Verificación en terreno' },
  { id: 'soporte_tecnico', label: 'Soporte TI / mapas / RSS' },
  { id: 'tarea_equipo_voluntario', label: 'Aporte con PC o móvil (verificación)' },
  { id: 'traslado', label: 'Traslado de carga' },
  { id: 'otro', label: 'Otra actividad' },
];

const VALID_SKILLS = new Set<VolunteerSkill>(VOLUNTEER_SKILLS.map((s) => s.id));
const VALID_AVAIL = new Set<VolunteerAvailability>([
  'inmediata',
  'fines_de_semana',
  'turnos_nocturnos',
  'remoto',
]);
const VALID_ACT_CATS = new Set<ActivityCategory>(ACTIVITY_CATEGORIES.map((c) => c.id));
const VALID_WORKER_KINDS = new Set<WorkerKind>([
  'humano_en_sitio',
  'movil_pwa',
  'pc_cliente',
  'bot_verificado',
]);

// Firma solo del servidor. Producción exige RECEIPT_SIGNING_KEY fuerte; fuera de producción usa un fallback explícito.
const RECEIPT_SIGNING_KEY = getReceiptSigningKey();
const GENESIS_HASH = '0'.repeat(64);

// Intentionally starts clean with zero invented volunteers or fake activity logs.
const volunteersStore: VolunteerRecordInternal[] = [];
const activitiesStore: VolunteerActivityRecord[] = [];
const workerTasksState = new Map<
  string,
  {
    status: WorkerMicroTask['status'];
    claimed_by_code: string | null;
    claimed_at: string | null;
    submitted_folio: string | null;
    result_sha256: string | null;
  }
>();

function toPublicDisplayName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Voluntario';
  if (parts.length === 1) return parts[0].slice(0, 32);
  return `${parts[0].slice(0, 24)} ${parts[1][0].toUpperCase()}.`;
}

function normalizeDeviceId(raw?: string | null): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 48);
  return clean.length >= 4 ? clean : null;
}

function computeContentFingerprint(input: {
  province: string;
  center_slug: string | null;
  category: ActivityCategory;
  summary: string;
}): string {
  const normSummary = input.summary
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const payload = `${input.province.toLowerCase()}|${(input.center_slug || '').toLowerCase()}|${input.category}|${normSummary}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 24);
}

function computeReceiptHashes(input: {
  chain_index: number;
  folio: string;
  volunteer_code: string;
  worker_kind: WorkerKind;
  worker_device_id: string | null;
  province: string;
  center_slug: string | null;
  category: ActivityCategory;
  summary: string;
  hours: number;
  evidence_sha256: string | null;
  content_fingerprint: string;
  client_created_at: string;
  synced_at: string;
  prev_receipt_hash: string;
}): { receipt_hash: string; receipt_hmac: string } {
  const canonical = [
    input.chain_index,
    input.folio,
    input.volunteer_code,
    input.worker_kind,
    input.worker_device_id || 'none',
    input.province,
    input.center_slug || 'none',
    input.category,
    input.hours.toFixed(2),
    input.evidence_sha256 || 'none',
    input.content_fingerprint,
    input.client_created_at,
    input.synced_at,
    input.prev_receipt_hash,
    input.summary,
  ].join('|');

  const receipt_hash = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  const receipt_hmac = crypto
    .createHmac('sha256', RECEIPT_SIGNING_KEY)
    .update(receipt_hash, 'utf8')
    .digest('hex');
  return { receipt_hash, receipt_hmac };
}

export function isValidAvailability(raw: unknown): raw is VolunteerAvailability {
  return VALID_AVAIL.has(String(raw || '') as VolunteerAvailability);
}

export function isValidActivityCategory(raw: unknown): raw is ActivityCategory {
  return VALID_ACT_CATS.has(String(raw || '') as ActivityCategory);
}

export function isValidWorkerKind(raw: unknown): raw is WorkerKind {
  return VALID_WORKER_KINDS.has(String(raw || '') as WorkerKind);
}

export function registerVolunteer(input: {
  full_name: string;
  province: string;
  canton: string;
  skills: string[];
  availability: VolunteerAvailability;
  organization: string;
  private_contact: string;
  idempotency_key?: string | null;
  offline_created_at?: string | null;
}): { volunteer: PublicVolunteerProfile; deduplicated: boolean } {
  const key = input.idempotency_key?.trim() || null;
  if (key) {
    const existing = volunteersStore.find((v) => v.idempotency_key === key);
    if (existing) {
      return { volunteer: toPublicProfile(existing), deduplicated: true };
    }
  }

  const now = new Date().toISOString();
  const year = new Date().getFullYear();
  const code = `VOL-EC-${year}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const cleanSkills = input.skills
    .map((s) => String(s).trim() as VolunteerSkill)
    .filter((s) => VALID_SKILLS.has(s));

  const record: VolunteerRecordInternal = {
    id: `vol_${crypto.randomBytes(6).toString('hex')}`,
    code,
    idempotency_key: key,
    full_name: input.full_name.trim().slice(0, 120),
    public_display_name: toPublicDisplayName(input.full_name),
    province: input.province.trim().slice(0, 80),
    canton: input.canton.trim().slice(0, 80),
    skills: cleanSkills.length > 0 ? cleanSkills : ['logistica'],
    availability: input.availability,
    organization: input.organization.trim().slice(0, 100) || 'Independiente',
    private_contact: input.private_contact.trim().slice(0, 120),
    registered_at: now,
    offline_created_at: input.offline_created_at?.trim().slice(0, 40) || null,
  };

  volunteersStore.unshift(record);
  return { volunteer: toPublicProfile(record), deduplicated: false };
}

function toPublicProfile(v: VolunteerRecordInternal): PublicVolunteerProfile {
  const ownActs = activitiesStore.filter((a) => a.volunteer_code === v.code);
  const verifiedHours = ownActs
    .filter((a) => a.status === 'verificado')
    .reduce((sum, a) => sum + a.hours, 0);

  return {
    id: v.id,
    code: v.code,
    display_name: v.public_display_name,
    province: v.province,
    canton: v.canton,
    skills: v.skills,
    availability: v.availability,
    organization: v.organization,
    registered_at: v.registered_at,
    verified_hours: Math.round(verifiedHours * 10) / 10,
    activities_count: ownActs.length,
  };
}

export function listPublicVolunteers(filters?: {
  province?: string;
  skill?: string;
}): PublicVolunteerProfile[] {
  const prov = (filters?.province || '').trim().toLowerCase();
  const skill = (filters?.skill || '').trim();
  return volunteersStore
    .filter((v) => {
      if (prov && v.province.toLowerCase() !== prov) return false;
      if (skill && !v.skills.includes(skill as VolunteerSkill)) return false;
      return true;
    })
    .map(toPublicProfile);
}

export function logVolunteerActivity(input: {
  volunteer_code: string;
  volunteer_display_name?: string;
  worker_kind?: WorkerKind;
  worker_device_id?: string | null;
  province: string;
  center_slug?: string | null;
  category: ActivityCategory;
  summary: string;
  hours: number;
  evidence_sha256?: string | null;
  source_mode: 'online' | 'offline_sync';
  idempotency_key?: string | null;
  client_created_at?: string | null;
}): { activity: VolunteerActivityRecord; deduplicated: boolean } {
  const key = input.idempotency_key?.trim() || null;
  if (key) {
    const existing = activitiesStore.find((a) => a.idempotency_key === key);
    if (existing) {
      return { activity: existing, deduplicated: true };
    }
  }

  const matchedVol = volunteersStore.find(
    (v) => v.code.toUpperCase() === input.volunteer_code.trim().toUpperCase()
  );
  const now = new Date().toISOString();
  const year = new Date().getFullYear();
  const folio = `ACT-EC-${year}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const cleanHours = Number.isFinite(input.hours)
    ? Math.max(0.25, Math.min(24, Math.round(input.hours * 4) / 4))
    : 1;

  const cleanHash =
    input.evidence_sha256 && /^[a-f0-9]{16,64}$/i.test(input.evidence_sha256.trim())
      ? input.evidence_sha256.trim().toLowerCase()
      : null;

  const cleanProvince = input.province.trim().slice(0, 80);
  const cleanCenterSlug = input.center_slug?.trim().slice(0, 80) || null;
  const cleanSummary = input.summary.trim().slice(0, 600);
  const cleanWorkerKind: WorkerKind = input.worker_kind && isValidWorkerKind(input.worker_kind)
    ? input.worker_kind
    : input.source_mode === 'offline_sync'
      ? 'movil_pwa'
      : 'humano_en_sitio';
  const cleanDeviceId = normalizeDeviceId(input.worker_device_id);
  const cleanClientCreatedAt = input.client_created_at?.trim().slice(0, 40) || now;
  const cleanVolCode = matchedVol
    ? matchedVol.code
    : input.volunteer_code.trim().toUpperCase().slice(0, 24);

  const fingerprint = computeContentFingerprint({
    province: cleanProvince,
    center_slug: cleanCenterSlug,
    category: input.category,
    summary: cleanSummary,
  });

  // Anti-credit-theft check: flag earliest original author if identical work or evidence is resubmitted
  const earliestMatch = [...activitiesStore]
    .reverse()
    .find(
      (a) =>
        a.content_fingerprint === fingerprint ||
        (cleanHash && a.evidence_sha256 && a.evidence_sha256 === cleanHash)
    );

  const latest = activitiesStore[0];
  const chainIndex = latest ? latest.chain_index + 1 : 1;
  const prevHash = latest ? latest.receipt_hash : GENESIS_HASH;

  const { receipt_hash, receipt_hmac } = computeReceiptHashes({
    chain_index: chainIndex,
    folio,
    volunteer_code: cleanVolCode,
    worker_kind: cleanWorkerKind,
    worker_device_id: cleanDeviceId,
    province: cleanProvince,
    center_slug: cleanCenterSlug,
    category: input.category,
    summary: cleanSummary,
    hours: cleanHours,
    evidence_sha256: cleanHash,
    content_fingerprint: fingerprint,
    client_created_at: cleanClientCreatedAt,
    synced_at: now,
    prev_receipt_hash: prevHash,
  });

  const record: VolunteerActivityRecord = {
    id: `act_${crypto.randomBytes(6).toString('hex')}`,
    folio,
    chain_index: chainIndex,
    idempotency_key: key,
    volunteer_code: cleanVolCode,
    volunteer_display_name: matchedVol
      ? matchedVol.public_display_name
      : toPublicDisplayName(input.volunteer_display_name || 'Voluntario'),
    worker_kind: cleanWorkerKind,
    worker_device_id: cleanDeviceId,
    province: cleanProvince,
    center_slug: cleanCenterSlug,
    category: input.category,
    summary: cleanSummary,
    hours: cleanHours,
    status: 'pendiente_verificacion',
    evidence_sha256: cleanHash,
    content_fingerprint: fingerprint,
    possible_duplicate_of_folio: earliestMatch?.folio || null,
    prev_receipt_hash: prevHash,
    receipt_hash,
    receipt_hmac,
    source_mode: input.source_mode,
    client_created_at: cleanClientCreatedAt,
    synced_at: now,
    verified_by_role: null,
    verified_note: null,
  };

  activitiesStore.unshift(record);
  return { activity: record, deduplicated: false };
}

export function listPublicActivities(filters?: {
  province?: string;
  status?: string;
  volunteer_code?: string;
}): VolunteerActivityRecord[] {
  const prov = (filters?.province || '').trim().toLowerCase();
  const status = (filters?.status || '').trim();
  const vCode = (filters?.volunteer_code || '').trim().toUpperCase();

  return activitiesStore.filter((a) => {
    if (prov && a.province.toLowerCase() !== prov) return false;
    if (status && a.status !== status) return false;
    if (vCode && a.volunteer_code.toUpperCase() !== vCode) return false;
    return true;
  });
}

export function getActivityReceipt(folioOrId: string): {
  activity: VolunteerActivityRecord;
  chain_verified: boolean;
  hmac_verified: boolean;
  attribution_notice: string;
} | null {
  const clean = folioOrId.trim().toUpperCase();
  const act = activitiesStore.find(
    (a) => a.folio.toUpperCase() === clean || a.id.toUpperCase() === clean
  );
  if (!act) return null;

  const expected = computeReceiptHashes({
    chain_index: act.chain_index,
    folio: act.folio,
    volunteer_code: act.volunteer_code,
    worker_kind: act.worker_kind,
    worker_device_id: act.worker_device_id,
    province: act.province,
    center_slug: act.center_slug,
    category: act.category,
    summary: act.summary,
    hours: act.hours,
    evidence_sha256: act.evidence_sha256,
    content_fingerprint: act.content_fingerprint,
    client_created_at: act.client_created_at,
    synced_at: act.synced_at,
    prev_receipt_hash: act.prev_receipt_hash,
  });

  const chainVerified = expected.receipt_hash === act.receipt_hash;
  const hmacVerified = crypto.timingSafeEqual(
    Buffer.from(expected.receipt_hmac, 'hex'),
    Buffer.from(act.receipt_hmac, 'hex')
  );

  return {
    activity: act,
    chain_verified: chainVerified,
    hmac_verified: hmacVerified,
    attribution_notice: act.possible_duplicate_of_folio
      ? `Posible duplicado detectado: la autoría original corresponde al folio ${act.possible_duplicate_of_folio}.`
      : `Recibo sellado #${act.chain_index} a nombre de ${act.volunteer_code} (${act.worker_kind}).`,
  };
}

export function verifyActivityChain(): {
  valid: boolean;
  total_records: number;
  broken_at_folio: string | null;
  head_hash: string;
  checked_at: string;
} {
  const chronological = [...activitiesStore].reverse();
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < chronological.length; i += 1) {
    const act = chronological[i];
    if (act.chain_index !== i + 1 || act.prev_receipt_hash !== prevHash) {
      return {
        valid: false,
        total_records: chronological.length,
        broken_at_folio: act.folio,
        head_hash: prevHash,
        checked_at: new Date().toISOString(),
      };
    }
    const expected = computeReceiptHashes({
      chain_index: act.chain_index,
      folio: act.folio,
      volunteer_code: act.volunteer_code,
      worker_kind: act.worker_kind,
      worker_device_id: act.worker_device_id,
      province: act.province,
      center_slug: act.center_slug,
      category: act.category,
      summary: act.summary,
      hours: act.hours,
      evidence_sha256: act.evidence_sha256,
      content_fingerprint: act.content_fingerprint,
      client_created_at: act.client_created_at,
      synced_at: act.synced_at,
      prev_receipt_hash: act.prev_receipt_hash,
    });
    if (expected.receipt_hash !== act.receipt_hash || expected.receipt_hmac !== act.receipt_hmac) {
      return {
        valid: false,
        total_records: chronological.length,
        broken_at_folio: act.folio,
        head_hash: prevHash,
        checked_at: new Date().toISOString(),
      };
    }
    prevHash = act.receipt_hash;
  }

  return {
    valid: true,
    total_records: chronological.length,
    broken_at_folio: null,
    head_hash: prevHash,
    checked_at: new Date().toISOString(),
  };
}

export function verifyVolunteerActivity(
  id: string,
  status: 'verificado' | 'rechazado',
  actorRole: string,
  note?: string
): VolunteerActivityRecord | null {
  const act = activitiesStore.find((a) => a.id === id);
  if (!act) return null;
  act.status = status;
  act.verified_by_role = actorRole;
  act.verified_note = note?.trim().slice(0, 240) || null;
  return act;
}

export function getVolunteerSummaryStats(): {
  total_volunteers: number;
  total_activities: number;
  verified_hours: number;
  provinces_covered: number;
  flagged_duplicates: number;
  chain_head_hash: string;
} {
  const verifiedHours = activitiesStore
    .filter((a) => a.status === 'verificado')
    .reduce((sum, a) => sum + a.hours, 0);
  const provinces = new Set(volunteersStore.map((v) => v.province));
  const flaggedDuplicates = activitiesStore.filter((a) => Boolean(a.possible_duplicate_of_folio)).length;
  return {
    total_volunteers: volunteersStore.length,
    total_activities: activitiesStore.length,
    verified_hours: Math.round(verifiedHours * 10) / 10,
    provinces_covered: provinces.size,
    flagged_duplicates: flaggedDuplicates,
    chain_head_hash: activitiesStore[0]?.receipt_hash || GENESIS_HASH,
  };
}

/**
 * Generates real micro-tasks from quarantined sources (never fabricated)
 * so volunteer PCs and mobile PWA clients can contribute verification compute.
 */
export function listWorkerTasks(): WorkerMicroTask[] {
  const quarantined = listSources({ status: 'cuarentena_no_verificada' }).slice(0, 6);
  const duplicates = listSources({ status: 'duplicado_posible' }).slice(0, 2);

  const tasks: WorkerMicroTask[] = [];

  for (const s of quarantined) {
    const taskId = `TASK-SRC-${s.code}`;
    const state = workerTasksState.get(taskId);
    tasks.push({
      task_id: taskId,
      kind: s.priority_flag === 'critica_salud_vial' ? 'verificar_fuente_cuarentena' : 'extraer_texto_publico',
      title: `Contrastar fuente: ${s.title}`,
      description: `Revisa si existe enlace oficial .gob.ec, horario o dirección verificable para "${s.issuer_name}". No publica automáticamente: pasa a revisión editorial.`,
      province: s.province,
      target_ref: s.code,
      estimated_minutes: 3,
      status: state?.status || 'disponible',
      claimed_by_code: state?.claimed_by_code || null,
      claimed_at: state?.claimed_at || null,
      submitted_folio: state?.submitted_folio || null,
      result_sha256: state?.result_sha256 || null,
    });
  }

  for (const d of duplicates) {
    const taskId = `TASK-DUP-${d.code}`;
    const state = workerTasksState.get(taskId);
    tasks.push({
      task_id: taskId,
      kind: 'detectar_duplicado',
      title: `Confirmar duplicado: ${d.code}`,
      description: `Compara ${d.code} contra ${d.duplicate_of_code || 'otras fuentes de la misma provincia'} y documenta si se trata del mismo punto de acopio.`,
      province: d.province,
      target_ref: d.code,
      estimated_minutes: 2,
      status: state?.status || 'disponible',
      claimed_by_code: state?.claimed_by_code || null,
      claimed_at: state?.claimed_at || null,
      submitted_folio: state?.submitted_folio || null,
      result_sha256: state?.result_sha256 || null,
    });
  }

  return tasks;
}

export function claimWorkerTask(taskId: string, volunteerCode: string): WorkerMicroTask | null {
  const tasks = listWorkerTasks();
  const task = tasks.find((t) => t.task_id === taskId);
  if (!task) return null;

  const cleanCode = volunteerCode.trim().toUpperCase().slice(0, 24);
  if (!cleanCode) return null;

  workerTasksState.set(taskId, {
    status: 'asignada',
    claimed_by_code: cleanCode,
    claimed_at: new Date().toISOString(),
    submitted_folio: task.submitted_folio,
    result_sha256: task.result_sha256,
  });

  return listWorkerTasks().find((t) => t.task_id === taskId) || null;
}

export function submitWorkerTaskResult(input: {
  task_id: string;
  volunteer_code: string;
  worker_kind: WorkerKind;
  worker_device_id?: string | null;
  finding_summary: string;
  evidence_url?: string | null;
  evidence_sha256?: string | null;
  idempotency_key?: string | null;
}): { task: WorkerMicroTask; activity: VolunteerActivityRecord; deduplicated: boolean } | null {
  const task = listWorkerTasks().find((t) => t.task_id === input.task_id);
  if (!task) return null;

  const computedHash =
    input.evidence_sha256 && /^[a-f0-9]{16,64}$/i.test(input.evidence_sha256.trim())
      ? input.evidence_sha256.trim().toLowerCase()
      : crypto
          .createHash('sha256')
          .update(`${task.task_id}|${input.finding_summary}|${input.evidence_url || ''}`, 'utf8')
          .digest('hex');

  const summaryPrefix = `[${task.task_id}] `;
  const fullSummary = `${summaryPrefix}${input.finding_summary.trim()}${
    input.evidence_url ? ` (ref: ${input.evidence_url.trim().slice(0, 180)})` : ''
  }`;

  const { activity, deduplicated } = logVolunteerActivity({
    volunteer_code: input.volunteer_code,
    worker_kind: input.worker_kind,
    worker_device_id: input.worker_device_id,
    province: task.province,
    center_slug: null,
    category: 'tarea_equipo_voluntario',
    summary: fullSummary,
    hours: Math.max(0.25, task.estimated_minutes / 60),
    evidence_sha256: computedHash,
    source_mode: 'online',
    idempotency_key: input.idempotency_key || `worker-${task.task_id}-${input.volunteer_code.toUpperCase()}`,
  });

  workerTasksState.set(task.task_id, {
    status: 'enviada_revision',
    claimed_by_code: input.volunteer_code.trim().toUpperCase().slice(0, 24),
    claimed_at: task.claimed_at || new Date().toISOString(),
    submitted_folio: activity.folio,
    result_sha256: computedHash,
  });

  return {
    task: listWorkerTasks().find((t) => t.task_id === task.task_id) || task,
    activity,
    deduplicated,
  };
}
