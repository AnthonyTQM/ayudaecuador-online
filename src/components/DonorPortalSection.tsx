import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  Lock,
  Printer,
  QrCode,
  Search,
  X,
} from 'lucide-react';
import QrDeliveryScanner from './QrDeliveryScanner';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { formatDeliveryCode } from '../lib/donationCodes';
import { curatorAuthHeaders } from '../lib/curatorSession';
import {
  DONATION_STATUS_LABELS,
  DONOR_INTENTS,
  EMERGENCY_CATEGORIES,
  ENTITY_SECTOR_LABELS,
  NEED_CATEGORIES,
  NEED_CATEGORY_LABEL,
  type DonationLot,
  type DonationTrackingStatus,
  type DonorActorType,
  type DonorIntentType,
  type EmergencyTypeId,
  type NeedCategory,
  type PreviewCenter,
  type PriorityMatchItem,
  type StaffDonationLot,
} from '../types/sitedeck';
import ListSkeleton from './shell/ListSkeleton';

interface DonorPortalSectionProps {
  centers: PreviewCenter[];
  activeRole?: TacticalRoleId;
  /** Cambia cuando se abre o cierra una sesión real para recargar la vista interna o pública. */
  credentialRevision?: number;
  initialProvince?: string;
  initialEmergencyType?: EmergencyTypeId | '';
  onFocusCenter?: (centerSlug: string) => void;
}

interface QrLabelPayload {
  folio: string;
  target_url: string;
  short_url: string;
  external_redir_url?: string | null;
  source: 'internal_plus_redir' | 'internal_engine';
  donation: DonationLot;
  qr_svg: string;
  barcode_svg?: string;
  /** Solo está presente mientras este navegador conserva el código recién emitido. */
  delivery_code?: string;
}

const DELIVERY_ROLE_IDS: ReadonlySet<TacticalRoleId> = new Set([
  'reporter',
  'coordinator',
  'center_admin',
  'super_admin',
]);

const NEXT_STATUS_MAP: Record<DonationTrackingStatus, { next: DonationTrackingStatus; label: string } | null> = {
  comprometido: { next: 'almacenado', label: 'Marcar almacenado' },
  almacenado: { next: 'en_transito', label: 'Marcar en tránsito' },
  en_transito: { next: 'recibido_en_destino', label: 'Confirmar recepción' },
  recibido_en_destino: { next: 'entregado', label: 'Marcar entregado' },
  entregado: { next: 'verificado', label: 'Verificar entrega' },
  verificado: null,
};

function sanitizeSvgMarkup(svg: string): string {
  // Defensive check: server generates clean QRCode SVG; strip any script/event attributes
  return svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '');
}

export default function DonorPortalSection({
  centers,
  activeRole = 'public',
  credentialRevision = 0,
  initialProvince = '',
  initialEmergencyType = '',
  onFocusCenter,
}: DonorPortalSectionProps) {
  const isDeliveryTeam = DELIVERY_ROLE_IDS.has(activeRole);
  const [subTab, setSubTab] = useState<'donate' | 'track'>('donate');

  // Donor intent & prioritizer state
  const [actorType, setActorType] = useState<DonorActorType>('empresa');
  const [intent, setIntent] = useState<DonorIntentType>('donar_bienes');
  const [category, setCategory] = useState<NeedCategory>('agua');
  const [emergencyType, setEmergencyType] = useState<EmergencyTypeId | ''>(initialEmergencyType);
  const [province, setProvince] = useState<string>(initialProvince);

  // Commitment registration form
  const [donorName, setDonorName] = useState('');
  const [donorContact, setDonorContact] = useState('');
  const [itemDescription, setItemDescription] = useState('');
  const [quantity, setQuantity] = useState('');
  const [selectedMatchSlug, setSelectedMatchSlug] = useState<string>('');

  // Server responses
  const [matches, setMatches] = useState<PriorityMatchItem[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [submitLoading, setSubmitLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdLot, setCreatedLot] = useState<DonationLot | null>(null);
  // El servidor solo guarda el hash. Estos códigos viven en memoria para imprimir la etiqueta en esta sesión.
  const [deliveryCodes, setDeliveryCodes] = useState<Record<string, string>>({});
  const [copiedCode, setCopiedCode] = useState(false);

  // Tracking lots state. El público recibe DonationLot; el equipo recibe StaffDonationLot.
  const [lots, setLots] = useState<Array<DonationLot | StaffDonationLot>>([]);
  const [lotsLoading, setLotsLoading] = useState(false);
  const [trackSearch, setTrackSearch] = useState('');
  const [trackStatusFilter, setTrackStatusFilter] = useState('');
  const [updatingFolio, setUpdatingFolio] = useState<string | null>(null);
  const [trackError, setTrackError] = useState<string | null>(null);

  // Printable QR modal state
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrData, setQrData] = useState<QrLabelPayload | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const provinces = useMemo(
    () => Array.from(new Set(centers.map((c) => c.province))).sort(),
    [centers]
  );

  // Sync incoming quick-jump filters from News panel
  useEffect(() => {
    if (initialProvince) setProvince(initialProvince);
  }, [initialProvince]);

  useEffect(() => {
    if (initialEmergencyType) setEmergencyType(initialEmergencyType);
  }, [initialEmergencyType]);

  // Adjust suggested category when intent changes
  const handleSelectIntent = (nextIntent: DonorIntentType) => {
    setIntent(nextIntent);
    const spec = DONOR_INTENTS.find((i) => i.id === nextIntent);
    if (spec && !spec.defaultCategories.includes(category)) {
      setCategory(spec.defaultCategories[0]);
    }
  };

  const loadMatches = useCallback(async () => {
    setMatchesLoading(true);
    try {
      const res = await fetch('/api/v1/donations/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          province,
          emergency_type: emergencyType,
          limit: 6,
        }),
      });
      const json = await res.json();
      if (res.ok && Array.isArray(json.matches)) {
        setMatches(json.matches);
        setSelectedMatchSlug((prev) =>
          json.matches.some((m: PriorityMatchItem) => m.center_slug === prev)
            ? prev
            : json.matches[0]?.center_slug || ''
        );
      }
    } finally {
      setMatchesLoading(false);
    }
  }, [category, province, emergencyType]);

  const loadLots = useCallback(async () => {
    setLotsLoading(true);
    setTrackError(null);
    try {
      const params = new URLSearchParams();
      if (trackStatusFilter) params.set('status', trackStatusFilter);
      if (trackSearch.trim()) params.set('q', trackSearch.trim());
      // Solo el equipo de entregas con credencial activa pide la vista interna con nombres.
      if (isDeliveryTeam) params.set('include_private', 'true');
      const res = await fetch(`/api/v1/donations?${params.toString()}`, {
        headers: isDeliveryTeam ? curatorAuthHeaders() : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.donations)) {
        setLots(json.donations as Array<DonationLot | StaffDonationLot>);
      } else if (!res.ok) {
        setLots([]);
        setTrackError(json.error || 'No se pudo cargar el listado de lotes en este momento.');
      }
    } catch {
      setTrackError('No se pudo cargar el listado de lotes en este momento.');
    } finally {
      setLotsLoading(false);
    }
  }, [trackStatusFilter, trackSearch, isDeliveryTeam, credentialRevision]);

  useEffect(() => {
    loadMatches();
  }, [loadMatches]);

  useEffect(() => {
    loadLots();
  }, [loadLots]);

  const selectedMatch = matches.find((m) => m.center_slug === selectedMatchSlug) || matches[0] || null;

  const openQrLabel = async (folio: string) => {
    setQrModalOpen(true);
    setQrLoading(true);
    setQrData(null);
    setCopiedUrl(false);
    const deliveryCode = deliveryCodes[folio];
    try {
      const res = await fetch(`/api/v1/donations/${encodeURIComponent(folio)}/qr`, {
        headers: deliveryCode ? { 'X-Delivery-Code': deliveryCode } : undefined,
      });
      const json = await res.json();
      if (res.ok && json.qr_svg) {
        setQrData({ ...(json as QrLabelPayload), delivery_code: deliveryCode || undefined });
      }
    } finally {
      setQrLoading(false);
    }
  };

  const handleCopyDeliveryCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(formatDeliveryCode(code));
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      // El código sigue visible para copiarlo a mano.
    }
  };

  const handleRegisterDonation = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setCreatedLot(null);
    if (!selectedMatch) {
      setFormError('Selecciona una entidad verificada en la lista priorizada.');
      return;
    }

    setSubmitLoading(true);
    try {
      const res = await fetch('/api/v1/donations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actor_type: actorType,
          donor_name: donorName,
          donor_contact: donorContact,
          intent,
          category,
          item_description: itemDescription,
          quantity,
          origin_province: province || 'Pichincha',
          target_center_slug: selectedMatch.center_slug,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFormError(json.error || 'No se pudo registrar el compromiso.');
        return;
      }
      const lot = json.donation as DonationLot;
      setCreatedLot(lot);
      setCopiedCode(false);
      if (typeof json.delivery_code === 'string' && json.delivery_code) {
        setDeliveryCodes((prev) => ({ ...prev, [lot.folio]: json.delivery_code as string }));
      }
      setItemDescription('');
      setQuantity('');
      await loadLots();
    } catch {
      setFormError('Error de conexión al registrar la donación.');
    } finally {
      setSubmitLoading(false);
    }
  };

  const handleAdvanceStatus = async (folio: string, nextStatus: DonationTrackingStatus) => {
    setUpdatingFolio(folio);
    setTrackError(null);
    try {
      const res = await fetch(`/api/v1/donations/${encodeURIComponent(folio)}/status`, {
        method: 'PATCH',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (!res.ok) {
        setTrackError(json.error || 'No se pudo actualizar el estado del lote.');
        return;
      }
      await loadLots();
    } catch {
      setTrackError('Error de red al actualizar el estado.');
    } finally {
      setUpdatingFolio(null);
    }
  };

  const handleDownloadQrSvg = () => {
    if (!qrData) return;
    const blob = new Blob([qrData.qr_svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `etiqueta-qr-${qrData.folio}.svg`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyShortUrl = async () => {
    if (!qrData) return;
    await navigator.clipboard.writeText(qrData.short_url);
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 1600);
  };

  const activeCounts = useMemo(() => {
    const inTransit = lots.filter((l) => l.status === 'en_transito').length;
    const verified = lots.filter((l) => l.status === 'verificado').length;
    return { total: lots.length, inTransit, verified };
  }, [lots]);

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setSubTab('donate')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              subTab === 'donate'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Donar con priorizador
          </button>
          <button
            type="button"
            onClick={() => setSubTab('track')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              subTab === 'track'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Rastrear y verificar QR ({lots.length})
          </button>
        </div>

        <div className="flex items-center gap-6 text-xs text-slate-500">
          <span>
            <strong className="text-slate-900 tabular-nums">{activeCounts.total}</strong> lotes registrados
          </span>
          <span>
            <strong className="text-slate-900 tabular-nums">{activeCounts.inTransit}</strong> en tránsito
          </span>
          <span>
            <strong className="text-emerald-700 tabular-nums">{activeCounts.verified}</strong> verificados
          </span>
        </div>
      </div>

      {subTab === 'donate' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Donor profile & intent controls */}
          <div className="lg:col-span-5 space-y-5">
            <div className="surface-panel p-5 space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  1. ¿Quién dona y qué deseas aportar?
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  El sistema ordena automáticamente las entidades verificadas que realmente aceptan y necesitan tu aporte.
                </p>
              </div>

              {/* Actor type */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-slate-600">Participo como</span>
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                  {([
                    { id: 'empresa', label: 'Empresa' },
                    { id: 'persona', label: 'Persona' },
                    { id: 'organizacion', label: 'Organización' },
                  ] as const).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActorType(item.id)}
                      className={`py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                        actorType === item.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Intent */}
              <div className="space-y-1.5">
                <label htmlFor="donor-intent" className="text-xs font-medium text-slate-600 block">
                  Intención principal
                </label>
                <select
                  id="donor-intent"
                  value={intent}
                  onChange={(e) => handleSelectIntent(e.target.value as DonorIntentType)}
                  className="nb-input w-full px-3 py-2 text-sm"
                >
                  {DONOR_INTENTS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-slate-500">
                  {DONOR_INTENTS.find((i) => i.id === intent)?.description}
                </p>
              </div>

              {/* Category (all 13) */}
              <div className="space-y-1.5">
                <label htmlFor="donor-category" className="text-xs font-medium text-slate-600 block">
                  Tipo de donación o apoyo
                </label>
                <select
                  id="donor-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as NeedCategory)}
                  className="nb-input w-full px-3 py-2 text-sm"
                >
                  {NEED_CATEGORIES.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label} — {cat.examples}
                    </option>
                  ))}
                </select>
              </div>

              {/* Emergency & Province filters */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="donor-emergency" className="text-xs font-medium text-slate-600 block">
                    Emergencia (opcional)
                  </label>
                  <select
                    id="donor-emergency"
                    value={emergencyType}
                    onChange={(e) => setEmergencyType(e.target.value as EmergencyTypeId | '')}
                    className="nb-input w-full px-3 py-2 text-xs"
                  >
                    <option value="">Tipo de evento: todos</option>
                    {EMERGENCY_CATEGORIES.map((em) => (
                      <option key={em.id} value={em.id}>
                        {em.shortLabel}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="donor-province" className="text-xs font-medium text-slate-600 block">
                    Tu provincia o destino
                  </label>
                  <select
                    id="donor-province"
                    value={province}
                    onChange={(e) => setProvince(e.target.value)}
                    className="nb-input w-full px-3 py-2 text-xs"
                  >
                    <option value="">Todo Ecuador</option>
                    {provinces.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Step 3: Commit & generate QR */}
            <form onSubmit={handleRegisterDonation} className="surface-panel p-5 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  3. Registrar compromiso y QR de seguimiento
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Tu teléfono o correo se guarda cifrado y nunca aparece en el listado público.
                </p>
              </div>

              {selectedMatch ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 text-xs">
                  <span className="text-slate-500">Entidad elegida:</span>{' '}
                  <strong className="text-slate-900">{selectedMatch.center_name}</strong>
                  <span className="text-slate-500"> · {selectedMatch.canton}, {selectedMatch.province}</span>
                </div>
              ) : (
                <p className="text-xs text-amber-700">
                  Selecciona una entidad en la columna derecha para continuar.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="donor-name" className="text-xs font-medium text-slate-600 block">
                    {actorType === 'empresa' ? 'Nombre de la empresa' : actorType === 'organizacion' ? 'Nombre de la organización' : 'Tu nombre'}
                  </label>
                  <input
                    id="donor-name"
                    type="text"
                    required
                    value={donorName}
                    onChange={(e) => setDonorName(e.target.value)}
                    placeholder={actorType === 'empresa' ? 'Ej: Alimentos del Pacífico S.A.' : 'Ej: María Fernanda Torres'}
                    className="nb-input w-full px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="donor-contact" className="text-xs font-medium text-slate-600 block">
                    Correo o teléfono (privado)
                  </label>
                  <input
                    id="donor-contact"
                    type="text"
                    required
                    value={donorContact}
                    onChange={(e) => setDonorContact(e.target.value)}
                    placeholder="Ej: 099-000-0000 o correo"
                    className="nb-input w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1">
                  <label htmlFor="item-desc" className="text-xs font-medium text-slate-600 block">
                    Detalle del aporte
                  </label>
                  <input
                    id="item-desc"
                    type="text"
                    required
                    value={itemDescription}
                    onChange={(e) => setItemDescription(e.target.value)}
                    placeholder="Ej: Bidones de 20L sellados o generador 5 kVA"
                    className="nb-input w-full px-3 py-2 text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="item-qty" className="text-xs font-medium text-slate-600 block">
                    Cantidad
                  </label>
                  <input
                    id="item-qty"
                    type="text"
                    required
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    placeholder="Ej: 30 bidones"
                    className="nb-input w-full px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {formError && <p className="text-xs text-red-700">{formError}</p>}

              {createdLot && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-emerald-900">
                    Compromiso registrado: <span className="font-mono">{createdLot.folio}</span>
                  </p>
                  <p className="text-xs text-emerald-800">
                    Destino: {createdLot.target_center_name} ({createdLot.target_province}).
                  </p>
                  {deliveryCodes[createdLot.folio] && (
                    <div className="rounded-md border border-emerald-300 bg-white/70 p-3 space-y-1.5">
                      <p className="text-xs font-semibold text-emerald-950">Código de entrega</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-base font-bold tracking-widest text-emerald-950 tabular-nums">
                          {formatDeliveryCode(deliveryCodes[createdLot.folio])}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyDeliveryCode(deliveryCodes[createdLot.folio])}
                          className="nb-btn px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer"
                          aria-label="Copiar código de entrega"
                        >
                          {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedCode ? 'Copiado' : 'Copiar'}
                        </button>
                      </div>
                      <p className="text-xs leading-relaxed text-emerald-900">
                        Guárdalo o imprime la etiqueta ahora. No se vuelve a mostrar; sin este código solo el equipo de entregas puede confirmar la recepción.
                      </p>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openQrLabel(createdLot.folio)}
                      className="nb-btn nb-btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      Imprimir etiqueta QR
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubTab('track')}
                      className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      Ver en seguimiento
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitLoading || !selectedMatch}
                className="nb-btn nb-btn-primary w-full py-2.5 text-xs inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <QrCode className="w-4 h-4" />
                {submitLoading ? 'Registrando...' : 'Generar compromiso y código QR'}
              </button>
            </form>
          </div>

          {/* Right: Automatic Prioritizer Results */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex items-baseline justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  2. Entidades verificadas priorizadas automáticamente
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Ordenadas por urgencia real, tipo aceptado, nivel de alerta oficial y capacidad disponible.
                </p>
              </div>
              <span className="text-xs text-slate-500 tabular-nums shrink-0">
                {matchesLoading ? 'Calculando...' : `${matches.length} coincidencias`}
              </span>
            </div>

            {matches.length === 0 && !matchesLoading ? (
              <div className="surface-panel p-8 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">
                  Ninguna entidad registró esta categoría exacta en la provincia seleccionada.
                </p>
                <button
                  type="button"
                  onClick={() => setProvince('')}
                  className="nb-btn px-4 py-2 text-xs cursor-pointer"
                >
                  Buscar en todo Ecuador
                </button>
              </div>
            ) : (
              <div className="surface-panel divide-y divide-slate-100">
                {matches.map((item, idx) => {
                  const isSelected = selectedMatch?.center_slug === item.center_slug;
                  const scoreTone =
                    item.priority_band === 'critica'
                      ? 'text-red-700'
                      : item.priority_band === 'alta'
                        ? 'text-amber-700'
                        : 'text-slate-700';

                  return (
                    <div
                      key={item.center_slug}
                      onClick={() => setSelectedMatchSlug(item.center_slug)}
                      className={`p-5 transition-colors cursor-pointer ${
                        isSelected ? 'bg-emerald-50/40' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="text-xs font-mono text-slate-400 tabular-nums">
                              #{idx + 1}
                            </span>
                            <h3 className="text-sm font-semibold text-slate-900">
                              {item.center_name}
                            </h3>
                          </div>
                          <p className="text-xs text-slate-500">
                            {ENTITY_SECTOR_LABELS[item.sector]} · {item.canton}, {item.province} · {item.address_line}
                          </p>
                          <p className="text-xs text-slate-600 leading-relaxed">
                            {item.reasons.join(' · ')}
                          </p>
                          {item.matched_need && (
                            <p className="text-xs text-slate-800">
                              <span className="font-medium">Necesita:</span>{' '}
                              {item.matched_need.item_name} ({item.matched_need.quantity_needed})
                            </p>
                          )}
                        </div>

                        <div className="flex sm:flex-col items-center sm:items-end justify-between gap-x-4 gap-y-2 shrink-0">
                          <div className="sm:text-right">
                            <p className={`text-xl font-bold tabular-nums leading-none ${scoreTone}`}>
                              {item.priority_score}
                            </p>
                            <p className="text-[11px] text-slate-500 mt-0.5 whitespace-nowrap">de 100</p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-slate-600 inline-flex items-center gap-1 whitespace-nowrap">
                              <Lock className="w-3 h-3" aria-hidden="true" />
                              Canal interno verificado
                            </span>
                            {onFocusCenter && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFocusCenter(item.center_slug);
                                }}
                                className="text-xs text-emerald-700 hover:text-emerald-900 font-medium cursor-pointer whitespace-nowrap"
                              >
                                Abrir ficha
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'track' && (
        <div className="space-y-5">
          <QrDeliveryScanner isTeam={isDeliveryTeam} onConfirmed={() => void loadLots()} />

          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="flex flex-col sm:flex-row gap-2.5 flex-1 max-w-2xl">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={trackSearch}
                  onChange={(e) => setTrackSearch(e.target.value)}
                  placeholder={
                    isDeliveryTeam
                      ? 'Buscar por folio, donante, receptor, entidad o provincia'
                      : 'Buscar por folio, aporte, entidad o provincia'
                  }
                  className="nb-input w-full pl-9 pr-3 py-2 text-xs"
                />
              </div>
              <select
                value={trackStatusFilter}
                onChange={(e) => setTrackStatusFilter(e.target.value)}
                aria-label="Filtrar por estado de seguimiento"
                className="nb-input px-3 py-2 text-xs"
              >
                <option value="">Todos los estados</option>
                <option value="comprometido">Comprometido</option>
                <option value="almacenado">Almacenado</option>
                <option value="en_transito">En tránsito</option>
                <option value="recibido_en_destino">Recibido en destino</option>
                <option value="entregado">Entregado</option>
                <option value="verificado">Verificado</option>
              </select>
            </div>
            <p className="text-xs text-slate-500">
              {isDeliveryTeam
                ? 'Vista interna autorizada: incluye nombres para la operación logística.'
                : 'Seguimiento público: sin nombres de donante ni de receptor.'}
            </p>
          </div>

          {trackError && <p className="text-xs text-red-700">{trackError}</p>}

          <div className="surface-panel overflow-x-auto">
            {lotsLoading && lots.length === 0 ? (
              <ListSkeleton label="Cargando seguimiento de lotes" className="divide-y divide-slate-100" />
            ) : lots.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No se encontraron lotes con esos filtros.</p>
            ) : (
              <table className="w-full text-sm border-collapse min-w-[780px]">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500 bg-slate-50/60">
                    <th className="py-3 px-4">{isDeliveryTeam ? 'Folio / Donante' : 'Folio'}</th>
                    <th className="py-3 px-3">Aporte</th>
                    <th className="py-3 px-3">Entidad destino</th>
                    <th className="py-3 px-3 text-right">Prioridad</th>
                    <th className="py-3 px-3">Estado</th>
                    <th className="py-3 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lots.map((lot) => {
                    const nextAction = NEXT_STATUS_MAP[lot.status];
                    const statusColor =
                      lot.status === 'verificado'
                        ? 'text-emerald-700'
                        : lot.status === 'recibido_en_destino'
                          ? 'text-slate-900'
                          : lot.status === 'en_transito'
                            ? 'text-amber-700'
                            : 'text-slate-600';

                    return (
                      <tr key={lot.folio} className="hover:bg-slate-50">
                        <td className="py-3.5 px-4 align-top">
                          <p className="font-mono text-xs font-semibold text-slate-900">{lot.folio}</p>
                          {isDeliveryTeam && 'donor_name' in lot && (
                            <p className="text-xs text-slate-600 mt-0.5">{lot.donor_name}</p>
                          )}
                        </td>
                        <td className="py-3.5 px-3 align-top">
                          <p className="text-xs font-medium text-slate-900">
                            {NEED_CATEGORY_LABEL[lot.category] || lot.category} · {lot.quantity}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5 max-w-[240px]">
                            {lot.item_description}
                          </p>
                        </td>
                        <td className="py-3.5 px-3 align-top">
                          <p className="text-xs font-medium text-slate-900">{lot.target_center_name}</p>
                          <p className="text-xs text-slate-500 mt-0.5">{lot.target_province}</p>
                        </td>
                        <td className="py-3.5 px-3 align-top text-right tabular-nums text-xs font-semibold text-slate-900">
                          {lot.priority_score}
                        </td>
                        <td className={`py-3.5 px-3 align-top text-xs font-medium whitespace-nowrap ${statusColor}`}>
                          {DONATION_STATUS_LABELS[lot.status]}
                        </td>
                        <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {isDeliveryTeam && nextAction && (
                              <button
                                type="button"
                                disabled={updatingFolio === lot.folio}
                                onClick={() => handleAdvanceStatus(lot.folio, nextAction.next)}
                                className="nb-btn px-2.5 py-1 text-xs cursor-pointer disabled:opacity-60"
                              >
                                {updatingFolio === lot.folio ? '...' : nextAction.label}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openQrLabel(lot.folio)}
                              className="nb-btn nb-btn-primary px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                              QR
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Printable Tracking QR Label Modal */}
      {qrModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Etiqueta QR de seguimiento de donación"
        >
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 space-y-5 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-medium text-emerald-700">Etiqueta logística imprimible</p>
                <h3 className="text-lg font-bold text-slate-900 mt-0.5">
                  {qrData?.folio || 'Generando código QR...'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setQrModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-900 cursor-pointer"
                aria-label="Cerrar ventana"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {qrLoading || !qrData ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Preparando código QR escaneable...
              </div>
            ) : (
              <>
                <div className="border border-slate-200 rounded-lg p-5 flex flex-col items-center text-center space-y-3 bg-white">
                  <div
                    className="w-48 h-48 flex items-center justify-center [&>svg]:w-full [&>svg]:h-full"
                    dangerouslySetInnerHTML={{ __html: sanitizeSvgMarkup(qrData.qr_svg) }}
                  />
                  <div className="space-y-1">
                    <p className="font-mono text-sm font-bold text-slate-900">{qrData.folio}</p>
                    <p className="text-xs font-medium text-slate-800">
                      {qrData.donation.target_center_name} ({qrData.donation.target_province})
                    </p>
                    <p className="text-xs text-slate-600">
                      {NEED_CATEGORY_LABEL[qrData.donation.category]} · {qrData.donation.quantity}
                    </p>
                    {qrData.delivery_code && (
                      <div className="pt-1.5">
                        <p className="text-[11px] font-medium text-slate-600">Código de entrega</p>
                        <p className="font-mono text-base font-bold tracking-widest text-slate-900 tabular-nums">
                          {formatDeliveryCode(qrData.delivery_code)}
                        </p>
                      </div>
                    )}
                    {qrData.barcode_svg && (
                      <div
                        className="pt-1 flex justify-center overflow-hidden [&>svg]:h-11 [&>svg]:w-auto"
                        dangerouslySetInnerHTML={{ __html: sanitizeSvgMarkup(qrData.barcode_svg) }}
                      />
                    )}
                    <p className="font-mono text-[11px] text-slate-600 break-all pt-1">
                      {qrData.short_url}
                    </p>
                    {qrData.external_redir_url && (
                      <p className="font-mono text-[10px] text-emerald-700 break-all">
                        Alias redir.page: {qrData.external_redir_url}
                      </p>
                    )}
                  </div>
                </div>

                <p className="text-xs text-slate-500 leading-relaxed">
                  {qrData.source === 'internal_plus_redir'
                    ? 'Enlace interno activo (/r/) con alias adicional en redir.page. Pega esta etiqueta en la caja o guía de entrega.'
                    : 'Enlace interno propio (/r/) y código de barras Code128 listos para imprimir sin depender de servicios externos.'}
                </p>
                {qrData.delivery_code && (
                  <p className="text-xs text-amber-800 leading-relaxed">
                    La etiqueta incluye el código que confirma la recepción. No publiques fotos de la etiqueta; para compartir el seguimiento usa el enlace.
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleCopyShortUrl}
                    className="nb-btn px-3 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedUrl ? <Check className="w-3.5 h-3.5" /> : null}
                    {copiedUrl ? 'Enlace copiado' : 'Copiar enlace'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadQrSvg}
                    className="nb-btn px-3 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    SVG
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="nb-btn nb-btn-primary px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Imprimir
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
