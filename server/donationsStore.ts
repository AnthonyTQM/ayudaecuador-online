import crypto from 'node:crypto';
import {
  EMERGENCY_ALERT_LABELS,
  EMERGENCY_CATEGORY_LABELS,
  NEED_CATEGORY_LABEL,
  SECTOR_PRIORITY_ORDER,
  type DonationLot,
  type DonationTrackingStatus,
  type StaffDonationLot,
  type DonorActorType,
  type DonorIntentType,
  type EmergencyTypeId,
  type NeedCategory,
  type PreviewCenter,
  type PreviewNeed,
  type PriorityMatchItem,
} from '../src/types/sitedeck.ts';
import { OFFICIAL_ASAMBLEA_CENTERS } from '../src/data/officialAsambleaCenters.ts';
import { OFFICIAL_MTDH_CENTERS } from '../src/data/officialMtdhCenters.ts';
import { getActiveValidatedEmergencies } from './editorialStore.ts';
import { getOrCreateShortLink } from './shortLinksStore.ts';
import { loadPersisted, savePersisted } from './persistence.ts';
import { getLopdpHmacKey } from './securitySecrets.ts';

const ALL_DONATION_CENTERS: PreviewCenter[] = [
  ...OFFICIAL_MTDH_CENTERS,
  ...OFFICIAL_ASAMBLEA_CENTERS,
];

interface InternalDonationLot extends StaffDonationLot {
  private_contact_enc: string;
  /** Hash del código impreso en la etiqueta. Los lotes anteriores no lo tienen y solo los confirma el equipo. */
  delivery_code_hash?: string;
}

const VALID_TRANSITIONS: Record<DonationTrackingStatus, DonationTrackingStatus[]> = {
  comprometido: ['almacenado', 'en_transito', 'recibido_en_destino'],
  almacenado: ['en_transito', 'entregado', 'verificado'],
  en_transito: ['recibido_en_destino', 'almacenado', 'entregado', 'verificado'],
  recibido_en_destino: ['almacenado', 'entregado', 'verificado'],
  entregado: ['verificado'],
  verificado: [],
};

const VALID_CATEGORIES = new Set<NeedCategory>([
  'agua',
  'alimentos',
  'medicina',
  'ropa',
  'voluntarios',
  'logistica',
  'rescate',
  'energia',
  'albergue',
  'saneamiento',
  'salud_mental',
  'conectividad',
  'veterinaria',
]);

const VALID_INTENTS = new Set<DonorIntentType>([
  'donar_bienes',
  'ofrecer_transporte',
  'equipo_rescate',
  'energia_conectividad',
  'voluntariado',
  'cuidado_animal',
]);

const VALID_ACTOR_TYPES = new Set<DonorActorType>(['persona', 'empresa', 'organizacion']);

// Misma derivación histórica sobre LOPDP_HMAC_KEY para conservar compatibilidad con contactos ya cifrados.
const ENC_KEY = crypto.createHash('sha256').update(getLopdpHmacKey()).digest();

function encryptPrivateContact(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/** Alfabeto sin 0, 1, I, L ni O para evitar confusiones al copiar el código impreso. */
const DELIVERY_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function createDeliveryCode(): string {
  return Array.from(
    { length: 8 },
    () => DELIVERY_CODE_ALPHABET[crypto.randomInt(DELIVERY_CODE_ALPHABET.length)]
  ).join('');
}

function hashDeliveryCode(folio: string, code: string): string {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update(`${folio}:${clean}`).digest('hex');
}

/** El folio es público: quien confirma sin credencial debe demostrar también el código de la etiqueta. */
export function isDeliveryCodeValid(folio: string, code: unknown): boolean {
  const lot = lotsStore.find((item) => item.folio === folio.trim().toUpperCase());
  if (!lot?.delivery_code_hash || typeof code !== 'string' || code.length > 40) return false;
  const expected = Buffer.from(lot.delivery_code_hash, 'hex');
  if (expected.length !== 32) return false;
  return crypto.timingSafeEqual(expected, Buffer.from(hashDeliveryCode(lot.folio, code), 'hex'));
}

function getValidatedAlertBoost(center: PreviewCenter): { boost: number; label: string | null } {
  const activeEmergencies = getActiveValidatedEmergencies();
  let maxBoost = 0;
  let bestLabel: string | null = null;

  for (const em of activeEmergencies) {
    const matchesProvince = em.provinces.some(
      (p) => p.toLowerCase() === center.province.toLowerCase()
    );
    const matchesCategory = center.emergency_types.includes(em.category);
    if (!matchesProvince && !matchesCategory) continue;

    const base =
      em.alert_level === 'roja'
        ? 15
        : em.alert_level === 'naranja'
          ? 12
          : em.alert_level === 'amarilla'
            ? 8
            : em.alert_level === 'blanca'
              ? 5
              : 3;
    const boost = matchesProvince ? base : Math.max(2, Math.floor(base / 2));
    if (boost > maxBoost) {
      maxBoost = boost;
      bestLabel = `${EMERGENCY_ALERT_LABELS[em.alert_level]} validada: ${em.title}`;
    }
  }
  return { boost: maxBoost, label: bestLabel };
}

function urgencyRank(urgency?: PreviewNeed['urgency']): number {
  if (urgency === 'critica') return 3;
  if (urgency === 'alta') return 2;
  if (urgency === 'media') return 1;
  return 0;
}

export function normalizeCategory(raw: unknown): NeedCategory {
  const val = String(raw || '').trim().toLowerCase() as NeedCategory;
  return VALID_CATEGORIES.has(val) ? val : 'agua';
}

export function normalizeIntent(raw: unknown): DonorIntentType {
  const val = String(raw || '').trim().toLowerCase() as DonorIntentType;
  return VALID_INTENTS.has(val) ? val : 'donar_bienes';
}

export function normalizeActorType(raw: unknown): DonorActorType {
  const val = String(raw || '').trim().toLowerCase() as DonorActorType;
  return VALID_ACTOR_TYPES.has(val) ? val : 'persona';
}

export function computePriorityMatches(input: {
  category?: NeedCategory | '';
  province?: string;
  emergency_type?: EmergencyTypeId | '';
  limit?: number;
}): PriorityMatchItem[] {
  const category = input.category || '';
  const province = (input.province || '').trim();
  const emergencyType = input.emergency_type || '';
  const limit = Math.max(1, Math.min(20, input.limit || 8));

  const results: PriorityMatchItem[] = [];

  for (const center of ALL_DONATION_CENTERS) {
    if (center.operational_status === 'cerrado_temporal') continue;

    let score = 0;
    const reasons: string[] = [];

    const matchingNeeds = category
      ? center.needs.filter((n) => n.category === category && n.urgency !== 'cubierta')
      : center.needs.filter((n) => n.urgency !== 'cubierta');

    const sortedNeeds = [...matchingNeeds].sort((a, b) => urgencyRank(b.urgency) - urgencyRank(a.urgency));
    const bestNeed = sortedNeeds[0] || null;
    const acceptsCategory = category ? center.accepted_types.includes(category) : true;

    if (category) {
      if (bestNeed) {
        score += 35;
        reasons.push(`Necesita ${NEED_CATEGORY_LABEL[category].toLowerCase()}`);
      } else if (acceptsCategory) {
        score += 18;
        reasons.push(`Acepta ${NEED_CATEGORY_LABEL[category].toLowerCase()} en bodega`);
      }
    } else if (bestNeed) {
      score += 20;
    }

    if (bestNeed) {
      if (bestNeed.urgency === 'critica') {
        score += 30;
        reasons.push('Urgencia crítica');
      } else if (bestNeed.urgency === 'alta') {
        score += 20;
        reasons.push('Urgencia alta');
      } else if (bestNeed.urgency === 'media') {
        score += 10;
        reasons.push('Urgencia media');
      }
    }

    if (emergencyType && center.emergency_types.includes(emergencyType)) {
      score += 14;
      reasons.push(`Atiende ${EMERGENCY_CATEGORY_LABELS[emergencyType].toLowerCase()}`);
    }

    const alertInfo = getValidatedAlertBoost(center);
    if (alertInfo.boost > 0) {
      score += alertInfo.boost;
      if (alertInfo.label) reasons.push(alertInfo.label);
    }

    if (center.operational_status === 'activo') {
      score += center.capacity_level === 'alta' ? 18 : 13;
      reasons.push(
        center.capacity_level === 'alta'
          ? 'Activo con alta capacidad de recepción'
          : 'Operativo para recepción'
      );
    } else {
      score += 4;
      reasons.push('Saturado: confirmar cupo antes de enviar');
    }

    if (province && center.province.toLowerCase() === province.toLowerCase()) {
      score += 12;
      reasons.push(`Ubicado en ${center.province}`);
    }

    const cappedScore = Math.min(100, Math.round(score));
    if (category && !bestNeed && !acceptsCategory) {
      continue;
    }

    const priorityBand: PriorityMatchItem['priority_band'] =
      cappedScore >= 75 ? 'critica' : cappedScore >= 52 ? 'alta' : 'media';

    results.push({
      center_slug: center.slug,
      center_name: center.name,
      sector: center.sector,
      entity_type: center.entity_type,
      province: center.province,
      canton: center.canton,
      address_line: center.address_line,
      operating_hours: center.operating_hours,
      operational_status: center.operational_status,
      capacity_level: center.capacity_level,
      // Direct institutional/personal phones are hidden publicly to prevent fraud; use internal verified messaging.
      public_phone: undefined,
      emergency_types: center.emergency_types,
      matched_need: bestNeed,
      priority_score: cappedScore,
      priority_band: priorityBand,
      reasons: Array.from(new Set(reasons)).slice(0, 4),
    });
  }

  return results
    .sort((a, b) => {
      const rankDiff = (SECTOR_PRIORITY_ORDER[a.sector] ?? 9) - (SECTOR_PRIORITY_ORDER[b.sector] ?? 9);
      if (Math.abs(b.priority_score - a.priority_score) <= 6 && rankDiff !== 0) return rankDiff;
      return b.priority_score - a.priority_score || rankDiff || a.center_name.localeCompare(b.center_name);
    })
    .slice(0, limit);
}

const lotsStore: InternalDonationLot[] = [];

function toStaffLot(lot: InternalDonationLot): StaffDonationLot {
  const { private_contact_enc: _contact, delivery_code_hash: _code, ...staff } = lot;
  return staff;
}

/**
 * DTO público: sin nombres de donante o receptor, sin notas libres del historial,
 * sin huella de evidencia y sin secretos internos. También se aplica a respuestas de creación y confirmación.
 */
function toPublicLot(lot: InternalDonationLot): DonationLot {
  const {
    private_contact_enc: _contact,
    delivery_code_hash: _code,
    donor_name: _donor,
    history,
    qr_confirmation,
    ...rest
  } = lot;
  return {
    ...rest,
    history: history.map(({ status, timestamp }) => ({ status, timestamp })),
    ...(qr_confirmation
      ? {
          qr_confirmation: {
            confirmed_at: qr_confirmation.confirmed_at,
            has_signature: qr_confirmation.has_signature,
            source_mode: qr_confirmation.source_mode,
          },
        }
      : {}),
  };
}

interface DonationListFilters {
  status?: string;
  category?: string;
  q?: string;
}

function filterDonationLots(
  filters: DonationListFilters | undefined,
  haystack: (lot: InternalDonationLot) => string
): InternalDonationLot[] {
  const st = (filters?.status || '').trim().toLowerCase();
  const cat = (filters?.category || '').trim().toLowerCase();
  const q = (filters?.q || '').trim().toLowerCase();

  return lotsStore
    .filter((lot) => {
      if (st && lot.status !== st) return false;
      if (cat && lot.category !== cat) return false;
      if (q && !haystack(lot).toLowerCase().includes(q)) return false;
      return true;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Búsqueda pública: nunca incluye nombres de personas como criterio ni como resultado. */
export function listPublicDonationLots(filters?: DonationListFilters): DonationLot[] {
  return filterDonationLots(
    filters,
    (lot) => `${lot.folio} ${lot.item_description} ${lot.target_center_name} ${lot.target_province}`
  ).map(toPublicLot);
}

/** Vista interna para roles de entregas: incluye nombres y trazabilidad operativa, nunca contactos cifrados ni hashes secretos. */
export function listStaffDonationLots(filters?: DonationListFilters): StaffDonationLot[] {
  return filterDonationLots(
    filters,
    (lot) =>
      `${lot.folio} ${lot.donor_name} ${lot.item_description} ${lot.target_center_name} ${lot.target_province} ${lot.qr_confirmation?.receiver_name || ''}`
  ).map(toStaffLot);
}

export function getPublicDonationLot(folio: string): DonationLot | null {
  const clean = folio.trim().toUpperCase();
  const found = lotsStore.find((l) => l.folio === clean);
  return found ? toPublicLot(found) : null;
}

export function createDonationLot(input: {
  actor_type: DonorActorType;
  donor_name: string;
  donor_contact: string;
  intent: DonorIntentType;
  category: NeedCategory;
  item_description: string;
  quantity: string;
  origin_province: string;
  target_center_slug: string;
}): { lot: DonationLot; delivery_code: string } | { error: string } {
  const center = ALL_DONATION_CENTERS.find((c) => c.slug === input.target_center_slug);
  if (!center) {
    return { error: 'La entidad destino seleccionada no está en el directorio verificado.' };
  }

  const matches = computePriorityMatches({
    category: input.category,
    province: center.province,
    limit: 20,
  });
  const matchInfo = matches.find((m) => m.center_slug === center.slug);
  const priorityScore = matchInfo?.priority_score ?? 60;
  const priorityReason =
    matchInfo?.reasons.slice(0, 3).join(' · ') ||
    `Entidad verificada en ${center.province}`;

  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const code = crypto.randomBytes(2).toString('hex').toUpperCase();
  const folio = `DON-EC-${datePart}-${code}`;
  const now = new Date().toISOString();
  const deliveryCode = createDeliveryCode();

  const shortLink = getOrCreateShortLink({
    kind: 'donation_lot',
    target_key: folio,
    label: `Lote ${folio} → ${center.name}`,
    canonical_path: `/#lote-${encodeURIComponent(folio)}`,
    actor_role: input.actor_type,
    preferred_code: `lot-${folio}`,
  });

  const record: InternalDonationLot = {
    folio,
    actor_type: input.actor_type,
    donor_name: input.donor_name,
    intent: input.intent,
    category: input.category,
    item_description: input.item_description,
    quantity: input.quantity,
    origin_province: input.origin_province,
    target_center_slug: center.slug,
    target_center_name: center.name,
    target_province: center.province,
    priority_score: priorityScore,
    priority_reason: priorityReason,
    status: 'comprometido',
    short_url: `/r/${shortLink.code}`,
    created_at: now,
    updated_at: now,
    private_contact_enc: encryptPrivateContact(input.donor_contact),
    delivery_code_hash: hashDeliveryCode(folio, deliveryCode),
    history: [
      {
        status: 'comprometido',
        timestamp: now,
        note: `Compromiso registrado (${priorityReason}).`,
      },
    ],
  };

  lotsStore.unshift(record);
  persistDonationsState();
  // El código en claro solo se entrega aquí. Después solo pueden usarlo quien lo tenga o el equipo.
  return { lot: toPublicLot(record), delivery_code: deliveryCode };
}

export function transitionDonationStatus(
  folio: string,
  nextStatus: DonationTrackingStatus,
  note?: string
): { lot?: DonationLot; error?: string; statusCode?: number } {
  const clean = folio.trim().toUpperCase();
  const lot = lotsStore.find((l) => l.folio === clean);
  if (!lot) {
    return { error: 'Folio de donación no encontrado.', statusCode: 404 };
  }
  const allowed = VALID_TRANSITIONS[lot.status] || [];
  if (!allowed.includes(nextStatus)) {
    return {
      error: `No se puede pasar directamente de "${lot.status}" a "${nextStatus}".`,
      statusCode: 422,
    };
  }

  const now = new Date().toISOString();
  lot.status = nextStatus;
  lot.updated_at = now;
  lot.history.push({
    status: nextStatus,
    timestamp: now,
    note: note?.trim().slice(0, 200) || `Estado actualizado a ${nextStatus.replace(/_/g, ' ')}.`,
  });
  persistDonationsState();

  return { lot: toPublicLot(lot) };
}

export function buildDonationQrShortUrl(folio: string, shortUrl: string): void {
  const lot = lotsStore.find((l) => l.folio === folio.trim().toUpperCase());
  if (lot && shortUrl) {
    lot.short_url = shortUrl;
    persistDonationsState();
  }
}

const qrIdempotencyMap = new Map<string, string>();

interface DonationsPersistedState {
  lots: InternalDonationLot[];
  qr_idempotency: Array<[string, string]>;
}

function persistDonationsState(): void {
  savePersisted<DonationsPersistedState>('donations', {
    lots: lotsStore,
    qr_idempotency: Array.from(qrIdempotencyMap.entries()),
  });
}

const savedDonations = loadPersisted<DonationsPersistedState>('donations');
if (savedDonations) {
  if (Array.isArray(savedDonations.lots)) {
    for (const lot of savedDonations.lots) {
      if (lot && typeof lot.folio === 'string') lotsStore.push(lot);
    }
  }
  if (Array.isArray(savedDonations.qr_idempotency)) {
    for (const entry of savedDonations.qr_idempotency) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
        qrIdempotencyMap.set(entry[0], entry[1]);
      }
    }
  }
}

export function confirmDonationByQr(input: {
  folio: string;
  receiver_name: string;
  receiver_note?: string;
  signature_data_url?: string | null;
  evidence_photo_sha256?: string | null;
  source_mode: 'online' | 'offline_sync';
  idempotency_key?: string | null;
}): { lot?: DonationLot; deduplicated?: boolean; error?: string; statusCode?: number } {
  const key = input.idempotency_key?.trim() || null;
  if (key && qrIdempotencyMap.has(key)) {
    const prevFolio = qrIdempotencyMap.get(key) as string;
    const prevLot = lotsStore.find((l) => l.folio === prevFolio);
    if (prevLot) return { lot: toPublicLot(prevLot), deduplicated: true };
  }

  const clean = input.folio.trim().toUpperCase();
  const lot = lotsStore.find((l) => l.folio === clean);
  if (!lot) {
    return { error: 'Folio QR no encontrado en el registro de entregas.', statusCode: 404 };
  }
  if (lot.status === 'verificado') {
    return { error: 'Esta donación ya tiene su recepción confirmada.', statusCode: 409 };
  }

  const now = new Date().toISOString();
  const safeReceiver = input.receiver_name.trim().slice(0, 100);
  const safeNote = input.receiver_note?.trim().slice(0, 240) || null;
  const validSignature =
    typeof input.signature_data_url === 'string' &&
    input.signature_data_url.startsWith('data:image/png;base64,') &&
    input.signature_data_url.length <= 65_000;
  const cleanHash =
    input.evidence_photo_sha256 && /^[a-f0-9]{16,64}$/i.test(input.evidence_photo_sha256.trim())
      ? input.evidence_photo_sha256.trim().toLowerCase()
      : null;

  lot.status = 'verificado';
  lot.updated_at = now;
  lot.qr_confirmation = {
    confirmed_at: now,
    receiver_name: safeReceiver,
    receiver_note: safeNote,
    has_signature: validSignature,
    evidence_photo_sha256: cleanHash,
    source_mode: input.source_mode,
  };
  lot.history.push({
    status: 'verificado',
    timestamp: now,
    note: `Recepción confirmada por QR por ${safeReceiver}${validSignature ? ' (con firma)' : ''}${
      cleanHash ? ` · evidencia ${cleanHash.slice(0, 12)}` : ''
    }${safeNote ? ` — ${safeNote}` : ''}.`,
  });

  if (key) qrIdempotencyMap.set(key, lot.folio);
  persistDonationsState();
  return { lot: toPublicLot(lot), deduplicated: false };
}
