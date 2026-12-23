import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  Layers,
  MapPin,
  Merge,
  Phone,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { CuratorTokenBar } from './CuratorTokenBar';
import ListSkeleton from './shell/ListSkeleton';
import { curatorAuthHeaders } from '../lib/curatorSession';

type IntakeFlow = 'centros' | 'necesidades' | 'vias_alertas';
type VerificationTier = 'oficial' | 'centro' | 'medio' | 'ciudadano' | 'por_confirmar';
type OntologyExtraField = 'none' | 'new_address' | 'alternate_route' | 'note';

interface OntologyStateDef {
  id: string;
  label: string;
  tone: 'normal' | 'warning' | 'critical' | 'terminal';
  is_terminal?: boolean;
}

interface OntologyActionDef {
  id: string;
  label: string;
  to_state: string;
  allowed_from?: string[];
  required_field?: OntologyExtraField;
  required_field_placeholder?: string;
  requires_double_confirm?: boolean;
  impact_check?: boolean;
  priority_order?: number;
}

interface OntologyEntityTypeDef {
  id: string;
  label: string;
  flow: IntakeFlow;
  default_ttl_hours: number;
  default_severity: string;
  initial_state: string;
  is_builtin: boolean;
  description: string;
  states: OntologyStateDef[];
  actions: OntologyActionDef[];
}

interface ImpactPreviewItem {
  code: string;
  title: string;
  category: string;
  province: string;
  city: string;
  current_state: string;
  relation: string;
  depth: number;
}

interface ImpactPreviewResult {
  item_code: string;
  target_state: string;
  severity: string;
  requires_double_confirm: boolean;
  confirm_reason: string | null;
  affected_items: ImpactPreviewItem[];
  recommended_field: OntologyExtraField;
  recommended_placeholder: string | null;
}

interface PendingActionModal {
  item: IntakeItem;
  action: OntologyActionDef;
  preview: ImpactPreviewResult | null;
  loadingPreview: boolean;
  fieldValue: string;
  doubleConfirmed: boolean;
  submitting: boolean;
  errorMsg: string | null;
}

interface IntakeItem {
  id: string;
  code: string;
  flow: IntakeFlow;
  category: string;
  title: string;
  summary: string;
  province: string;
  city: string;
  address_or_ref: string | null;
  public_contact: string | null;
  operating_hours: string | null;
  alternate_route: string | null;
  flyer_image_data_url: string | null;
  ocr_text: string | null;
  text_incomplete: boolean;
  noise_flag: string | null;
  sources: Array<{ url: string; label: string; added_at: string }>;
  last_confirmed_at: string;
  ttl_hours: number;
  hours_since_confirmed: number;
  is_stale: boolean;
  freshness_label: string;
  operational_status: string;
  curation_state: 'en_cola' | 'aprobado' | 'por_confirmar' | 'descartado';
  verification_tier: VerificationTier;
  relocation_history: Array<{ from_address: string; to_address: string; changed_at: string; note?: string }>;
  possible_duplicate_of: string | null;
  merged_from_ids: string[];
  curator_note: string | null;
}

interface OfflineQueuedReport {
  idempotency_key: string;
  raw_input: string;
  source_url: string;
  category?: string;
  address_or_ref: string;
  public_contact: string;
  note_tweet: string;
  ocr_text: string;
  flyer_image_data_url: string | null;
  created_at: string;
}

const OFFLINE_QUEUE_KEY = 'ayudaec_offline_intake_queue_v1';

const TIER_LABELS: Record<VerificationTier, string> = {
  oficial: 'Oficial',
  centro: 'Confirmado por centro',
  medio: 'Reportado por medio',
  ciudadano: 'Reportado por ciudadano',
  por_confirmar: 'Por confirmar',
};

const FALLBACK_STATE_LABELS: Record<string, string> = {
  activo: 'Activo',
  casi_lleno: 'Casi lleno',
  saturado: 'Saturado',
  cerrado_temporal: 'Cerrado temporal',
  reubicado: 'Reubicado',
  habilitada: 'Habilitada',
  paso_parcial: 'Paso parcial',
  cerrada_total: 'Cerrada total',
  en_evaluacion: 'En evaluación',
  vigente: 'Vigente',
  escalada: 'Crítica / Escalada',
  en_monitoreo: 'En monitoreo',
  levantada: 'Levantada',
  abierta: 'Abierta',
  en_atencion: 'En atención',
  parcial: 'Cubierta parcial',
  cubierta: 'Cubierta',
  sin_efecto: 'Sin efecto',
  en_pausa: 'En pausa',
  finalizado: 'Operación finalizada',
};

const RELATION_LABELS: Record<string, string> = {
  conecta_a: 'conecta a',
  abastece_a: 'abastece a',
  afecta_a: 'afecta a',
  depende_de: 'depende de',
  ubicado_en: 'ubicado en',
};

const SEVERITY_SHORT: Record<string, string> = {
  P1_vida_rescate: 'P1',
  P2_puentes_vias: 'P2',
  P3_agua_salud: 'P3',
  P4_refugio: 'P4',
  P5_insumos: 'P5',
};

function readOfflineQueue(): OfflineQueuedReport[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(items: OfflineQueuedReport[]) {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items));
  } catch {
    /* quota ignored */
  }
}

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1080;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.onerror = () => reject(new Error('No se pudo leer la imagen.'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Error leyendo el archivo.'));
    reader.readAsDataURL(file);
  });
}

function formatUtc5(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('es-EC', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'America/Guayaquil',
  }).format(d);
}

export function QuickIntakeHub({
  actorRole,
  onGoPhase2,
  onOpenOntology,
}: {
  actorRole: string;
  onGoPhase2?: () => void;
  onOpenOntology?: () => void;
}) {
  const [sessionRole, setSessionRole] = useState('public');
  const canCurate = ['super_admin', 'coordinator', 'official_media', 'field_reporter'].includes(actorRole)
    || ['super_admin', 'coordinator', 'official_media', 'field_reporter'].includes(sessionRole);

  const [rawInput, setRawInput] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [addressRef, setAddressRef] = useState('');
  const [publicContact, setPublicContact] = useState('');
  const [noteTweet, setNoteTweet] = useState('');
  const [ocrText, setOcrText] = useState('');
  const [flyerPreview, setFlyerPreview] = useState<string | null>(null);
  const [showExtras, setShowExtras] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [offlineQueue, setOfflineQueue] = useState<OfflineQueuedReport[]>(() => readOfflineQueue());
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  const [entityTypes, setEntityTypes] = useState<OntologyEntityTypeDef[]>([]);
  const [items, setItems] = useState<IntakeItem[]>([]);
  const [counts, setCounts] = useState({
    en_cola: 0,
    aprobado: 0,
    por_confirmar: 0,
    descartado: 0,
    stale: 0,
    centros: 0,
    necesidades: 0,
    vias_alertas: 0,
  });
  const [flowFilter, setFlowFilter] = useState<'all' | IntakeFlow>('all');
  const [stateFilter, setStateFilter] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<PendingActionModal | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [queueQuery, setQueueQuery] = useState('');

  const typesById = useMemo(() => {
    const map = new Map<string, OntologyEntityTypeDef>();
    for (const t of entityTypes) map.set(t.id, t);
    return map;
  }, [entityTypes]);

  const getTypeDef = useCallback(
    (category: string): OntologyEntityTypeDef | null => {
      return typesById.get(category) || null;
    },
    [typesById]
  );

  const getStateLabelFor = useCallback(
    (category: string, stateId: string): string => {
      const def = getTypeDef(category);
      const found = def?.states.find((s) => s.id === stateId);
      if (found) return found.label;
      return FALLBACK_STATE_LABELS[stateId] || stateId.replace(/_/g, ' ');
    },
    [getTypeDef]
  );

  const loadSchema = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/ontology/schema');
      if (res.ok) {
        const d = await res.json();
        if (Array.isArray(d.types)) setEntityTypes(d.types);
      }
    } catch {
      /* offline fallback keeps existing schema */
    }
  }, []);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (flowFilter !== 'all') params.set('flow', flowFilter);
      if (stateFilter !== 'all') params.set('curation_state', stateFilter);
      const res = await fetch(`/api/v1/intake?${params.toString()}`, {
        headers: curatorAuthHeaders(),
      });
      if (res.ok) {
        const d = await res.json();
        setItems(d.items || []);
        if (d.counts) setCounts(d.counts);
      }
    } catch {
      setError('Sin conexión para actualizar la cola. Tus reportes nuevos se guardarán en el celular.');
    } finally {
      setLoading(false);
    }
    // Al entrar o salir de la credencial cambia lo que el servidor deja ver.
  }, [flowFilter, stateFilter, sessionRole]);

  useEffect(() => {
    loadSchema();
  }, [loadSchema]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  const flushOfflineQueue = useCallback(async () => {
    const queue = readOfflineQueue();
    if (queue.length === 0) return;
    const remaining: OfflineQueuedReport[] = [];
    let sent = 0;
    for (const q of queue) {
      try {
        const res = await fetch('/api/v1/intake', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': q.idempotency_key,
          },
          body: JSON.stringify(q),
        });
        if (res.ok) sent += 1;
        else remaining.push(q);
      } catch {
        remaining.push(q);
      }
    }
    saveOfflineQueue(remaining);
    setOfflineQueue(remaining);
    if (sent > 0) {
      setFeedback(`Se sincronizaron ${sent} reporte(s) guardados offline.`);
      await loadItems();
    }
  }, [loadItems]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      flushOfflineQueue();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [flushOfflineQueue]);

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const compressed = await compressImageToDataUrl(file);
      setFlyerPreview(compressed);
      setShowExtras(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo comprimir el flyer.');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!rawInput.trim() && !flyerPreview && !ocrText.trim()) {
      setError('Pega un enlace, un mensaje corto o adjunta una foto del flyer.');
      return;
    }

    const idemKey = `intake_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const urlMatch = rawInput.match(/https?:\/\/[^\s<>'"]+/i);
    const payload: OfflineQueuedReport = {
      idempotency_key: idemKey,
      raw_input: rawInput.trim(),
      source_url: urlMatch ? urlMatch[0] : '',
      category: selectedCategory || undefined,
      address_or_ref: addressRef.trim(),
      public_contact: publicContact.trim(),
      note_tweet: noteTweet.trim(),
      ocr_text: ocrText.trim(),
      flyer_image_data_url: flyerPreview,
      created_at: new Date().toISOString(),
    };

    if (!navigator.onLine) {
      const next = [payload, ...readOfflineQueue()];
      saveOfflineQueue(next);
      setOfflineQueue(next);
      setRawInput('');
      setSelectedCategory('');
      setAddressRef('');
      setPublicContact('');
      setNoteTweet('');
      setOcrText('');
      setFlyerPreview(null);
      setFeedback('Sin señal: guardado en tu celular. Se enviará automáticamente al volver la conexión.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/v1/intake', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idemKey,
        },
        body: JSON.stringify(payload),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo enviar el reporte.');
        return;
      }
      setRawInput('');
      setSelectedCategory('');
      setAddressRef('');
      setPublicContact('');
      setNoteTweet('');
      setOcrText('');
      setFlyerPreview(null);
      if (fileRef.current) fileRef.current.value = '';
      setFeedback(
        d.item?.noise_flag
          ? `Filtrado automático como ruido (${d.item.noise_flag}).`
          : d.item?.possible_duplicate_of
            ? `Recibido (${d.item.code}). Posible duplicado de ${d.item.possible_duplicate_of} (no fusionado solo).`
            : `Recibido (${d.item.code}) en la cola de curación humana.`
      );
      await loadItems();
    } catch {
      const next = [payload, ...readOfflineQueue()];
      saveOfflineQueue(next);
      setOfflineQueue(next);
      setRawInput('');
      setFlyerPreview(null);
      setFeedback('Conexión inestable: guardado en el dispositivo para sincronizar luego.');
    } finally {
      setSubmitting(false);
    }
  }

  async function runAction(
    id: string,
    body: Record<string, unknown>,
    okMsg: string,
    fallbackContext?: { item: IntakeItem; action: OntologyActionDef }
  ): Promise<boolean> {
    setError(null);
    setFeedback(null);
    const res = await fetch(`/api/v1/intake/${id}/action`, {
      method: 'POST',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const d = await res.json();
    if (res.status === 409 && d.requires_double_confirm && fallbackContext) {
      setPendingAction({
        item: fallbackContext.item,
        action: fallbackContext.action,
        preview: d.impact_preview || null,
        loadingPreview: false,
        fieldValue: '',
        doubleConfirmed: false,
        submitting: false,
        errorMsg: d.error || null,
      });
      return false;
    }
    if (!res.ok) {
      setError(d.error || 'No se pudo aplicar la acción.');
      return false;
    }
    setFeedback(okMsg);
    setPendingAction(null);
    await loadItems();
    return true;
  }

  async function handleActionClick(item: IntakeItem, action: OntologyActionDef) {
    setError(null);
    setFeedback(null);
    const needsPanel =
      Boolean(action.impact_check) ||
      Boolean(action.requires_double_confirm) ||
      Boolean(action.required_field && action.required_field !== 'none');

    if (!needsPanel) {
      await runAction(
        item.id,
        { action: 'transition_state', target_state: action.to_state },
        `${item.code}: ${action.label}.`,
        { item, action }
      );
      return;
    }

    // Toggle off if already open on same card & action
    if (pendingAction?.item.id === item.id && pendingAction.action.id === action.id) {
      setPendingAction(null);
      return;
    }

    setPendingAction({
      item,
      action,
      preview: null,
      loadingPreview: true,
      fieldValue: '',
      doubleConfirmed: false,
      submitting: false,
      errorMsg: null,
    });

    try {
      const res = await fetch('/api/v1/ontology/impact-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_id: item.id, target_state: action.to_state }),
      });
      if (res.ok) {
        const d = await res.json();
        setPendingAction((prev) =>
          prev && prev.item.id === item.id && prev.action.id === action.id
            ? { ...prev, preview: d.impact_preview || null, loadingPreview: false }
            : prev
        );
      } else {
        setPendingAction((prev) =>
          prev && prev.item.id === item.id && prev.action.id === action.id
            ? { ...prev, loadingPreview: false }
            : prev
        );
      }
    } catch {
      setPendingAction((prev) =>
        prev && prev.item.id === item.id && prev.action.id === action.id
          ? { ...prev, loadingPreview: false }
          : prev
      );
    }
  }

  async function confirmPendingAction() {
    if (!pendingAction) return;
    const { item, action, preview, fieldValue, doubleConfirmed } = pendingAction;
    const reqField = action.required_field && action.required_field !== 'none'
      ? action.required_field
      : preview?.recommended_field && preview.recommended_field !== 'none'
        ? preview.recommended_field
        : 'none';
    const needsDouble = Boolean(action.requires_double_confirm) || Boolean(preview?.requires_double_confirm);

    if (reqField !== 'none' && !fieldValue.trim()) {
      setPendingAction((prev) =>
        prev ? { ...prev, errorMsg: 'Completa el campo obligatorio antes de confirmar.' } : prev
      );
      return;
    }
    if (needsDouble && !doubleConfirmed) {
      setPendingAction((prev) =>
        prev ? { ...prev, errorMsg: 'Marca la confirmación humana para aplicar este cambio crítico.' } : prev
      );
      return;
    }

    setPendingAction((prev) => (prev ? { ...prev, submitting: true, errorMsg: null } : prev));
    const payload: Record<string, unknown> = {
      action: 'transition_state',
      target_state: action.to_state,
      double_confirmed: needsDouble ? doubleConfirmed : undefined,
    };
    if (reqField === 'new_address') payload.new_address = fieldValue.trim();
    else if (reqField === 'alternate_route') payload.alternate_route = fieldValue.trim();
    else if (reqField === 'note') payload.note = fieldValue.trim();

    const ok = await runAction(
      item.id,
      payload,
      `${item.code} actualizado a «${getStateLabelFor(item.category, action.to_state)}».`,
      { item, action }
    );
    if (!ok) {
      setPendingAction((prev) => (prev ? { ...prev, submitting: false } : prev));
    }
  }

  const visibleCount = useMemo(() => items.length, [items]);
  const queueItems = useMemo(() => {
    const q = queueQuery.trim().toLowerCase();
    return items.filter((item) => {
      const pending = item.curation_state === 'en_cola' || item.curation_state === 'por_confirmar';
      if (stateFilter === 'all' && !pending) return false;
      if (stateFilter !== 'all' && item.curation_state !== stateFilter) return false;
      if (!q) return true;
      return `${item.title} ${item.code} ${item.province} ${item.city} ${item.summary}`.toLowerCase().includes(q);
    });
  }, [items, queueQuery, stateFilter]);
  const selectedItem = queueItems.find((item) => item.id === selectedItemId) || queueItems[0] || null;
  const approvedDirectory = useMemo(
    () => items.filter((item) => item.curation_state === 'aprobado'),
    [items]
  );

  function reviewNextItem() {
    if (queueItems.length === 0) return;
    const currentId = selectedItemId || selectedItem?.id || queueItems[0].id;
    const idx = queueItems.findIndex((item) => item.id === currentId);
    const next = queueItems[(idx >= 0 ? idx + 1 : 0) % queueItems.length];
    setSelectedItemId(next.id);
    setPendingAction(null);
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1 max-w-3xl">
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
            Reportar en 1 minuto y cola de curación
          </h2>
          <p className="text-sm text-[var(--ink-secondary)]">
            Pega un enlace (X, Facebook, WhatsApp), un texto suelto o la foto de un flyer. Sin cédula, sin RUC y sin coordenadas obligatorias.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {onOpenOntology && (
            <button
              type="button"
              onClick={onOpenOntology}
              className="min-h-[44px] inline-flex items-center font-medium text-[var(--ink-secondary)] hover:text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
            >
              Configurar tipos y acciones →
            </button>
          )}
          {onGoPhase2 && (
            <button
              type="button"
              onClick={onGoPhase2}
              className="min-h-[44px] inline-flex items-center font-medium text-[var(--accent)] hover:underline whitespace-nowrap cursor-pointer"
            >
              ¿Personas desaparecidas? Fase 2 →
            </button>
          )}
        </div>
      </div>

      {/* Zero-friction single-field form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="quick-intake-input" className="text-sm font-semibold text-[var(--ink-primary)]">
            Enlace, texto o referencia barrial
          </label>
          {!isOnline && (
            <span className="inline-flex items-center gap-1 text-sm font-medium text-amber-700 dark:text-amber-300">
              <WifiOff className="w-3.5 h-3.5" /> Modo offline
            </span>
          )}
        </div>

        <textarea
          id="quick-intake-input"
          rows={3}
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          placeholder='Ej. "Acopio en Acacias MZ-C2 Villa 4, frente a Mi Comisariato, reciben agua y botas. WhatsApp 099..." o pega solo el enlace https://x.com/...'
          className="w-full p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/30"
        />

        {flyerPreview && (
          <div className="flex items-start gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2.5">
            <img
              src={flyerPreview}
              alt="Vista previa del flyer comprimido"
              className="w-20 h-20 object-cover rounded-md shrink-0"
            />
            <div className="flex-1 min-w-0 space-y-1">
              <p className="text-sm font-medium text-[var(--ink-primary)]">Flyer adjunto (comprimido para mala señal)</p>
              <p className="text-sm text-[var(--ink-secondary)]">
                Opcionalmente transcribe abajo datos clave si el OCR automático aún no está activo en el servidor.
              </p>
              <button
                type="button"
                onClick={() => {
                  setFlyerPreview(null);
                  if (fileRef.current) fileRef.current.value = '';
                }}
                className="text-sm text-rose-700 dark:text-rose-300 underline cursor-pointer"
              >
                Quitar imagen
              </button>
            </div>
          </div>
        )}

        {showExtras && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
            {entityTypes.length > 0 && (
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                aria-label="Tipo operativo opcional"
                className="min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)] sm:col-span-2"
              >
                <option value="">Detectar tipo automáticamente</option>
                {entityTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} ({t.default_ttl_hours} h TTL)
                  </option>
                ))}
              </select>
            )}
            <input
              value={addressRef}
              onChange={(e) => setAddressRef(e.target.value)}
              placeholder='Referencia exacta (ej. "detrás de Latitud Cero")'
              className="min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
            <input
              value={publicContact}
              onChange={(e) => setPublicContact(e.target.value)}
              placeholder="WhatsApp / teléfono público del centro (opcional)"
              className="min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
            <textarea
              rows={2}
              value={noteTweet}
              onChange={(e) => setNoteTweet(e.target.value)}
              placeholder="Texto completo si el post de X viene cortado (note_tweet)"
              className="p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
            <textarea
              rows={2}
              value={ocrText}
              onChange={(e) => setOcrText(e.target.value)}
              placeholder="Texto leído del flyer (OCR / confirmación manual)"
              className="p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleFileChange}
              className="hidden"
              id="flyer-upload-input"
            />
            <label
              htmlFor="flyer-upload-input"
              className="min-h-[44px] px-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm font-medium text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--surface-subtle)]"
            >
              <ImageIcon className="w-4 h-4 text-[var(--accent)]" />
              Subir flyer
            </label>
            <button
              type="button"
              onClick={() => setShowExtras((s) => !s)}
              className="min-h-[44px] px-3 text-sm font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              {showExtras ? 'Ocultar campos opcionales' : '+ Detalles opcionales'}
            </button>
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="min-h-[44px] px-5 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
          >
            <Send className="w-4 h-4" />
            {submitting ? 'Enviando...' : 'Enviar reporte'}
          </button>
        </div>

        <p className="text-sm text-[var(--ink-muted)]">
          Si falta la ciudad o provincia se guarda como «Por confirmar». Los números bancarios personales y cédulas se omiten automáticamente.
        </p>
      </form>

      {offlineQueue.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 flex flex-wrap items-center justify-between gap-2 text-sm text-amber-800 dark:text-amber-200">
          <span>Tienes {offlineQueue.length} reporte(s) guardados en el dispositivo pendientes de enviar.</span>
          <button
            type="button"
            onClick={flushOfflineQueue}
            className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-medium cursor-pointer"
          >
            Sincronizar ahora
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      <CuratorTokenBar onSessionChange={(session) => setSessionRole(session.authenticated ? session.role : 'public')} />

      {/* 3 Public Flows Separation + Phase 2 Notice */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {(
          [
            { id: 'all', label: 'Todos los flujos públicos', count: counts.centros + counts.necesidades + counts.vias_alertas, sub: `${counts.stale} sin confirmar` },
            { id: 'centros', label: '1. Centros operativos', count: counts.centros, sub: 'TTL 48 h · acopio/albergue' },
            { id: 'necesidades', label: '2. Necesidades urgentes', count: counts.necesidades, sub: 'TTL 12 h · territorio' },
            { id: 'vias_alertas', label: '3. Alertas y vías', count: counts.vias_alertas, sub: 'TTL 6 h · clima/cierres' },
          ] as const
        ).map((card) => {
          const active = flowFilter === card.id;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => setFlowFilter(card.id)}
              className={`text-left rounded-xl border p-3.5 transition-colors cursor-pointer ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-panel)] hover:bg-[var(--surface-subtle)]'
              }`}
            >
              <p className="text-sm font-medium text-[var(--ink-secondary)]">{card.label}</p>
              <p className="mt-1 text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">{card.count}</p>
              <p className="text-sm text-[var(--ink-muted)]">{card.sub}</p>
            </button>
          );
        })}
      </div>

      {/* State filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: `Activos (${visibleCount})` },
              { id: 'en_cola', label: `En cola (${counts.en_cola})` },
              { id: 'aprobado', label: `Aprobados (${counts.aprobado})` },
              { id: 'por_confirmar', label: `Por confirmar (${counts.por_confirmar})` },
            ] as const
          ).map((st) => (
            <button
              key={st.id}
              type="button"
              onClick={() => setStateFilter(st.id)}
              className={`min-h-[44px] px-3 rounded-lg border text-sm font-medium cursor-pointer whitespace-nowrap ${
                stateFilter === st.id
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)]'
              }`}
            >
              {st.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={loadItems}
          className="min-h-[44px] px-3 text-sm font-medium text-[var(--accent)] inline-flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" /> Actualizar
        </button>
      </div>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <label className="flex-1 space-y-1 text-sm text-[var(--ink-secondary)]">
          <span>Buscar en la cola</span>
          <input
            value={queueQuery}
            onChange={(e) => setQueueQuery(e.target.value)}
            placeholder="Título, código, provincia o cantón"
            className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm text-[var(--ink-primary)]"
          />
        </label>
        <button
          type="button"
          onClick={reviewNextItem}
          className="min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer"
        >
          Revisar siguiente
        </button>
      </div>

      {loading && items.length === 0 ? (
        <ListSkeleton
          label="Cargando cola de reportes"
          rows={4}
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] divide-y divide-[var(--border-hairline)]"
          rowClassName="space-y-1.5 px-4 py-3"
        />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] overflow-hidden">
              <div className="px-4 py-3 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Cola de revisión</h3>
                <span className="text-sm text-[var(--ink-muted)] tabular-nums">{queueItems.length} registros</span>
              </div>
              <ul className="divide-y divide-[var(--border-hairline)] max-h-[70vh] overflow-auto">
                {queueItems.map((queueItem) => {
                  const typeDef = getTypeDef(queueItem.category);
                  const sev = typeDef ? SEVERITY_SHORT[typeDef.default_severity] : 'P?';
                  const active = selectedItem?.id === queueItem.id;
                  return (
                    <li key={queueItem.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedItemId(queueItem.id);
                          setPendingAction(null);
                        }}
                        className={`w-full text-left px-4 py-3 min-h-[44px] cursor-pointer ${
                          active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-subtle)]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="text-sm font-semibold text-[var(--ink-primary)]">{queueItem.title}</p>
                          <span className="inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-1 text-sm font-semibold text-[var(--ink-primary)] whitespace-nowrap">
                            {sev} · {queueItem.curation_state === 'en_cola' ? 'En cola' : queueItem.curation_state === 'por_confirmar' ? 'Por confirmar' : 'Aprobado'}
                          </span>
                        </div>
                        <p className="text-sm text-[var(--ink-secondary)] mt-1">
                          {queueItem.province} • {queueItem.city}
                        </p>
                        <p className="text-sm text-[var(--ink-muted)] mt-1 line-clamp-1">{queueItem.summary}</p>
                        <p className="text-sm text-[var(--ink-muted)] mt-1">{formatUtc5(queueItem.last_confirmed_at)} UTC-5</p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="lg:col-span-7 space-y-3">
          {(selectedItem ? [selectedItem] : []).map((item) => {
            const typeDef = getTypeDef(item.category);
            const stateLabel = getStateLabelFor(item.category, item.operational_status);
            const sevLabel = typeDef ? SEVERITY_SHORT[typeDef.default_severity] : null;
            const actions = typeDef
              ? [...typeDef.actions].sort((a, b) => (a.priority_order ?? 99) - (b.priority_order ?? 99))
              : [
                  { id: 'confirm_active', label: 'Sigue activo', to_state: 'activo' },
                ];
            const activePanel = pendingAction?.item.id === item.id ? pendingAction : null;
            const panelReqField = activePanel
              ? activePanel.action.required_field && activePanel.action.required_field !== 'none'
                ? activePanel.action.required_field
                : activePanel.preview?.recommended_field && activePanel.preview.recommended_field !== 'none'
                  ? activePanel.preview.recommended_field
                  : 'none'
              : 'none';
            const panelNeedsDouble = Boolean(
              activePanel?.action.requires_double_confirm || activePanel?.preview?.requires_double_confirm
            );

            return (
            <article
              key={item.id}
              className={`rounded-xl border bg-[var(--surface-panel)] p-4 space-y-2.5 ${
                item.is_stale
                  ? 'border-amber-500/40 opacity-90'
                  : 'border-[var(--border-hairline)]'
              }`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                  <span className="font-mono text-[var(--ink-muted)]">{item.code}</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {typeDef?.label || item.category}
                  </span>
                  {sevLabel && (
                    <span className={`font-semibold tabular-nums ${sevLabel === 'P1' ? 'text-rose-700 dark:text-rose-300' : 'text-[var(--ink-muted)]'}`}>
                      {sevLabel}
                    </span>
                  )}
                  <span className="font-semibold text-[var(--accent)]">{TIER_LABELS[item.verification_tier]}</span>
                  <span className="text-[var(--ink-secondary)]">Estado: {stateLabel}</span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 text-sm tabular-nums ${
                    item.is_stale
                      ? 'font-medium text-amber-700 dark:text-amber-300'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  {item.freshness_label}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-3">
                {item.flyer_image_data_url && (
                  <img
                    src={item.flyer_image_data_url}
                    alt={`Flyer de ${item.title}`}
                    className="w-full sm:w-28 h-28 object-cover rounded-lg border border-[var(--border-hairline)] shrink-0"
                  />
                )}
                <div className="space-y-1.5 min-w-0 flex-1">
                  <h3 className="text-base font-semibold text-[var(--ink-primary)]">{item.title}</h3>
                  <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">{item.summary}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--ink-secondary)]">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                      {item.province} · {item.city}
                      {item.address_or_ref ? ` — ${item.address_or_ref}` : ''}
                    </span>
                    {item.public_contact && (
                      <span className="inline-flex items-center gap-1 font-medium text-[var(--ink-primary)]">
                        <Phone className="w-3.5 h-3.5 text-[var(--accent)]" />
                        {item.public_contact}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 text-[var(--ink-muted)]">
                      <Layers className="w-3.5 h-3.5" />
                      Última conf.: {formatUtc5(item.last_confirmed_at)} UTC-5
                    </span>
                  </div>
                  {item.alternate_route && (
                    <p className="text-sm text-[var(--ink-primary)] bg-[var(--surface-subtle)] rounded-lg px-2.5 py-1.5">
                      Ruta alterna / restricción: {item.alternate_route}
                    </p>
                  )}
                </div>
              </div>

              {item.text_incomplete && (
                <p className="inline-flex items-center gap-1.5 text-sm text-amber-800 dark:text-amber-200 bg-amber-500/10 rounded-lg px-2.5 py-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Texto incompleto (posible recorte de 280 caracteres): abrir publicación original antes de aprobar.
                </p>
              )}

              {item.possible_duplicate_of && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-sky-800 dark:text-sky-200 bg-sky-500/10 rounded-lg px-2.5 py-1.5">
                  <span className="inline-flex items-center gap-1.5">
                    <Merge className="w-3.5 h-3.5 shrink-0" />
                    Posible duplicado de <strong>{item.possible_duplicate_of}</strong> (no fusionado automáticamente).
                  </span>
                  {canCurate && (
                    <button
                      type="button"
                      onClick={() =>
                        runAction(
                          item.id,
                          { action: 'merge_into', target_code: item.possible_duplicate_of },
                          `Fuentes fusionadas en ${item.possible_duplicate_of}.`
                        )
                      }
                      className="underline font-semibold cursor-pointer"
                    >
                      Fusionar conservando fuentes
                    </button>
                  )}
                </div>
              )}

              {item.relocation_history.length > 0 && (
                <div className="text-sm text-[var(--ink-secondary)] bg-[var(--surface-subtle)] rounded-lg p-2.5 space-y-1">
                  <p className="font-semibold inline-flex items-center gap-1 text-[var(--ink-primary)]">
                    <ArrowRightLeft className="w-3.5 h-3.5" /> Historial de reubicaciones
                  </p>
                  {item.relocation_history.map((rh, i) => (
                    <p key={i}>
                      {formatUtc5(rh.changed_at)}: de «{rh.from_address}» → «{rh.to_address}»
                    </p>
                  ))}
                </div>
              )}

              {item.curator_note && (
                <p className="inline-flex items-start gap-1.5 text-sm text-[var(--ink-muted)]">
                  <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  {item.curator_note}
                </p>
              )}

              {/* Sources & Quick Actions */}
              <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {item.sources.length === 0 ? (
                    <span className="text-amber-700 dark:text-amber-300">Sin enlace de fuente (requerido para aprobar)</span>
                  ) : (
                    item.sources.map((s, idx) => (
                      <a
                        key={`${s.url}-${idx}`}
                        href={s.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                      >
                        {s.label} <ExternalLink className="w-3 h-3" />
                      </a>
                    ))
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {canCurate && actions.map((act) => {
                    const isOpen = activePanel?.action.id === act.id;
                    const isCurrent = item.operational_status === act.to_state;
                    return (
                      <button
                        key={act.id}
                        type="button"
                        onClick={() => handleActionClick(item, act)}
                        className={`min-h-[44px] px-3 rounded-lg border text-sm cursor-pointer transition-colors ${
                          isOpen
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)] font-semibold'
                            : isCurrent
                              ? 'border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-primary)] font-medium'
                              : act.requires_double_confirm
                                ? 'border-amber-500/40 bg-[var(--surface-canvas)] text-amber-800 dark:text-amber-200 hover:bg-amber-500/10'
                                : 'border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]'
                        }`}
                      >
                        {act.label}
                      </button>
                    );
                  })}
                  {canCurate && item.curation_state !== 'aprobado' && (
                    <button
                      type="button"
                      onClick={() =>
                        runAction(
                          item.id,
                          { action: 'approve', verification_tier: item.sources.length > 0 ? 'ciudadano' : undefined },
                          `${item.code} aprobado y publicado.`
                        )
                      }
                      className="min-h-[44px] px-3 rounded-lg bg-emerald-700 text-white text-sm font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Aprobar
                    </button>
                  )}
                  {canCurate && (
                    <button
                      type="button"
                      onClick={() => runAction(item.id, { action: 'discard' }, `${item.code} descartado.`)}
                      aria-label={`Descartar ${item.code}`}
                      className="min-h-[44px] px-3 rounded-lg border border-rose-500/30 text-rose-700 dark:text-rose-300 text-sm inline-flex items-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {canCurate && activePanel && (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 space-y-2.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-[var(--ink-primary)]">
                      Confirmar cambio: {activePanel.action.label} → {getStateLabelFor(item.category, activePanel.action.to_state)}
                    </p>
                    <button
                      type="button"
                      onClick={() => setPendingAction(null)}
                      className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] underline cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>

                  {activePanel.loadingPreview ? (
                    <p className="text-[var(--ink-muted)]">Verificando nodos ligados en el grafo...</p>
                  ) : activePanel.preview && activePanel.preview.affected_items.length > 0 ? (
                    <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1 text-amber-900 dark:text-amber-200">
                      <p className="font-semibold inline-flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Impacto detectado en {activePanel.preview.affected_items.length} registro(s) ligados:
                      </p>
                      <ul className="space-y-0.5 pl-5 list-disc">
                        {activePanel.preview.affected_items.slice(0, 6).map((af) => (
                          <li key={af.code}>
                            <span className="font-mono">{af.code}</span> · {af.title} ({RELATION_LABELS[af.relation] || af.relation})
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="text-[var(--ink-muted)]">Sin registros ligados afectados directamente en el grafo.</p>
                  )}

                  {panelReqField !== 'none' && (
                    <input
                      value={activePanel.fieldValue}
                      onChange={(e) =>
                        setPendingAction((prev) =>
                          prev ? { ...prev, fieldValue: e.target.value, errorMsg: null } : prev
                        )
                      }
                      placeholder={
                        activePanel.action.required_field_placeholder ||
                        activePanel.preview?.recommended_placeholder ||
                        (panelReqField === 'new_address'
                          ? 'Nueva dirección o referencia exacta'
                          : panelReqField === 'alternate_route'
                            ? 'Ruta alterna o restricción (obligatorio)'
                            : 'Nota o evidencia que respalda el cambio')
                      }
                      className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                    />
                  )}

                  {panelNeedsDouble && (
                    <label className="flex items-start gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 p-2.5 text-rose-900 dark:text-rose-200 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={activePanel.doubleConfirmed}
                        onChange={(e) =>
                          setPendingAction((prev) =>
                            prev ? { ...prev, doubleConfirmed: e.target.checked, errorMsg: null } : prev
                          )
                        }
                      />
                      <span>
                        <strong>Doble confirmación requerida:</strong>{' '}
                        {activePanel.preview?.confirm_reason || 'Cambio crítico de alto impacto.'} Confirmo verificación humana.
                      </span>
                    </label>
                  )}

                  {activePanel.errorMsg && (
                    <p className="text-rose-700 dark:text-rose-300 font-medium">{activePanel.errorMsg}</p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={activePanel.submitting}
                      onClick={confirmPendingAction}
                      className="min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
                    >
                      {activePanel.submitting ? 'Guardando...' : `Confirmar «${activePanel.action.label}»`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingAction(null)}
                      className="min-h-[44px] px-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-secondary)] cursor-pointer"
                    >
                      Cancelar
                    </button>
                  </div>
                </div>
              )}
            </article>
            );
          })}
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-hairline)]">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Directorio de registros aprobados</h3>
              <p className="text-sm text-[var(--ink-secondary)]">Tabla filtrable por el flujo y estado actuales. En pantallas pequeñas se apila como tarjetas.</p>
            </div>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                  <tr>
                    <th className="text-left font-medium px-4 py-3">Código</th>
                    <th className="text-left font-medium px-4 py-3">Título</th>
                    <th className="text-left font-medium px-4 py-3">Territorio</th>
                    <th className="text-left font-medium px-4 py-3">Estado</th>
                    <th className="text-left font-medium px-4 py-3">Frescura</th>
                  </tr>
                </thead>
                <tbody>
                  {approvedDirectory.map((row) => (
                    <tr key={row.id} className="border-t border-[var(--border-hairline)]">
                      <td className="px-4 py-3 font-mono">{row.code}</td>
                      <td className="px-4 py-3">{row.title}</td>
                      <td className="px-4 py-3">{row.province} • {row.city}</td>
                      <td className="px-4 py-3">{getStateLabelFor(row.category, row.operational_status)}</td>
                      <td className="px-4 py-3">{row.freshness_label}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="md:hidden divide-y divide-[var(--border-hairline)]">
              {approvedDirectory.map((row) => (
                <article key={row.id} className="p-4 space-y-1">
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">{row.title}</p>
                  <p className="text-sm text-[var(--ink-secondary)]">{row.code} · {row.province} • {row.city}</p>
                  <p className="text-sm text-[var(--ink-muted)]">{getStateLabelFor(row.category, row.operational_status)} · {row.freshness_label}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
