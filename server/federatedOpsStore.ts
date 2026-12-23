import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { getReceiptSigningKey } from './securitySecrets.ts';

// ---------------------------------------------------------------------------
// Types & RBAC (6 canonical COE/OCHA emergency roles)
// ---------------------------------------------------------------------------
export type FederatedRole =
  | 'super_admin'
  | 'center_admin'
  | 'coordinator'
  | 'reporter'
  | 'verified_family'
  | 'public_user';

export type NodeLayer = 'main' | 'cpanel_subnode' | 'python_bridge' | 'edge_radio';

export type SeverityTier =
  | 'P1_vida_rescate'
  | 'P2_puentes_vias'
  | 'P3_agua_salud'
  | 'P4_refugio'
  | 'P5_insumos';

export type CustodyStatus =
  | 'created'
  | 'packed'
  | 'in_transit'
  | 'arrived_center'
  | 'delivered_verified'
  | 'disputed'
  | 'revoked';

export interface HybridLogicalClock {
  wall_ms: number;
  logical: number;
  node_id: string;
}

export interface SyncDeltaEvent {
  event_id: string;
  idempotency_key: string;
  origin_node_id: string;
  origin_layer: NodeLayer;
  hlc: HybridLogicalClock;
  entity_type: 'center' | 'incident' | 'identity' | 'custody_lot' | 'alert';
  entity_id: string;
  prev_state: string;
  next_state: string;
  actor_did: string;
  actor_role: FederatedRole;
  human_signed?: boolean;
  reason: string;
  payload_hash: string;
  nonce?: string;
}

export interface DeltaResolutionRecord {
  event_id: string;
  idempotency_key: string;
  entity_key: string;
  origin_layer: NodeLayer;
  outcome:
    | 'applied'
    | 'duplicate_ignored'
    | 'rejected_terminal_state'
    | 'quarantined_agent_authority'
    | 'rejected_stale_hlc'
    | 'rejected_clock_skew'
    | 'rejected_replay'
    | 'rejected_rbac';
  prev_effective_state: string | null;
  new_effective_state: string;
  hlc: HybridLogicalClock;
  reason: string;
  resolved_at: string;
}

export interface EntityStateRecord {
  entity_key: string;
  entity_type: SyncDeltaEvent['entity_type'];
  entity_id: string;
  state: string;
  hlc: HybridLogicalClock;
  last_actor_role: FederatedRole;
  last_origin_layer: NodeLayer;
  updated_at: string;
  is_terminal: boolean;
}

export interface CustodyReceiptStep {
  seq: number;
  status: CustodyStatus;
  prev_hash: string;
  receipt_hash: string;
  actor_role: FederatedRole;
  actor_id: string;
  location_label: string;
  note: string;
  recorded_at_ec: string;
  signature_hmac: string;
}

export interface CustodyLotRecord {
  lot_id: string;
  qr_code_slug: string;
  cargo_summary: string;
  origin_center: string;
  destination_center: string;
  severity: SeverityTier;
  current_status: CustodyStatus;
  created_at: string;
  receipts: CustodyReceiptStep[];
}

export interface FederatedSubnode {
  node_id: string;
  label: string;
  layer: NodeLayer;
  province: string;
  max_entry_processes: number;
  ram_budget_mb: number;
  connectivity_mode: 'online' | 'degraded_wan' | 'queue_only' | 'radio_burst';
  last_seen_at: string;
  pending_deltas: number;
  revoked: boolean;
}

export const RBAC_MATRIX: Array<{
  role: FederatedRole;
  label: string;
  can_approve_identity: boolean;
  can_release_cargo: boolean;
  can_revoke: boolean;
  can_report_field: boolean;
  phase2_access: string;
  notes: string;
}> = [
  {
    role: 'super_admin',
    label: 'Super Admin',
    can_approve_identity: true,
    can_release_cargo: true,
    can_revoke: true,
    can_report_field: true,
    phase2_access: 'Auditoría sin datos crudos',
    notes: 'Autoridad raíz del nodo MAIN, rotación de claves y revocación CRL.',
  },
  {
    role: 'center_admin',
    label: 'Admin de Centro',
    can_approve_identity: false,
    can_release_cargo: true,
    can_revoke: false,
    can_report_field: true,
    phase2_access: 'Solo conteos agregados',
    notes: 'Confirma recepción física QR, saturación y cierre de custodia en su centro.',
  },
  {
    role: 'coordinator',
    label: 'Coordinador COE',
    can_approve_identity: true,
    can_release_cargo: true,
    can_revoke: true,
    can_report_field: true,
    phase2_access: 'Verificación humana por caso',
    notes: 'Prioriza triage P1-P5, aprueba reportes curados y gestiona subnodos.',
  },
  {
    role: 'reporter',
    label: 'Reportero / Brigadista',
    can_approve_identity: false,
    can_release_cargo: false,
    can_revoke: false,
    can_report_field: true,
    phase2_access: 'Sin acceso',
    notes: 'Envía deltas de campo, fotos de vías y tramas compactas por PWA/radio.',
  },
  {
    role: 'verified_family',
    label: 'Familiar Verificado',
    can_approve_identity: false,
    can_release_cargo: false,
    can_revoke: false,
    can_report_field: true,
    phase2_access: 'Solo su caso opaco (ucan1)',
    notes: 'Consulta y valida coincidencias mediante mensajería mediada sin doxing.',
  },
  {
    role: 'public_user',
    label: 'Usuario Público',
    can_approve_identity: false,
    can_release_cargo: false,
    can_revoke: false,
    can_report_field: true,
    phase2_access: 'Bloqueado',
    notes: 'Consulta datos abiertos Fase 1 y envía avisos rápidos en cuarentena.',
  },
];

export const SEVERITY_SLA_TABLE: Record<
  SeverityTier,
  { rank: number; label: string; sla_minutes: number; ttl_hours: number; dispatch_rule: string }
> = {
  P1_vida_rescate: {
    rank: 1,
    label: 'P1 · Vida / Rescate',
    sla_minutes: 15,
    ttl_hours: 6,
    dispatch_rule: 'Asignación inmediata y alerta ECU 911; salta cola ordinaria.',
  },
  P2_puentes_vias: {
    rank: 2,
    label: 'P2 · Puentes / Vías',
    sla_minutes: 60,
    ttl_hours: 6,
    dispatch_rule: 'Habilita rutas alternas para no bloquear convoyes P1/P3.',
  },
  P3_agua_salud: {
    rank: 3,
    label: 'P3 · Agua / Salud',
    sla_minutes: 120,
    ttl_hours: 12,
    dispatch_rule: 'Prioriza plantas potables, medicamentos y hospitales.',
  },
  P4_refugio: {
    rank: 4,
    label: 'P4 · Refugio / Albergue',
    sla_minutes: 240,
    ttl_hours: 24,
    dispatch_rule: 'Reubicación y control de saturación de albergues.',
  },
  P5_insumos: {
    rank: 5,
    label: 'P5 · Insumos / Víveres',
    sla_minutes: 480,
    ttl_hours: 48,
    dispatch_rule: 'Lotes consolidados con QR único de cadena de custodia.',
  },
};

export const FAILURE_MODES_MATRIX = [
  {
    scenario: 'Caída total de WAN en provincia',
    layer: 'Subnodo cPanel + Edge',
    detection: 'Healthcheck > 3 reintentos fallidos (backoff exponencial)',
    behavior:
      'El subnodo pasa a queue_only, sirve caché estática/SQLite local y acumula deltas en outbox con idempotency_key. Al volver enlace, envía lotes ≤25 eventos.',
  },
  {
    scenario: 'Desfase de reloj en móvil o cPanel',
    layer: 'MAIN + Delta Sync',
    detection: 'wall_ms > ahora + 15 min o fuera de ventana de replay',
    behavior:
      'MAIN rechaza saltos futuros (>15 min) como rejected_clock_skew y ordena causalmente con HLC (wall_ms, logical, node_id) sin depender solo de la hora del dispositivo.',
  },
  {
    scenario: 'Saturación de 30 Entry Processes (cPanel)',
    layer: 'Subnodo Laravel/PHP 8.4',
    detection: 'Conteo de procesos activos ≥ 22 o HTTP 503/508',
    behavior:
      'Sirve respuestas públicas desde caché de archivo/ETag, pausa sync en background, limita worker a --max-jobs=25 --max-time=50 y degrada escrituras a cola ligera.',
  },
  {
    scenario: 'Pérdida de enlace con Bridge Python A2A',
    layer: 'Capa Semántica',
    detection: 'Timeout > 6 s hacia bridge WSGI/VPS',
    behavior:
      'El MAIN nunca se detiene: usa triage determinista por reglas P1-P5 y deduplicación por hash/enlace; encola enriquecimiento semántico como tarea diferida.',
  },
  {
    scenario: 'Replay o duplicado en radio/SMS/LoRa',
    layer: 'Edge Extremo',
    detection: 'seq ya visto o expiración TTL vencida',
    behavior:
      'Devuelve trama ACK compacta AE1ACK|<seq>|DUP o EXP sin duplicar despachos ni alterar stock.',
  },
  {
    scenario: 'Intento de sobrescribir revocación o cierre',
    layer: 'Antifraude MAIN',
    detection: 'Estado efectivo terminal (revoked, custody_closed, delivered_verified)',
    behavior:
      'Bloquea el delta como rejected_terminal_state, conserva el cierre intacto y registra el intento en el log inmutable de conflictos.',
  },
];

// ---------------------------------------------------------------------------
// In-memory state (production swaps cleanly to MariaDB / Postgres via schema)
// ---------------------------------------------------------------------------
const TERMINAL_STATES = new Set([
  'revoked',
  'custody_closed',
  'delivered_verified',
  'identity_revoked',
]);

const MAX_FUTURE_SKEW_MS = 15 * 60 * 1000;
const MAX_NONCE_CACHE = 5000;

const ALLOWED_CUSTODY_TRANSITIONS: Record<CustodyStatus, CustodyStatus[]> = {
  created: ['packed', 'revoked'],
  packed: ['in_transit', 'revoked', 'disputed'],
  in_transit: ['arrived_center', 'disputed', 'revoked'],
  arrived_center: ['delivered_verified', 'disputed', 'revoked'],
  delivered_verified: [],
  disputed: ['arrived_center', 'delivered_verified', 'revoked'],
  revoked: [],
};

// La custodia federada usa la misma firma de recibos del servidor; producción exige RECEIPT_SIGNING_KEY.
const edgeHmacSecret = getReceiptSigningKey();

const entityStates = new Map<string, EntityStateRecord>();
const seenIdempotencyKeys = new Map<string, DeltaResolutionRecord>();
const seenRadioSeqs = new Map<string, { at: number; ack: string }>();
const resolutionLog: DeltaResolutionRecord[] = [];
const custodyLots = new Map<string, CustodyLotRecord>();

const registeredSubnodes: FederatedSubnode[] = [
  {
    node_id: 'main-ec-01',
    label: 'MAIN · Autoridad Central',
    layer: 'main',
    province: 'Nacional',
    max_entry_processes: 200,
    ram_budget_mb: 4096,
    connectivity_mode: 'online',
    last_seen_at: new Date().toISOString(),
    pending_deltas: 0,
    revoked: false,
  },
  {
    node_id: 'cpanel-manabi-01',
    label: 'Subnodo cPanel · Manabí (PHP 8.4)',
    layer: 'cpanel_subnode',
    province: 'Manabí',
    max_entry_processes: 30,
    ram_budget_mb: 2048,
    connectivity_mode: 'degraded_wan',
    last_seen_at: new Date().toISOString(),
    pending_deltas: 0,
    revoked: false,
  },
  {
    node_id: 'cpanel-guayas-01',
    label: 'Subnodo cPanel · Guayas (PHP 8.4)',
    layer: 'cpanel_subnode',
    province: 'Guayas',
    max_entry_processes: 30,
    ram_budget_mb: 2048,
    connectivity_mode: 'online',
    last_seen_at: new Date().toISOString(),
    pending_deltas: 0,
    revoked: false,
  },
  {
    node_id: 'bridge-a2a-01',
    label: 'Bridge Python A2A + Paquidermus',
    layer: 'python_bridge',
    province: 'Nacional',
    max_entry_processes: 16,
    ram_budget_mb: 1024,
    connectivity_mode: 'online',
    last_seen_at: new Date().toISOString(),
    pending_deltas: 0,
    revoked: false,
  },
];

function nowEcIso(): string {
  const shifted = new Date(Date.now() - 5 * 60 * 60 * 1000);
  return `${shifted.toISOString().slice(0, 19)}-05:00`;
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function shortHmacTag(val: string, hexChars = 6): string {
  return crypto.createHmac('sha256', edgeHmacSecret).update(val, 'utf8').digest('hex').slice(0, hexChars);
}

function compareHlc(a: HybridLogicalClock, b: HybridLogicalClock): number {
  if (a.wall_ms !== b.wall_ms) return a.wall_ms - b.wall_ms;
  if (a.logical !== b.logical) return a.logical - b.logical;
  return a.node_id.localeCompare(b.node_id);
}

function pushResolution(rec: DeltaResolutionRecord): DeltaResolutionRecord {
  resolutionLog.unshift(rec);
  if (resolutionLog.length > 150) resolutionLog.length = 150;
  return rec;
}

// ---------------------------------------------------------------------------
// 1. Deterministic Severity Triage (COE / OCHA, zero LLM cost)
// ---------------------------------------------------------------------------
export function classifySeverityTriage(input: {
  text: string;
  category?: string;
}): {
  severity: SeverityTier;
  rank: number;
  label: string;
  sla_minutes: number;
  ttl_hours: number;
  dispatch_rule: string;
  matched_terms: string[];
} {
  const hay = `${input.category || ''} ${input.text}`.toLowerCase();
  const rules: Array<{ tier: SeverityTier; keywords: string[] }> = [
    {
      tier: 'P1_vida_rescate',
      keywords: [
        'rescate',
        'atrapad',
        'herid',
        'desaparecid',
        'vida',
        'urgente',
        'ahog',
        'evacua',
        'emergencia',
        'derrumbe con personas',
        'p1',
      ],
    },
    {
      tier: 'P2_puentes_vias',
      keywords: [
        'puente',
        'vía',
        'via ',
        'carretera',
        'cerrad',
        'deslizamiento',
        'socav',
        'ruta alterna',
        'incomunicad',
        'p2',
      ],
    },
    {
      tier: 'P3_agua_salud',
      keywords: [
        'agua',
        'potable',
        'salud',
        'medicina',
        'medicamento',
        'insulina',
        'hospital',
        'dengue',
        'oxigeno',
        'oxígeno',
        'p3',
      ],
    },
    {
      tier: 'P4_refugio',
      keywords: ['albergue', 'refugio', 'carpa', 'colchon', 'colchón', 'frazada', 'evacuad', 'p4'],
    },
  ];

  let chosen: SeverityTier = 'P5_insumos';
  let matched: string[] = [];
  for (const r of rules) {
    const hits = r.keywords.filter((k) => hay.includes(k));
    if (hits.length > 0) {
      chosen = r.tier;
      matched = hits;
      break;
    }
  }
  const meta = SEVERITY_SLA_TABLE[chosen];
  return {
    severity: chosen,
    rank: meta.rank,
    label: meta.label,
    sla_minutes: meta.sla_minutes,
    ttl_hours: meta.ttl_hours,
    dispatch_rule: meta.dispatch_rule,
    matched_terms: matched,
  };
}

// ---------------------------------------------------------------------------
// 2. Delta Batch Sync with Deterministic Conflict Resolution
// ---------------------------------------------------------------------------
export function processDeltaBatch(events: SyncDeltaEvent[]): {
  accepted_count: number;
  duplicate_count: number;
  quarantined_count: number;
  rejected_count: number;
  results: DeltaResolutionRecord[];
} {
  const nowMs = Date.now();
  const results: DeltaResolutionRecord[] = [];
  let accepted = 0;
  let duplicate = 0;
  let quarantined = 0;
  let rejected = 0;

  for (const raw of events.slice(0, 50)) {
    const idemp = String(raw?.idempotency_key || '').trim().slice(0, 96);
    const entityKey = `${raw?.entity_type || 'incident'}:${String(raw?.entity_id || 'unknown').trim().slice(0, 80)}`;
    const hlc: HybridLogicalClock = {
      wall_ms: Number(raw?.hlc?.wall_ms) || nowMs,
      logical: Math.max(0, Number(raw?.hlc?.logical) || 0),
      node_id: String(raw?.hlc?.node_id || raw?.origin_node_id || 'unknown').slice(0, 48),
    };

    if (!idemp || !raw?.event_id) {
      rejected += 1;
      results.push(
        pushResolution({
          event_id: String(raw?.event_id || 'missing'),
          idempotency_key: idemp || 'missing',
          entity_key: entityKey,
          origin_layer: raw?.origin_layer || 'edge_radio',
          outcome: 'rejected_replay',
          prev_effective_state: null,
          new_effective_state: 'unchanged',
          hlc,
          reason: 'Falta event_id o idempotency_key obligatorio.',
          resolved_at: nowEcIso(),
        })
      );
      continue;
    }

    // 1. Idempotency check (safe retries over flaky WAN / radio)
    if (seenIdempotencyKeys.has(idemp)) {
      duplicate += 1;
      const existing = seenIdempotencyKeys.get(idemp)!;
      results.push(
        pushResolution({
          ...existing,
          outcome: 'duplicate_ignored',
          reason: `Idempotencia aplicada: el evento ${idemp} ya fue procesado anteriormente.`,
          resolved_at: nowEcIso(),
        })
      );
      continue;
    }

    // 2. Clock skew defense (reject future wall_ms > 15 min)
    if (hlc.wall_ms > nowMs + MAX_FUTURE_SKEW_MS) {
      rejected += 1;
      const rec = pushResolution({
        event_id: raw.event_id,
        idempotency_key: idemp,
        entity_key: entityKey,
        origin_layer: raw.origin_layer,
        outcome: 'rejected_clock_skew',
        prev_effective_state: entityStates.get(entityKey)?.state || null,
        new_effective_state: entityStates.get(entityKey)?.state || 'unchanged',
        hlc,
        reason: 'Desfase de reloj futuro excede la ventana permitida (15 min).',
        resolved_at: nowEcIso(),
      });
      seenIdempotencyKeys.set(idemp, rec);
      results.push(rec);
      continue;
    }

    // 3. Anti-spoofing: check subnode revocation if registered
    const node = registeredSubnodes.find((n) => n.node_id === raw.origin_node_id);
    if (node && node.revoked) {
      rejected += 1;
      const rec = pushResolution({
        event_id: raw.event_id,
        idempotency_key: idemp,
        entity_key: entityKey,
        origin_layer: raw.origin_layer,
        outcome: 'rejected_rbac',
        prev_effective_state: entityStates.get(entityKey)?.state || null,
        new_effective_state: entityStates.get(entityKey)?.state || 'unchanged',
        hlc,
        reason: `Subnodo ${node.node_id} está revocado en la autoridad MAIN.`,
        resolved_at: nowEcIso(),
      });
      seenIdempotencyKeys.set(idemp, rec);
      results.push(rec);
      continue;
    }

    // 4. Hard AI/Bridge authority gate: Python A2A agent CANNOT verify identities or release critical cargo!
    const nextState = String(raw.next_state || '').trim();
    const nextLower = nextState.toLowerCase();
    const isRevocation = nextLower === 'revoked' || nextLower === 'identity_revoked';
    // A terminal state can never be reopened, so closing any entity is privileged.
    const isPrivilegedTransition =
      TERMINAL_STATES.has(nextLower) ||
      (raw.entity_type === 'identity' && nextLower.includes('verified')) ||
      (raw.entity_type === 'custody_lot' && nextLower === 'custody_released');

    if (raw.origin_layer === 'python_bridge' && isPrivilegedTransition && !raw.human_signed) {
      quarantined += 1;
      const rec = pushResolution({
        event_id: raw.event_id,
        idempotency_key: idemp,
        entity_key: entityKey,
        origin_layer: raw.origin_layer,
        outcome: 'quarantined_agent_authority',
        prev_effective_state: entityStates.get(entityKey)?.state || null,
        new_effective_state: 'agent_quarantine',
        hlc,
        reason:
          'Bloqueado: el bridge Python A2A no puede aprobar identidades ni liberar carga crítica sin firma humana/autoridad.',
        resolved_at: nowEcIso(),
      });
      seenIdempotencyKeys.set(idemp, rec);
      results.push(rec);
      continue;
    }

    // 5. RBAC enforcement on privileged transitions
    if (isPrivilegedTransition) {
      const roleEntry = RBAC_MATRIX.find((r) => r.role === raw.actor_role);
      const allowed = isRevocation
        ? roleEntry?.can_revoke
        : raw.entity_type === 'identity'
          ? roleEntry?.can_approve_identity
          : roleEntry?.can_release_cargo;
      if (!allowed) {
        rejected += 1;
        const rec = pushResolution({
          event_id: raw.event_id,
          idempotency_key: idemp,
          entity_key: entityKey,
          origin_layer: raw.origin_layer,
          outcome: 'rejected_rbac',
          prev_effective_state: entityStates.get(entityKey)?.state || null,
          new_effective_state: entityStates.get(entityKey)?.state || 'unchanged',
          hlc,
          reason: `Rol ${raw.actor_role} sin autorización RBAC para transición ${raw.next_state}.`,
          resolved_at: nowEcIso(),
        });
        // The key stays free: the same event may come back with a valid credential.
        results.push(rec);
        continue;
      }
    }

    // 6. Terminal state protection: never silently overwrite revocation or custody closure!
    const current = entityStates.get(entityKey);
    if (current && current.is_terminal && nextLower !== current.state.toLowerCase()) {
      rejected += 1;
      const rec = pushResolution({
        event_id: raw.event_id,
        idempotency_key: idemp,
        entity_key: entityKey,
        origin_layer: raw.origin_layer,
        outcome: 'rejected_terminal_state',
        prev_effective_state: current.state,
        new_effective_state: current.state,
        hlc,
        reason: `Estado terminal protegido (${current.state}): un delta offline no puede reabrir ni sobrescribir un cierre de custodia o revocación.`,
        resolved_at: nowEcIso(),
      });
      seenIdempotencyKeys.set(idemp, rec);
      results.push(rec);
      continue;
    }

    // 7. Causal ordering via HLC
    if (current && compareHlc(hlc, current.hlc) < 0) {
      rejected += 1;
      const rec = pushResolution({
        event_id: raw.event_id,
        idempotency_key: idemp,
        entity_key: entityKey,
        origin_layer: raw.origin_layer,
        outcome: 'rejected_stale_hlc',
        prev_effective_state: current.state,
        new_effective_state: current.state,
        hlc,
        reason: `Delta obsoleto según reloj lógico HLC (${hlc.wall_ms}:${hlc.logical} < ${current.hlc.wall_ms}:${current.hlc.logical}).`,
        resolved_at: nowEcIso(),
      });
      seenIdempotencyKeys.set(idemp, rec);
      results.push(rec);
      continue;
    }

    // Apply delta cleanly
    const isTerminal = TERMINAL_STATES.has(nextLower);
    entityStates.set(entityKey, {
      entity_key: entityKey,
      entity_type: raw.entity_type,
      entity_id: raw.entity_id,
      state: nextState,
      hlc,
      last_actor_role: raw.actor_role,
      last_origin_layer: raw.origin_layer,
      updated_at: nowEcIso(),
      is_terminal: isTerminal,
    });

    if (node) node.last_seen_at = new Date().toISOString();

    accepted += 1;
    const rec = pushResolution({
      event_id: raw.event_id,
      idempotency_key: idemp,
      entity_key: entityKey,
      origin_layer: raw.origin_layer,
      outcome: 'applied',
      prev_effective_state: current?.state || raw.prev_state || null,
      new_effective_state: raw.next_state,
      hlc,
      reason: raw.reason?.slice(0, 140) || 'Delta aplicado con orden causal HLC.',
      resolved_at: nowEcIso(),
    });
    seenIdempotencyKeys.set(idemp, rec);
    results.push(rec);
  }

  if (seenIdempotencyKeys.size > MAX_NONCE_CACHE) {
    const keys = Array.from(seenIdempotencyKeys.keys());
    for (let i = 0; i < keys.length - MAX_NONCE_CACHE; i += 1) {
      seenIdempotencyKeys.delete(keys[i]);
    }
  }

  return {
    accepted_count: accepted,
    duplicate_count: duplicate,
    quarantined_count: quarantined,
    rejected_count: rejected,
    results,
  };
}

// ---------------------------------------------------------------------------
// 3. Edge Extremo Compact Codec (SMS <=160B, LoRa <=220B, Packet-Radio)
// ---------------------------------------------------------------------------
const TYPE_CODE_MAP: Record<string, string> = {
  rescate: 'R',
  via: 'V',
  agua: 'A',
  refugio: 'S',
  insumos: 'I',
  ack_custodia: 'K',
};

const REVERSE_TYPE_MAP: Record<string, string> = {
  R: 'rescate',
  V: 'via',
  A: 'agua',
  S: 'refugio',
  I: 'insumos',
  K: 'ack_custodia',
};

export function encodeRadioFrame(input: {
  priority: 1 | 2 | 3 | 4 | 5;
  type: keyof typeof TYPE_CODE_MAP;
  province_code: string;
  node_short: string;
  ttl_minutes?: number;
  summary: string;
}): {
  frame: string;
  bytes: number;
  fits_sms_160: boolean;
  fits_lora_220: boolean;
  seq: string;
  expires_at_ec: string;
} {
  const prio = Math.min(Math.max(Math.round(Number(input.priority) || 3), 1), 5);
  const tCode = TYPE_CODE_MAP[input.type] || 'I';
  const prov = input.province_code.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'EC';
  const node = input.node_short.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'edge1';
  const seq = crypto.randomBytes(2).toString('hex').toUpperCase();
  const ttlMin = Math.min(Math.max(Math.round(Number(input.ttl_minutes) || 120), 5), 2880);
  const expEpochMin = Math.floor(Date.now() / 60000) + ttlMin;
  const cleanSummary = input.summary
    .replace(/[|\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

  const body = `AE1|${prio}|${tCode}|${prov}|${node}|${seq}|${expEpochMin.toString(36)}|${cleanSummary}`;
  const mac = shortHmacTag(body, 6).toUpperCase();
  const frame = `${body}|${mac}`;
  const bytes = Buffer.byteLength(frame, 'utf8');
  const expDate = new Date(expEpochMin * 60000 - 5 * 60 * 60 * 1000);

  return {
    frame,
    bytes,
    fits_sms_160: bytes <= 160,
    fits_lora_220: bytes <= 220,
    seq,
    expires_at_ec: `${expDate.toISOString().slice(0, 19)}-05:00`,
  };
}

export function decodeRadioFrame(frame: string): {
  valid: boolean;
  ack_frame: string;
  status: 'OK' | 'DUP' | 'EXP' | 'BAD';
  parsed: Record<string, unknown> | null;
  reason: string;
} {
  const clean = frame.trim();
  const parts = clean.split('|');
  if (parts.length !== 9 || parts[0] !== 'AE1') {
    return {
      valid: false,
      status: 'BAD',
      ack_frame: 'AE1ACK|0000|BAD|0',
      parsed: null,
      reason: 'Formato de trama inválido (esperado AE1 con 9 campos).',
    };
  }

  const [, prioStr, tCode, prov, node, seq, expB36, summary, mac] = parts;
  const body = parts.slice(0, 8).join('|');
  const expectedMac = shortHmacTag(body, 6).toUpperCase();
  const macMatch =
    mac.length === expectedMac.length &&
    crypto.timingSafeEqual(Buffer.from(mac.toUpperCase()), Buffer.from(expectedMac));

  if (!macMatch) {
    return {
      valid: false,
      status: 'BAD',
      ack_frame: `AE1ACK|${seq}|BAD|${Math.floor(Date.now() / 1000).toString(36)}`,
      parsed: null,
      reason: 'Tag HMAC truncado inválido (trama alterada o nodo no autorizado).',
    };
  }

  const expEpochMin = parseInt(expB36, 36);
  const nowEpochMin = Math.floor(Date.now() / 60000);
  if (!Number.isFinite(expEpochMin) || expEpochMin < nowEpochMin) {
    return {
      valid: false,
      status: 'EXP',
      ack_frame: `AE1ACK|${seq}|EXP|${nowEpochMin.toString(36)}`,
      parsed: { seq, prov, node },
      reason: 'Ventana TTL expirada en tránsito intermitente.',
    };
  }

  const dedupeKey = `${node}:${seq}`;
  if (seenRadioSeqs.has(dedupeKey)) {
    return {
      valid: true,
      status: 'DUP',
      ack_frame: `AE1ACK|${seq}|DUP|${nowEpochMin.toString(36)}`,
      parsed: { priority: Number(prioStr), type: REVERSE_TYPE_MAP[tCode] || 'insumos', prov, node, seq, summary },
      reason: 'Trama duplicada (reintento de radio); ACK emitido sin duplicar registro.',
    };
  }

  seenRadioSeqs.set(dedupeKey, { at: Date.now(), ack: 'OK' });
  if (seenRadioSeqs.size > MAX_NONCE_CACHE) {
    const firstKey = seenRadioSeqs.keys().next().value;
    if (firstKey) seenRadioSeqs.delete(firstKey);
  }

  return {
    valid: true,
    status: 'OK',
    ack_frame: `AE1ACK|${seq}|OK|${nowEpochMin.toString(36)}`,
    parsed: {
      priority: Number(prioStr),
      type: REVERSE_TYPE_MAP[tCode] || 'insumos',
      province_code: prov,
      node_short: node,
      seq,
      summary,
      bytes: Buffer.byteLength(clean, 'utf8'),
    },
    reason: 'Trama autenticada, vigente y aceptada para despacho/triage.',
  };
}

// ---------------------------------------------------------------------------
// 4. Last-Mile Physical Delivery Custody Chain (QR compatible redir.page / 66qrcode)
// ---------------------------------------------------------------------------
function makeCustodyReceipt(input: {
  seq: number;
  status: CustodyStatus;
  prev_hash: string;
  actor_role: FederatedRole;
  actor_id: string;
  location_label: string;
  note: string;
}): CustodyReceiptStep {
  const recordedAtEc = nowEcIso();
  const base = `${input.seq}|${input.status}|${input.prev_hash}|${input.actor_role}|${input.actor_id}|${input.location_label}|${recordedAtEc}`;
  const receiptHash = sha256Hex(base);
  const signatureHmac = crypto
    .createHmac('sha256', edgeHmacSecret)
    .update(receiptHash, 'utf8')
    .digest('hex');

  return {
    seq: input.seq,
    status: input.status,
    prev_hash: input.prev_hash,
    receipt_hash: receiptHash,
    actor_role: input.actor_role,
    actor_id: input.actor_id.slice(0, 64),
    location_label: input.location_label.slice(0, 100),
    note: input.note.slice(0, 160),
    recorded_at_ec: recordedAtEc,
    signature_hmac: signatureHmac,
  };
}

export async function createCustodyLot(input: {
  cargo_summary: string;
  origin_center: string;
  destination_center: string;
  actor_role: FederatedRole;
  actor_id: string;
  severity?: SeverityTier;
}): Promise<{ lot: CustodyLotRecord; qr_svg: string; canonical_path: string }> {
  const lotCode = `LOT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const slug = `lote-${lotCode.toLowerCase()}`;
  const severity =
    input.severity || classifySeverityTriage({ text: input.cargo_summary }).severity;
  const firstReceipt = makeCustodyReceipt({
    seq: 1,
    status: 'created',
    prev_hash: 'GENESIS',
    actor_role: input.actor_role,
    actor_id: input.actor_id || input.actor_role,
    location_label: input.origin_center,
    note: `Apertura de custodia: ${input.cargo_summary.slice(0, 90)}`,
  });

  const lot: CustodyLotRecord = {
    lot_id: lotCode,
    qr_code_slug: slug,
    cargo_summary: input.cargo_summary.trim().slice(0, 140),
    origin_center: input.origin_center.trim().slice(0, 100),
    destination_center: input.destination_center.trim().slice(0, 100),
    severity,
    current_status: 'created',
    created_at: nowEcIso(),
    receipts: [firstReceipt],
  };

  custodyLots.set(lotCode, lot);
  const canonicalPath = `/#lote-${slug}`;
  const qrPayload = `https://app.ayudaecuador.online${canonicalPath}?h=${firstReceipt.receipt_hash.slice(0, 16)}`;
  const qrSvg = await QRCode.toString(qrPayload, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 220,
    color: { dark: '#23211c', light: '#fffdf9' },
  });

  return { lot, qr_svg: qrSvg, canonical_path: canonicalPath };
}

export function transitionCustodyLot(input: {
  lot_id: string;
  next_status: CustodyStatus;
  actor_role: FederatedRole;
  actor_id: string;
  location_label: string;
  note: string;
}): CustodyLotRecord {
  const lot = custodyLots.get(input.lot_id.trim().toUpperCase());
  if (!lot) {
    throw new Error('Lote de custodia no encontrado.');
  }
  const allowedNext = ALLOWED_CUSTODY_TRANSITIONS[lot.current_status] || [];
  if (!allowedNext.includes(input.next_status)) {
    throw new Error(
      `Transición bloqueada: no se puede pasar de ${lot.current_status} a ${input.next_status}. Flujo permitido: ${allowedNext.join(', ') || 'ninguno (estado terminal)'}.`
    );
  }
  if (input.next_status === 'delivered_verified' || input.next_status === 'revoked') {
    const rbac = RBAC_MATRIX.find((r) => r.role === input.actor_role);
    const ok = input.next_status === 'revoked' ? rbac?.can_revoke : rbac?.can_release_cargo;
    if (!ok) {
      throw new Error(
        `Rol ${input.actor_role} no autorizado para cerrar entrega o revocar este lote.`
      );
    }
  }

  const prevReceipt = lot.receipts[lot.receipts.length - 1];
  const nextReceipt = makeCustodyReceipt({
    seq: prevReceipt.seq + 1,
    status: input.next_status,
    prev_hash: prevReceipt.receipt_hash,
    actor_role: input.actor_role,
    actor_id: input.actor_id || input.actor_role,
    location_label: input.location_label || lot.destination_center,
    note: input.note || `Cambio a ${input.next_status}`,
  });

  lot.receipts.push(nextReceipt);
  lot.current_status = input.next_status;

  // Mirror terminal closure into MAIN entityStates so stale offline deltas can never reopen it!
  if (input.next_status === 'delivered_verified' || input.next_status === 'revoked') {
    const key = `custody_lot:${lot.lot_id}`;
    entityStates.set(key, {
      entity_key: key,
      entity_type: 'custody_lot',
      entity_id: lot.lot_id,
      state: input.next_status,
      hlc: { wall_ms: Date.now(), logical: nextReceipt.seq, node_id: 'main-ec-01' },
      last_actor_role: input.actor_role,
      last_origin_layer: 'main',
      updated_at: nextReceipt.recorded_at_ec,
      is_terminal: true,
    });
  }

  return lot;
}

export function getFederatedTopologySnapshot() {
  return {
    architecture_version: '2026.2-COE',
    timezone: 'America/Guayaquil (UTC-5)',
    rbac_matrix: RBAC_MATRIX,
    severity_sla_table: SEVERITY_SLA_TABLE,
    failure_modes: FAILURE_MODES_MATRIX,
    subnodes: registeredSubnodes,
  };
}

export function getFederatedOperationalState() {
  return {
    entity_states: Array.from(entityStates.values()).sort((a, b) => b.hlc.wall_ms - a.hlc.wall_ms),
    resolution_log: resolutionLog.slice(0, 40),
    custody_lots: Array.from(custodyLots.values()).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    ),
    subnodes: registeredSubnodes,
    stats: {
      tracked_entities: entityStates.size,
      idempotency_keys_cached: seenIdempotencyKeys.size,
      radio_seqs_cached: seenRadioSeqs.size,
      custody_lots_count: custodyLots.size,
    },
  };
}
