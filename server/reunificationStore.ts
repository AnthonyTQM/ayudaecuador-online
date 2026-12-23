import crypto from 'node:crypto';
import type {
  AffinityBand,
  ClaimStatus,
  MatchHumanStatus,
  PhotoPublicMode,
  PublicClaimRecord,
  PublicReunificationCase,
  ReunificationAuditEntry,
  ReunificationDirection,
  ReunificationKind,
  ReunificationMatchCandidate,
  ReunificationStatus,
  ReunificationSummary,
} from '../src/types/reunification.ts';

interface EncryptedField {
  iv: string;
  tag: string;
  ciphertext: string;
}

interface InternalReunificationRecord {
  id: string;
  case_code: string;
  subject_kind: ReunificationKind;
  direction: ReunificationDirection;
  is_minor: boolean;
  public_display_name: string;
  full_name_enc: EncryptedField;
  approximate_age: string;
  species_or_profile: string;
  physical_description: string;
  distinctive_marks: string;
  clothing_or_collar: string;
  province: string;
  canton: string;
  last_seen_zone: string;
  last_seen_at: string;
  reporter_name_enc: EncryptedField;
  reporter_contact_enc: EncryptedField;
  reporter_ip_hmac: string;
  private_verification_secret_enc: EncryptedField | null;
  photo_public_mode: PhotoPublicMode;
  photo_data_url: string | null;
  photo_mime_type: string | null;
  photo_base64: string | null;
  exif_stripped: boolean;
  lopdp_consent_version: string;
  guardian_authorization: boolean;
  status: ReunificationStatus;
  review_note: string | null;
  reviewed_by_role: string | null;
  expires_at: string;
  created_at: string;
  is_synthetic_demo: boolean;
}

interface InternalClaimRecord {
  id: string;
  claim_code: string;
  case_id: string;
  case_code: string;
  case_display_name: string;
  subject_kind: ReunificationKind;
  is_minor: boolean;
  relationship_type: string;
  claimant_name_enc: EncryptedField;
  claimant_contact_enc: EncryptedField;
  proof_description_enc: EncryptedField;
  claimant_ip_hmac: string;
  in_person_id_agreed: boolean;
  status: ClaimStatus;
  reviewer_role: string | null;
  reviewer_note: string | null;
  created_at: string;
}

const CONTACT_KEY_MATERIAL =
  process.env.PHASE2_CONTACT_KEY?.trim() ||
  process.env.LOPDP_HMAC_KEY?.trim() ||
  crypto.randomBytes(32).toString('hex');

const PHASE2_AES_KEY = crypto.createHash('sha256').update(CONTACT_KEY_MATERIAL).digest();
const PHASE2_RETENTION_DAYS = Number(process.env.PHASE2_RETENTION_DAYS) > 0
  ? Math.min(Number(process.env.PHASE2_RETENTION_DAYS), 180)
  : 60;

function encryptPrivateField(plainText: string): EncryptedField {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', PHASE2_AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    ciphertext: encrypted.toString('hex'),
  };
}

export function maskMinorName(fullName: string): string {
  const parts = fullName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  if (parts.length === 0) return 'Menor (iniciales protegidas)';
  return `${parts.map((p) => `${p[0].toUpperCase()}.`).join(' ')} (menor protegido)`;
}

export function validateSafeImageDataUrl(rawUrl: string): {
  valid: boolean;
  mime_type?: string;
  base64?: string;
  reason?: string;
} {
  if (!rawUrl.startsWith('data:image/')) {
    return { valid: false, reason: 'Solo se admiten imágenes codificadas válidas (JPEG, PNG o WebP).' };
  }
  const match = rawUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return { valid: false, reason: 'Formato de imagen no permitido. Usa JPEG, PNG o WebP.' };
  }
  const mime = match[1];
  const base64 = match[2];
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length < 32 || buffer.length > 2_500_000) {
    return { valid: false, reason: 'La imagen debe pesar entre 32 bytes y 2.5 MB.' };
  }

  // Verify magic bytes match declared MIME
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng =
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47;
  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if ((mime === 'image/jpeg' && !isJpeg) || (mime === 'image/png' && !isPng) || (mime === 'image/webp' && !isWebp)) {
    return { valid: false, reason: 'La firma binaria de la imagen no coincide con el tipo declarado.' };
  }

  return { valid: true, mime_type: mime, base64 };
}

function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

function seedDemoRecords(): InternalReunificationRecord[] {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

  return [
    {
      id: 'reu-p-1001',
      case_code: 'REU-P-2026-0001',
      subject_kind: 'person',
      direction: 'missing',
      is_minor: false,
      public_display_name: 'Carlos M. (caso demo)',
      full_name_enc: encryptPrivateField('Carlos Mendoza (Demo sintético)'),
      approximate_age: '68 años',
      species_or_profile: 'Adulto mayor',
      physical_description: 'Cabello entrecano corto, tez trigueña, estatura aproximada 1.65 m, usa gafas de marco metálico.',
      distinctive_marks: 'Cicatriz pequeña en la ceja derecha; necesita medicación para presión arterial.',
      clothing_or_collar: 'Camisa celeste de manga corta, pantalón gris y gorra azul marina.',
      province: 'Manabí',
      canton: 'Portoviejo',
      last_seen_zone: 'Terminal Terrestre / Av. Reales Tamarindos',
      last_seen_at: hoursAgo(18),
      reporter_name_enc: encryptPrivateField('Familiar demo'),
      reporter_contact_enc: encryptPrivateField('protegido-demo-no-real'),
      reporter_ip_hmac: crypto.createHash('sha256').update('demo-1').digest('hex'),
      private_verification_secret_enc: encryptPrivateField('Ejemplo protegido: marca de nacimiento en hombro y medicamento exacto.'),
      photo_public_mode: 'blurred_pending',
      photo_data_url: null,
      photo_mime_type: null,
      photo_base64: null,
      exif_stripped: true,
      lopdp_consent_version: 'lopdp-ec-2026.1',
      guardian_authorization: false,
      status: 'active',
      review_note: 'Caso sintético de prueba validado para demostración de Fase 2.',
      reviewed_by_role: 'super_admin',
      expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
      created_at: hoursAgo(16),
      is_synthetic_demo: true,
    },
    {
      id: 'reu-p-1002',
      case_code: 'REU-P-2026-0002',
      subject_kind: 'person',
      direction: 'found',
      is_minor: false,
      public_display_name: 'Adulto mayor en albergue norte (demo)',
      full_name_enc: encryptPrivateField('No identificado (Demo)'),
      approximate_age: '65–72 años',
      species_or_profile: 'Adulto mayor',
      physical_description: 'Hombre de contextura media, cabello canoso corto, usa lentes de aro fino, desorientado pero estable.',
      distinctive_marks: 'Pequeña marca sobre la ceja derecha; menciona vivir en Portoviejo.',
      clothing_or_collar: 'Camisa azul clara manga corta y pantalón plomo.',
      province: 'Manabí',
      canton: 'Portoviejo',
      last_seen_zone: 'Albergue temporal sector El Florón',
      last_seen_at: hoursAgo(9),
      reporter_name_enc: encryptPrivateField('Coordinador demo'),
      reporter_contact_enc: encryptPrivateField('protegido-demo-no-real'),
      reporter_ip_hmac: crypto.createHash('sha256').update('demo-2').digest('hex'),
      private_verification_secret_enc: encryptPrivateField('Ejemplo protegido: nombre de familiar mencionado al llegar al albergue.'),
      photo_public_mode: 'blurred_pending',
      photo_data_url: null,
      photo_mime_type: null,
      photo_base64: null,
      exif_stripped: true,
      lopdp_consent_version: 'lopdp-ec-2026.1',
      guardian_authorization: false,
      status: 'active',
      review_note: 'Registrado por punto de acogida de prueba. Pendiente verificación familiar.',
      reviewed_by_role: 'official_media',
      expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
      created_at: hoursAgo(8),
      is_synthetic_demo: true,
    },
    {
      id: 'reu-p-1003',
      case_code: 'REU-P-2026-0003',
      subject_kind: 'person',
      direction: 'missing',
      is_minor: true,
      public_display_name: 'M. L. R. (menor protegido)',
      full_name_enc: encryptPrivateField('Menor Demo Protegido'),
      approximate_age: '9 años',
      species_or_profile: 'Menor de edad',
      physical_description: 'Cabello negro lacio, estatura aproximada 1.30 m, mochila escolar amarilla.',
      distinctive_marks: 'Señas reservadas en expediente privado LOPDP para verificación de tutor.',
      clothing_or_collar: 'Camiseta verde y tenis blancos.',
      province: 'Esmeraldas',
      canton: 'Atacames',
      last_seen_zone: 'Zona urbana Atacames (ubicación exacta reservada)',
      last_seen_at: hoursAgo(12),
      reporter_name_enc: encryptPrivateField('Representante legal demo'),
      reporter_contact_enc: encryptPrivateField('protegido-demo-no-real'),
      reporter_ip_hmac: crypto.createHash('sha256').update('demo-3').digest('hex'),
      private_verification_secret_enc: encryptPrivateField('Ejemplo protegido: verificación presencial obligatoria con tutor y DINAPEN.'),
      photo_public_mode: 'hidden_minor',
      photo_data_url: null,
      photo_mime_type: null,
      photo_base64: null,
      exif_stripped: true,
      lopdp_consent_version: 'lopdp-ec-2026.1',
      guardian_authorization: true,
      status: 'pending_review',
      review_note: 'Requiere validación de representante / autoridad DINAPEN antes de activar alerta pública.',
      reviewed_by_role: null,
      expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
      created_at: hoursAgo(11),
      is_synthetic_demo: true,
    },
    {
      id: 'reu-m-2001',
      case_code: 'REU-M-2026-0001',
      subject_kind: 'pet',
      direction: 'missing',
      is_minor: false,
      public_display_name: 'Canela (demo)',
      full_name_enc: encryptPrivateField('Canela'),
      approximate_age: '3 años',
      species_or_profile: 'Perra mestiza mediana',
      physical_description: 'Pelaje color caramelo claro, orejas caídas, pecho blanco y cola curva.',
      distinctive_marks: 'Mancha blanca en forma de media luna en la pata delantera izquierda.',
      clothing_or_collar: 'Collar rojo de tela con placa circular dorada sin número legible.',
      province: 'Guayas',
      canton: 'Durán',
      last_seen_zone: 'Sector Primavera 2, cerca de parque lineal',
      last_seen_at: hoursAgo(22),
      reporter_name_enc: encryptPrivateField('Propietario demo'),
      reporter_contact_enc: encryptPrivateField('protegido-demo-no-real'),
      reporter_ip_hmac: crypto.createHash('sha256').update('demo-4').digest('hex'),
      private_verification_secret_enc: encryptPrivateField('Ejemplo protegido: microchip o cartilla veterinaria.'),
      photo_public_mode: 'visible',
      photo_data_url: null,
      photo_mime_type: null,
      photo_base64: null,
      exif_stripped: true,
      lopdp_consent_version: 'lopdp-ec-2026.1',
      guardian_authorization: false,
      status: 'active',
      review_note: 'Publicado para demostración de búsqueda inteligente de mascotas.',
      reviewed_by_role: 'official_media',
      expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
      created_at: hoursAgo(21),
      is_synthetic_demo: true,
    },
    {
      id: 'reu-m-2002',
      case_code: 'REU-M-2026-0002',
      subject_kind: 'pet',
      direction: 'found',
      is_minor: false,
      public_display_name: 'Perra caramelo rescatada (demo)',
      full_name_enc: encryptPrivateField('Mascota rescatada demo'),
      approximate_age: '2–4 años',
      species_or_profile: 'Perra mestiza mediana',
      physical_description: 'Hembra dócil de color canela/dorado claro con pecho blanco y orejas caídas.',
      distinctive_marks: 'Marca blanca en pata delantera izquierda; asustada pero sin lesiones.',
      clothing_or_collar: 'Lleva collar rojo gastado con arnés suelto.',
      province: 'Guayas',
      canton: 'Guayaquil',
      last_seen_zone: 'Refugio temporal puente de la Unidad Nacional',
      last_seen_at: hoursAgo(7),
      reporter_name_enc: encryptPrivateField('Rescatista demo'),
      reporter_contact_enc: encryptPrivateField('protegido-demo-no-real'),
      reporter_ip_hmac: crypto.createHash('sha256').update('demo-5').digest('hex'),
      private_verification_secret_enc: encryptPrivateField('Ejemplo protegido: seña oculta en abdomen y reacción al nombre real.'),
      photo_public_mode: 'visible',
      photo_data_url: null,
      photo_mime_type: null,
      photo_base64: null,
      exif_stripped: true,
      lopdp_consent_version: 'lopdp-ec-2026.1',
      guardian_authorization: false,
      status: 'active',
      review_note: 'En resguardo temporal veterinario.',
      reviewed_by_role: 'official_media',
      expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
      created_at: hoursAgo(6),
      is_synthetic_demo: true,
    },
    {
      id: 'reu-m-2003',
      case_code: 'REU-M-2026-0003',
      subject_kind: 'pet',
      direction: 'found',
      is_minor: false,
      public_display_name: 'Michi atigrado gris (demo)',
      full_name_enc: encryptPrivateField('Gato atigrado demo'),
      approximate_age: '1 año',
      species_or_profile: 'Gato doméstico atigrado',
      physical_description: 'Gato macho gris con rayas negras, ojos verdes y puntas de patas blancas.',
      distinctive_marks: 'Pequeña muesca en la oreja izquierda.',
      clothing_or_collar: 'Sin collar.',
      province: 'Pichincha',
      canton: 'Quito',
      last_seen_zone: 'Sector Carapungo, refugio comunitario',
      last_seen_at: hoursAgo(4),
      reporter_name_enc: encryptPrivateField('Voluntaria demo'),
      reporter_contact_enc: encryptPrivateField('protegido-demo-no-real'),
      reporter_ip_hmac: crypto.createHash('sha256').update('demo-6').digest('hex'),
      private_verification_secret_enc: encryptPrivateField('Ejemplo protegido: detalle veterinario o foto previa con el dueño.'),
      photo_public_mode: 'visible',
      photo_data_url: null,
      photo_mime_type: null,
      photo_base64: null,
      exif_stripped: true,
      lopdp_consent_version: 'lopdp-ec-2026.1',
      guardian_authorization: false,
      status: 'pending_review',
      review_note: null,
      reviewed_by_role: null,
      expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
      created_at: hoursAgo(3),
      is_synthetic_demo: true,
    },
  ];
}

const records: InternalReunificationRecord[] = seedDemoRecords();
const matches: ReunificationMatchCandidate[] = [];
const claims: InternalClaimRecord[] = [];
const auditLogs: ReunificationAuditEntry[] = [
  {
    id: 'aud-init-1',
    case_code: null,
    actor_role: 'system',
    action: 'reunification_privacy_boot',
    details_sanitized: 'Servicio de reunificación iniciado con registros de demostración y datos sensibles protegidos.',
    created_at: new Date().toISOString(),
  },
];

let personSeq = 4;
let petSeq = 4;
let claimSeq = 1;

export function toPublicCase(rec: InternalReunificationRecord): PublicReunificationCase {
  // Never expose photo preview for hidden_minor unless authorized outside public feed
  const safePhotoUrl = rec.photo_public_mode === 'hidden_minor' ? null : rec.photo_data_url;

  return {
    id: rec.id,
    case_code: rec.case_code,
    subject_kind: rec.subject_kind,
    direction: rec.direction,
    is_minor: rec.is_minor,
    public_display_name: rec.public_display_name,
    approximate_age: rec.approximate_age,
    species_or_profile: rec.species_or_profile,
    physical_description: rec.physical_description,
    distinctive_marks: rec.distinctive_marks,
    clothing_or_collar: rec.clothing_or_collar,
    province: rec.province,
    canton: rec.canton,
    last_seen_zone: rec.last_seen_zone,
    last_seen_at: rec.last_seen_at,
    photo_public_mode: rec.photo_public_mode,
    photo_preview_url: safePhotoUrl,
    exif_stripped: rec.exif_stripped,
    has_encrypted_contact: true,
    has_private_verification_detail: Boolean(rec.private_verification_secret_enc),
    status: rec.status,
    review_note: rec.review_note,
    reviewed_by_role: rec.reviewed_by_role,
    expires_at: rec.expires_at,
    created_at: rec.created_at,
    is_synthetic_demo: rec.is_synthetic_demo,
  };
}

const VISITOR_STATUSES = new Set<ReunificationStatus>(['active', 'potential_match']);

function isVisitorVisible(rec: InternalReunificationRecord): boolean {
  return VISITOR_STATUSES.has(rec.status);
}

/** «Ana María Pérez López» → «Ana P.»: ayuda a reconocer sin facilitar suplantaciones. */
function shortName(name: string): string {
  const [first, ...rest] = name.replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
  const last = rest.length > 2 ? rest[rest.length - 2] : rest[rest.length - 1];
  return last ? `${first} ${last[0].toUpperCase()}.` : first || 'Sin nombre';
}

/**
 * Lo único que ve el público: casos ya revisados y activos, sin notas internas,
 * sin fotos pendientes de proteger y con el nombre recortado cuando es una persona real.
 */
export function listVisitorCases(filters: Parameters<typeof listPublicCases>[0]): PublicReunificationCase[] {
  const q = filters.q?.trim().toLowerCase();
  return listPublicCases({ ...filters, q: undefined })
    .filter((item) => VISITOR_STATUSES.has(item.status))
    .map((item) => ({
      ...item,
      public_display_name:
        item.subject_kind === 'person' && !item.is_minor && !item.is_synthetic_demo
          ? shortName(item.public_display_name)
          : item.public_display_name,
      photo_preview_url: item.photo_public_mode === 'visible' ? item.photo_preview_url : null,
      review_note: null,
      reviewed_by_role: null,
    }))
    // Se busca sobre lo ya recortado para no permitir adivinar apellidos probando consultas.
    .filter((item) => !q || [
      item.case_code,
      item.public_display_name,
      item.species_or_profile,
      item.physical_description,
      item.distinctive_marks,
      item.clothing_or_collar,
      item.province,
      item.canton,
      item.last_seen_zone,
    ].join(' ').toLowerCase().includes(q));
}

/** Resumen público calculado solo con casos visibles; no revela cuántos pendientes o reclamos existen. */
export function getVisitorSummary(): ReunificationSummary {
  const visible = records.filter(isVisitorVisible);
  return {
    total_cases: visible.length,
    active_persons: visible.filter((rec) => rec.subject_kind === 'person').length,
    active_pets: visible.filter((rec) => rec.subject_kind === 'pet').length,
    pending_review: 0,
    reunited: 0,
    pending_ai_matches: 0,
    pending_claims: 0,
  };
}

/** Borra los casos cuyo plazo de conservación terminó, junto con reclamos y coincidencias asociados. */
export function purgeExpiredCases(now = Date.now()): number {
  const gone = new Set(records.filter((rec) => Date.parse(rec.expires_at) <= now).map((rec) => rec.id));
  if (gone.size === 0) return 0;
  const drop = <T,>(list: T[], expired: (item: T) => boolean) => {
    for (let i = list.length - 1; i >= 0; i -= 1) if (expired(list[i])) list.splice(i, 1);
  };
  drop(records, (rec) => gone.has(rec.id));
  drop(claims, (claim) => gone.has(claim.case_id));
  drop(matches, (match) => gone.has(match.source_case_id) || gone.has(match.candidate_case_id));
  return gone.size;
}
setInterval(() => purgeExpiredCases(), 3_600_000).unref();

export function getSummary(): ReunificationSummary {
  return {
    total_cases: records.length,
    active_persons: records.filter(
      (r) => r.subject_kind === 'person' && (r.status === 'active' || r.status === 'potential_match')
    ).length,
    active_pets: records.filter(
      (r) => r.subject_kind === 'pet' && (r.status === 'active' || r.status === 'potential_match')
    ).length,
    pending_review: records.filter((r) => r.status === 'pending_review').length,
    reunited: records.filter((r) => r.status === 'reunited').length,
    pending_ai_matches: matches.filter((m) => m.human_status === 'pending_human_review').length,
    pending_claims: claims.filter(
      (c) => c.status === 'pending_verification' || c.status === 'more_proof_needed'
    ).length,
  };
}

export function listPublicCases(filters: {
  kind?: string;
  direction?: string;
  province?: string;
  status?: string;
  q?: string;
}): PublicReunificationCase[] {
  const kind = filters.kind?.trim().toLowerCase();
  const direction = filters.direction?.trim().toLowerCase();
  const province = filters.province?.trim().toLowerCase();
  const status = filters.status?.trim().toLowerCase();
  const q = filters.q?.trim().toLowerCase();

  return records
    .filter((rec) => {
      if (kind && kind !== 'all' && rec.subject_kind !== kind) return false;
      if (direction && direction !== 'all' && rec.direction !== direction) return false;
      if (province && rec.province.toLowerCase() !== province) return false;
      if (status && status !== 'all' && rec.status !== status) return false;
      if (q) {
        const haystack = [
          rec.case_code,
          rec.public_display_name,
          rec.species_or_profile,
          rec.physical_description,
          rec.distinctive_marks,
          rec.clothing_or_collar,
          rec.province,
          rec.canton,
          rec.last_seen_zone,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(toPublicCase);
}

export function getInternalRecordById(id: string): InternalReunificationRecord | undefined {
  return records.find((r) => r.id === id);
}

export function listOppositeActiveCandidates(
  kind: ReunificationKind,
  sourceDirection: ReunificationDirection,
  excludeId?: string
): InternalReunificationRecord[] {
  const targetDirection: ReunificationDirection = sourceDirection === 'missing' ? 'found' : 'missing';
  return records.filter(
    (r) =>
      r.id !== excludeId &&
      r.subject_kind === kind &&
      r.direction === targetDirection &&
      (r.status === 'active' || r.status === 'potential_match')
  );
}

export function addAudit(
  caseCode: string | null,
  actorRole: string,
  action: string,
  detailsSanitized: string
) {
  auditLogs.unshift({
    id: `aud-${crypto.randomBytes(4).toString('hex')}`,
    case_code: caseCode,
    actor_role: actorRole,
    action,
    details_sanitized: detailsSanitized.slice(0, 400),
    created_at: new Date().toISOString(),
  });
  if (auditLogs.length > 80) {
    auditLogs.length = 80;
  }
}

export function listAuditLogs(): ReunificationAuditEntry[] {
  return auditLogs.slice(0, 30);
}

export function createReunificationRecord(input: {
  subject_kind: ReunificationKind;
  direction: ReunificationDirection;
  is_minor: boolean;
  full_name: string;
  approximate_age: string;
  species_or_profile: string;
  physical_description: string;
  distinctive_marks: string;
  clothing_or_collar: string;
  province: string;
  canton: string;
  last_seen_zone: string;
  last_seen_at: string;
  reporter_name: string;
  reporter_contact: string;
  reporter_ip_hmac: string;
  private_verification_detail?: string;
  photo_data_url: string | null;
  photo_mime_type: string | null;
  photo_base64: string | null;
  photo_public_mode: PhotoPublicMode;
  guardian_authorization: boolean;
}): PublicReunificationCase {
  const isPerson = input.subject_kind === 'person';
  const seq = isPerson ? personSeq++ : petSeq++;
  const caseCode = `REU-${isPerson ? 'P' : 'M'}-2026-${String(seq).padStart(4, '0')}`;
  const isMinor = isPerson && input.is_minor;
  const effectivePhotoMode: PhotoPublicMode = isMinor
    ? 'hidden_minor'
    : input.photo_public_mode === 'visible' && !isPerson
    ? 'visible'
    : 'blurred_pending';

  const record: InternalReunificationRecord = {
    id: `reu-${isPerson ? 'p' : 'm'}-${crypto.randomBytes(4).toString('hex')}`,
    case_code: caseCode,
    subject_kind: input.subject_kind,
    direction: input.direction,
    is_minor: isMinor,
    public_display_name: isMinor ? maskMinorName(input.full_name) : input.full_name.slice(0, 100),
    full_name_enc: encryptPrivateField(input.full_name),
    approximate_age: input.approximate_age.slice(0, 40),
    species_or_profile: input.species_or_profile.slice(0, 80),
    physical_description: input.physical_description.slice(0, 1000),
    distinctive_marks: input.distinctive_marks.slice(0, 255),
    clothing_or_collar: input.clothing_or_collar.slice(0, 255),
    province: input.province.slice(0, 80),
    canton: input.canton.slice(0, 80),
    last_seen_zone: input.last_seen_zone.slice(0, 160),
    last_seen_at: input.last_seen_at || new Date().toISOString(),
    reporter_name_enc: encryptPrivateField(input.reporter_name),
    reporter_contact_enc: encryptPrivateField(input.reporter_contact),
    reporter_ip_hmac: input.reporter_ip_hmac,
    private_verification_secret_enc: input.private_verification_detail?.trim()
      ? encryptPrivateField(input.private_verification_detail.trim().slice(0, 500))
      : null,
    photo_public_mode: effectivePhotoMode,
    photo_data_url: input.photo_data_url,
    photo_mime_type: input.photo_mime_type,
    photo_base64: input.photo_base64,
    exif_stripped: true,
    lopdp_consent_version: 'lopdp-ec-2026.1',
    guardian_authorization: isMinor ? input.guardian_authorization : false,
    status: 'pending_review',
    review_note: null,
    reviewed_by_role: null,
    expires_at: addDaysIso(PHASE2_RETENTION_DAYS),
    created_at: new Date().toISOString(),
    is_synthetic_demo: false,
  };

  records.unshift(record);
  addAudit(
    caseCode,
    'reporter',
    'case_submitted_pending_review',
    `Nuevo reporte ${input.subject_kind}/${input.direction} en ${input.province} (contacto cifrado AES-256-GCM${isMinor ? ', menor protegido' : ''}).`
  );

  return toPublicCase(record);
}

export function moderateRecord(
  id: string,
  decision: 'approve' | 'reject' | 'mark_reunited' | 'archive',
  actorRole: string,
  note: string
): PublicReunificationCase | null {
  const rec = records.find((r) => r.id === id);
  if (!rec) return null;

  const statusMap: Record<typeof decision, ReunificationStatus> = {
    approve: 'active',
    reject: 'rejected',
    mark_reunited: 'reunited',
    archive: 'archived',
  };

  rec.status = statusMap[decision];
  rec.reviewed_by_role = actorRole;
  rec.review_note = note.trim().slice(0, 400) || null;

  addAudit(
    rec.case_code,
    actorRole,
    `case_${decision}`,
    `Estado cambiado a ${rec.status}${note ? `: ${note.trim().slice(0, 120)}` : ''}.`
  );

  return toPublicCase(rec);
}

export function upsertAiMatchCandidate(input: {
  source: InternalReunificationRecord;
  candidate: InternalReunificationRecord;
  affinity_band: AffinityBand;
  matching_signals: string[];
  divergences: string[];
  verification_checklist: string[];
  ai_rationale: string;
}): ReunificationMatchCandidate {
  const existing = matches.find(
    (m) => m.source_case_id === input.source.id && m.candidate_case_id === input.candidate.id
  );
  if (existing) {
    existing.affinity_band = input.affinity_band;
    existing.matching_signals = input.matching_signals;
    existing.divergences = input.divergences;
    existing.verification_checklist = input.verification_checklist;
    existing.ai_rationale = input.ai_rationale;
    return existing;
  }

  const created: ReunificationMatchCandidate = {
    id: `mch-${crypto.randomBytes(4).toString('hex')}`,
    source_case_id: input.source.id,
    source_case_code: input.source.case_code,
    source_display_name: input.source.public_display_name,
    candidate_case_id: input.candidate.id,
    candidate_case_code: input.candidate.case_code,
    candidate_display_name: input.candidate.public_display_name,
    candidate_province: input.candidate.province,
    candidate_canton: input.candidate.canton,
    candidate_direction: input.candidate.direction,
    subject_kind: input.source.subject_kind,
    affinity_band: input.affinity_band,
    matching_signals: input.matching_signals.slice(0, 6),
    divergences: input.divergences.slice(0, 6),
    verification_checklist: input.verification_checklist.slice(0, 6),
    ai_rationale: input.ai_rationale.slice(0, 600),
    human_status: 'pending_human_review',
    human_reviewer_role: null,
    human_reviewer_note: null,
    created_at: new Date().toISOString(),
  };

  matches.unshift(created);
  addAudit(
    input.source.case_code,
    'ai_copilot',
    'ai_candidate_match_suggested',
    `Candidato ${input.candidate.case_code} (${input.affinity_band}) enviado a compuerta humana.`
  );
  return created;
}

export function listMatches(): ReunificationMatchCandidate[] {
  return matches.slice(0, 40);
}

export function reviewMatchCandidate(
  matchId: string,
  decision: 'confirm_reunion' | 'dismiss',
  actorRole: string,
  note: string
): ReunificationMatchCandidate | null {
  const match = matches.find((m) => m.id === matchId);
  if (!match) return null;

  const statusMap: Record<typeof decision, MatchHumanStatus> = {
    confirm_reunion: 'confirmed_reunion',
    dismiss: 'dismissed',
  };

  match.human_status = statusMap[decision];
  match.human_reviewer_role = actorRole;
  match.human_reviewer_note = note.trim().slice(0, 400) || null;

  if (decision === 'confirm_reunion') {
    const src = records.find((r) => r.id === match.source_case_id);
    const cand = records.find((r) => r.id === match.candidate_case_id);
    if (src) src.status = 'potential_match';
    if (cand) cand.status = 'potential_match';
  }

  addAudit(
    match.source_case_code,
    actorRole,
    decision === 'confirm_reunion' ? 'match_confirmed_for_reunion' : 'match_dismissed',
    `Par ${match.source_case_code} ↔ ${match.candidate_case_code}: ${match.human_status}.`
  );

  return match;
}

function toPublicClaim(claim: InternalClaimRecord): PublicClaimRecord {
  return {
    id: claim.id,
    claim_code: claim.claim_code,
    case_id: claim.case_id,
    case_code: claim.case_code,
    case_display_name: claim.case_display_name,
    subject_kind: claim.subject_kind,
    is_minor: claim.is_minor,
    relationship_type: claim.relationship_type,
    has_encrypted_proof: true,
    in_person_id_agreed: claim.in_person_id_agreed,
    status: claim.status,
    reviewer_role: claim.reviewer_role,
    reviewer_note: claim.reviewer_note,
    created_at: claim.created_at,
  };
}

export function listPublicClaims(): PublicClaimRecord[] {
  return claims.slice(0, 50).map(toPublicClaim);
}

export function createClaimRequest(input: {
  caseRecord: InternalReunificationRecord;
  relationship_type: string;
  claimant_name: string;
  claimant_contact: string;
  proof_description: string;
  claimant_ip_hmac: string;
  in_person_id_agreed: boolean;
}): PublicClaimRecord {
  const claimCode = `VER-2026-${String(claimSeq++).padStart(4, '0')}`;
  const created: InternalClaimRecord = {
    id: `clm-${crypto.randomBytes(4).toString('hex')}`,
    claim_code: claimCode,
    case_id: input.caseRecord.id,
    case_code: input.caseRecord.case_code,
    case_display_name: input.caseRecord.public_display_name,
    subject_kind: input.caseRecord.subject_kind,
    is_minor: input.caseRecord.is_minor,
    relationship_type: input.relationship_type.slice(0, 60),
    claimant_name_enc: encryptPrivateField(input.claimant_name),
    claimant_contact_enc: encryptPrivateField(input.claimant_contact),
    proof_description_enc: encryptPrivateField(input.proof_description),
    claimant_ip_hmac: input.claimant_ip_hmac,
    in_person_id_agreed: input.in_person_id_agreed,
    status: 'pending_verification',
    reviewer_role: null,
    reviewer_note: null,
    created_at: new Date().toISOString(),
  };

  claims.unshift(created);
  addAudit(
    input.caseRecord.case_code,
    'claimant',
    'claim_submitted_for_verification',
    `Solicitud de verificación ${claimCode} recibida (${input.relationship_type}). Prueba cifrada; contacto no expuesto.`
  );
  return toPublicClaim(created);
}

export function reviewClaimRequest(
  claimId: string,
  decision: 'authorize_supervised' | 'more_proof_needed' | 'reject',
  actorRole: string,
  note: string
): PublicClaimRecord | null {
  const claim = claims.find((c) => c.id === claimId);
  if (!claim) return null;

  const map: Record<typeof decision, ClaimStatus> = {
    authorize_supervised: 'authorized_supervised',
    more_proof_needed: 'more_proof_needed',
    reject: 'rejected',
  };

  claim.status = map[decision];
  claim.reviewer_role = actorRole;
  claim.reviewer_note = note.trim().slice(0, 400) || null;

  addAudit(
    claim.case_code,
    actorRole,
    `claim_${decision}`,
    `Reclamo ${claim.claim_code} marcado como ${claim.status}.`
  );
  return toPublicClaim(claim);
}

