export type NeedCategory =
  | 'agua'
  | 'alimentos'
  | 'medicina'
  | 'ropa'
  | 'voluntarios'
  | 'logistica'
  | 'rescate'
  | 'energia'
  | 'albergue'
  | 'saneamiento'
  | 'salud_mental'
  | 'conectividad'
  | 'veterinaria';

export type EmergencyTypeId =
  | 'inundaciones'
  | 'deslizamientos'
  | 'actividad_volcanica'
  | 'sismo'
  | 'incendios_forestales'
  | 'energia_contingencia'
  | 'sanitaria'
  | 'otra';

export type EmergencyStatus =
  | 'pendiente_validacion'
  | 'activa_verificada'
  | 'en_monitoreo'
  | 'cerrada'
  | 'rechazada';

export type EmergencyAlertLevel = 'roja' | 'naranja' | 'amarilla' | 'blanca' | 'informativa';

export interface EmergencySourceRef {
  label: string;
  url: string;
  added_at: string;
}

export interface FederatedMediaRef {
  url: string;
  thumb_url?: string;
  caption?: string;
  source?: string;
  relevance?: number;
}

export interface RegisteredEmergency {
  id: string;
  code: string;
  title: string;
  category: EmergencyTypeId;
  alert_level: EmergencyAlertLevel;
  status: EmergencyStatus;
  provinces: string[];
  cantons: string;
  issuing_org: string;
  summary: string;
  event_date: string;
  sources: EmergencySourceRef[];
  recommended_categories: NeedCategory[];
  submitted_by_role: string;
  validated_by_role: string | null;
  validation_note: string | null;
  created_at: string;
  updated_at: string;
  media?: FederatedMediaRef[];
  photos?: FederatedMediaRef[];
}

export type FactCheckMediaKind = 'url' | 'imagen' | 'documento' | 'texto';

export type FactCheckVerdict =
  | 'en_revision'
  | 'verificado_real'
  | 'parcialmente_cierto'
  | 'fuera_de_contexto'
  | 'falso_manipulado';

export interface FactCheckAiAnalysis {
  risk_signal: 'bajo' | 'medio' | 'alto';
  observed_cues: string[];
  recommended_verdict: FactCheckVerdict;
  verification_questions: string[];
  summary: string;
  latency_ms: number;
}

export interface FactCheckItem {
  id: string;
  folio: string;
  headline: string;
  claim_summary: string;
  media_kind: FactCheckMediaKind;
  platform: string;
  source_url: string;
  file_name: string | null;
  file_mime: string | null;
  file_size_bytes: number | null;
  content_sha256: string;
  image_preview_data_url: string | null;
  province: string;
  emergency_id: string | null;
  verdict: FactCheckVerdict;
  explanation: string;
  reference_sources: EmergencySourceRef[];
  duplicate_of_folio: string | null;
  ai_analysis: FactCheckAiAnalysis | null;
  submitted_by_name: string;
  reviewed_by_role: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export type EntitySector = 'publico' | 'privado' | 'ciudadano' | 'ong';

export type DonorActorType = 'persona' | 'empresa' | 'organizacion';

export type DonorIntentType =
  | 'donar_bienes'
  | 'ofrecer_transporte'
  | 'equipo_rescate'
  | 'energia_conectividad'
  | 'voluntariado'
  | 'cuidado_animal';

export type DonationTrackingStatus =
  | 'comprometido'
  | 'almacenado'
  | 'en_transito'
  | 'recibido_en_destino'
  | 'entregado'
  | 'verificado';

export interface PreviewNeed {
  category: NeedCategory;
  item_name: string;
  urgency: 'critica' | 'alta' | 'media' | 'cubierta';
  quantity_needed: string;
}

export type CenterOperationalStatus =
  | 'activo'
  | 'casi_lleno'
  | 'saturado'
  | 'cerrado_temporal'
  | 'reubicado';

export type VerificationTier =
  | 'oficial'
  | 'centro'
  | 'medio'
  | 'ciudadano'
  | 'por_confirmar';

export interface RelocationRecord {
  from_address: string;
  to_address: string;
  changed_at: string;
  note?: string;
}

export interface PreviewCenter {
  slug: string;
  name: string;
  entity_type: string;
  sector: EntitySector;
  province: string;
  canton: string;
  address_line: string;
  operating_hours: string;
  operational_status: CenterOperationalStatus;
  capacity_level: 'alta' | 'media' | 'limitada';
  latitude: number;
  longitude: number;
  public_phone?: string;
  official_source_url?: string;
  source_label?: string;
  verification_tier?: VerificationTier;
  last_confirmed_at?: string;
  ttl_hours?: number;
  relocation_history?: RelocationRecord[];
  emergency_types: EmergencyTypeId[];
  accepted_types: NeedCategory[];
  needs: PreviewNeed[];
  updates: { type: string; time: string; message: string }[];
  media?: FederatedMediaRef[];
  photos?: FederatedMediaRef[];
}

export const SECTOR_PRIORITY_ORDER: Record<EntitySector, number> = {
  publico: 0,
  privado: 1,
  ong: 2,
  ciudadano: 3,
};

export function sortCentersByHierarchy(centers: PreviewCenter[]): PreviewCenter[] {
  const statusScore = (s: CenterOperationalStatus) => {
    if (s === 'activo') return 0;
    if (s === 'casi_lleno') return 1;
    if (s === 'reubicado') return 2;
    if (s === 'saturado') return 3;
    return 4;
  };
  return [...centers].sort((a, b) => {
    const rankDiff = (SECTOR_PRIORITY_ORDER[a.sector] ?? 9) - (SECTOR_PRIORITY_ORDER[b.sector] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const officialDiff = (a.official_source_url ? 0 : 1) - (b.official_source_url ? 0 : 1);
    if (officialDiff !== 0) return officialDiff;
    const stDiff = statusScore(a.operational_status) - statusScore(b.operational_status);
    if (stDiff !== 0) return stDiff;
    return a.province.localeCompare(b.province, 'es');
  });
}

export interface DonorOriginOption {
  id: string;
  label: string;
  lat: number;
  lng: number;
}

export interface NeedCategorySpec {
  id: NeedCategory;
  label: string;
  examples: string;
}

export const NEED_CATEGORIES: NeedCategorySpec[] = [
  { id: 'agua', label: 'Agua segura', examples: 'Botellones, pastillas potabilizadoras, filtros' },
  { id: 'alimentos', label: 'Alimentos', examples: 'No perecibles, fórmula infantil, kits familiares' },
  { id: 'medicina', label: 'Medicina e insumos', examples: 'Primeros auxilios, sales, insulina, repelente' },
  { id: 'albergue', label: 'Albergue y descanso', examples: 'Carpas, colchonetas, cobijas térmicas, lonas' },
  { id: 'saneamiento', label: 'Higiene y saneamiento', examples: 'Pañales, cloro, kits de aseo, baños portátiles' },
  { id: 'ropa', label: 'Ropa y calzado', examples: 'Botas de caucho, ponchos impermeables, abrigo' },
  { id: 'rescate', label: 'Equipos de rescate', examples: 'Chalecos, cuerdas, botes inflables, cascos, camillas' },
  { id: 'energia', label: 'Energía y combustible', examples: 'Generadores, baterías solares, linternas, diésel' },
  { id: 'conectividad', label: 'Conectividad y radios', examples: 'Radios VHF/UHF, Starlink, power banks, megáfonos' },
  { id: 'logistica', label: 'Transporte y logística', examples: 'Camionetas 4x4, camiones, estibas, cajas reforzadas' },
  { id: 'voluntarios', label: 'Voluntariado', examples: 'Paramédicos, brigadistas, clasificación, cocina' },
  { id: 'salud_mental', label: 'Salud mental', examples: 'Apoyo psicosocial, recreación infantil, contención' },
  { id: 'veterinaria', label: 'Cuidado animal', examples: 'Balanceado, agua para mascotas, transportadoras, curaciones' },
];

export const NEED_CATEGORY_LABEL: Record<NeedCategory, string> = NEED_CATEGORIES.reduce(
  (acc, item) => {
    acc[item.id] = item.label;
    return acc;
  },
  {} as Record<NeedCategory, string>
);

export const ENTITY_SECTOR_LABELS: Record<EntitySector, string> = {
  publico: 'Público / GAD',
  privado: 'Privado / Empresa',
  ciudadano: 'Ciudadano / Parroquia',
  ong: 'ONG / Humanitaria',
};

export interface EmergencyCategorySpec {
  id: EmergencyTypeId;
  label: string;
  shortLabel: string;
}

// Neutral taxonomy ONLY — never hardcode guessed or stale crisis resolutions.
export const EMERGENCY_CATEGORIES: EmergencyCategorySpec[] = [
  { id: 'inundaciones', label: 'Lluvias e inundaciones', shortLabel: 'Inundaciones' },
  { id: 'deslizamientos', label: 'Deslizamientos y movimientos en masa', shortLabel: 'Deslizamientos' },
  { id: 'actividad_volcanica', label: 'Actividad volcánica', shortLabel: 'Volcánica' },
  { id: 'sismo', label: 'Evento sísmico', shortLabel: 'Sismo' },
  { id: 'incendios_forestales', label: 'Incendios forestales', shortLabel: 'Incendios' },
  { id: 'energia_contingencia', label: 'Contingencia energética / servicios', shortLabel: 'Energía / servicios' },
  { id: 'sanitaria', label: 'Emergencia sanitaria', shortLabel: 'Sanitaria' },
  { id: 'otra', label: 'Otra emergencia validada', shortLabel: 'Otra' },
];

export const EMERGENCY_CATEGORY_LABELS: Record<EmergencyTypeId, string> = EMERGENCY_CATEGORIES.reduce(
  (acc, item) => {
    acc[item.id] = item.label;
    return acc;
  },
  {} as Record<EmergencyTypeId, string>
);

export const EMERGENCY_STATUS_LABELS: Record<EmergencyStatus, string> = {
  pendiente_validacion: 'Pendiente de validación',
  activa_verificada: 'Activa y verificada',
  en_monitoreo: 'En monitoreo',
  cerrada: 'Cerrada',
  rechazada: 'Rechazada',
};

export const EMERGENCY_ALERT_LABELS: Record<EmergencyAlertLevel, string> = {
  roja: 'Alerta Roja',
  naranja: 'Alerta Naranja',
  amarilla: 'Alerta Amarilla',
  blanca: 'Alerta Blanca',
  informativa: 'Informativa',
};

export const FACT_CHECK_VERDICT_LABELS: Record<FactCheckVerdict, string> = {
  en_revision: 'En revisión',
  verificado_real: 'Verificado real',
  parcialmente_cierto: 'Parcialmente cierto',
  fuera_de_contexto: 'Fuera de contexto',
  falso_manipulado: 'Falso o manipulado',
};

export const ECUADOR_PROVINCES = [
  'Azuay',
  'Bolívar',
  'Cañar',
  'Carchi',
  'Chimborazo',
  'Cotopaxi',
  'El Oro',
  'Esmeraldas',
  'Galápagos',
  'Guayas',
  'Imbabura',
  'Loja',
  'Los Ríos',
  'Manabí',
  'Morona Santiago',
  'Napo',
  'Orellana',
  'Pastaza',
  'Pichincha',
  'Santa Elena',
  'Santo Domingo de los Tsáchilas',
  'Sucumbíos',
  'Tungurahua',
  'Zamora Chinchipe',
];

export const DONOR_INTENTS: { id: DonorIntentType; label: string; description: string; defaultCategories: NeedCategory[] }[] = [
  {
    id: 'donar_bienes',
    label: 'Donar insumos o bienes',
    description: 'Agua, alimentos, medicinas, ropa, kits de higiene o albergue.',
    defaultCategories: ['agua', 'alimentos', 'medicina', 'saneamiento', 'albergue', 'ropa'],
  },
  {
    id: 'ofrecer_transporte',
    label: 'Transporte y flota',
    description: 'Camionetas 4x4, camiones, bodegas temporales o logística de envío.',
    defaultCategories: ['logistica'],
  },
  {
    id: 'equipo_rescate',
    label: 'Equipos y soporte de rescate',
    description: 'Botas, cuerdas, botes, iluminación, cascos o brigadas técnicas.',
    defaultCategories: ['rescate', 'voluntarios'],
  },
  {
    id: 'energia_conectividad',
    label: 'Energía y comunicaciones',
    description: 'Generadores, paneles solares, radios VHF, baterías o internet móvil.',
    defaultCategories: ['energia', 'conectividad'],
  },
  {
    id: 'voluntariado',
    label: 'Voluntariado o salud',
    description: 'Paramédicos, psicólogos, clasificación de cajas o apoyo operativo.',
    defaultCategories: ['voluntarios', 'salud_mental'],
  },
  {
    id: 'cuidado_animal',
    label: 'Ayuda veterinaria / mascotas',
    description: 'Balanceado, atención veterinaria, jaulas o refugio temporal.',
    defaultCategories: ['veterinaria'],
  },
];

export const DONATION_STATUS_LABELS: Record<DonationTrackingStatus, string> = {
  comprometido: 'Comprometido',
  almacenado: 'Almacenado',
  en_transito: 'En tránsito',
  recibido_en_destino: 'Recibido en destino',
  entregado: 'Entregado',
  verificado: 'Verificado por QR',
};

export interface PriorityMatchItem {
  center_slug: string;
  center_name: string;
  sector: EntitySector;
  entity_type: string;
  province: string;
  canton: string;
  address_line: string;
  operating_hours: string;
  operational_status: PreviewCenter['operational_status'];
  capacity_level: PreviewCenter['capacity_level'];
  public_phone?: string;
  emergency_types: EmergencyTypeId[];
  matched_need?: PreviewNeed | null;
  priority_score: number;
  priority_band: 'critica' | 'alta' | 'media';
  reasons: string[];
}

export interface PublicDonationHistoryEntry {
  status: DonationTrackingStatus;
  timestamp: string;
}

export interface StaffDonationHistoryEntry extends PublicDonationHistoryEntry {
  note: string;
}

export interface PublicDonationQrConfirmation {
  confirmed_at: string;
  has_signature: boolean;
  source_mode: 'online' | 'offline_sync';
}

export interface StaffDonationQrConfirmation extends PublicDonationQrConfirmation {
  receiver_name: string;
  receiver_note: string | null;
  evidence_photo_sha256: string | null;
}

/** Lo que cualquiera puede consultar: sin nombres, notas libres ni huellas de evidencia. */
export interface DonationLot {
  folio: string;
  actor_type: DonorActorType;
  intent: DonorIntentType;
  category: NeedCategory;
  item_description: string;
  quantity: string;
  origin_province: string;
  target_center_slug: string;
  target_center_name: string;
  target_province: string;
  priority_score: number;
  priority_reason: string;
  status: DonationTrackingStatus;
  short_url: string;
  created_at: string;
  updated_at: string;
  history: PublicDonationHistoryEntry[];
  qr_confirmation?: PublicDonationQrConfirmation;
}

/** Vista interna para el equipo de entregas; nunca se devuelve sin credencial. */
export interface StaffDonationLot extends Omit<DonationLot, 'history' | 'qr_confirmation'> {
  donor_name: string;
  history: StaffDonationHistoryEntry[];
  qr_confirmation?: StaffDonationQrConfirmation;
}

export interface IntelligenceFeedEntry {
  id: string;
  source_name: string;
  source_kind: 'rss_oficial' | 'emergencia_validada' | 'verificacion_periodistica' | 'lnd_verificado';
  source_group?: 'publico' | 'privado' | 'verificacion';
  source_status: 'live_rss' | 'validated_registry';
  emergency_type: EmergencyTypeId;
  alert_level: EmergencyAlertLevel | 'monitoreo';
  province: string;
  title: string;
  summary: string;
  url: string;
  published_at: string;
  verdict?: FactCheckVerdict;
}

export type ReportPlatform =
  | 'x_twitter'
  | 'facebook'
  | 'tiktok'
  | 'instagram'
  | 'telegram'
  | 'youtube'
  | 'rss_oficial';

export type ReportStatus =
  | 'pending_review'
  | 'verified_published'
  | 'linked_to_center'
  | 'rejected';

export interface IntelligenceReportItem {
  id: string;
  title: string;
  summary: string;
  province: string;
  canton: string;
  source_url: string;
  platform: ReportPlatform;
  handle: string;
  reported_at: string;
  status: ReportStatus;
  suggested_tier: 'nacional' | 'provincial' | 'cantonal';
  ai_result?: {
    recommended_media_tier: string;
    detected_province: string;
    topic_category: string;
    urgency: string;
    rss_source_assessment: string;
    moderation_checklist: string[];
    url_valid: boolean;
    url_reason: string;
    latency_ms: number;
  };
}

export const DONOR_ORIGINS: DonorOriginOption[] = [
  { id: 'quito', label: 'Quito · Parque La Carolina', lat: -0.1837, lng: -78.4851 },
  { id: 'guayaquil', label: 'Guayaquil · Malecón 2000', lat: -2.1939, lng: -79.8812 },
  { id: 'manta', label: 'Manta · Puerto Pesquero', lat: -0.9498, lng: -80.7089 },
  { id: 'cuenca', label: 'Cuenca · Parque Calderón', lat: -2.8974, lng: -79.0045 },
  { id: 'ambato', label: 'Ambato · Parque Cevallos', lat: -1.2417, lng: -78.6197 },
  { id: 'esmeraldas', label: 'Esmeraldas · Las Palmas', lat: 0.9854, lng: -79.6582 },
];

// Sample centers intentionally removed for clean production.
// Only verified official sources (MTDH, Asamblea Nacional) and curated submissions enter the app.
export const VERIFIED_SAMPLE_CENTERS: PreviewCenter[] = [];

export const INITIAL_INTELLIGENCE_REPORTS: IntelligenceReportItem[] = [];

export interface PendingCenterRequest {
  id: string;
  name: string;
  entity_type: string;
  ruc_or_id: string;
  province: string;
  canton: string;
  address_line: string;
  operating_hours: string;
  latitude: number;
  longitude: number;
  representative_name: string;
  evidence_note: string;
  submitted_at: string;
  sri_check?: {
    valid: boolean;
    type: string;
    reason: string;
    source: string;
  };
  ai_triage?: {
    risk_level: string;
    suggested_action: string;
    geo_coherence: string;
    audit_note_draft: string;
    latency_ms: number;
  };
}

export interface OfficialBulletinItem {
  id: string;
  media_tier: 'nacional' | 'provincial' | 'cantonal';
  scope_label: string;
  organization: string;
  severity: 'informativo' | 'alerta' | 'urgente';
  title: string;
  body: string;
  published_at: string;
}

export const INITIAL_PENDING_REQUESTS: PendingCenterRequest[] = [];

export const INITIAL_BULLETINS: OfficialBulletinItem[] = [];
