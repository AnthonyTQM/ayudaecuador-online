import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Camera,
  CheckCircle2,
  EyeOff,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import type {
  AffinityBand,
  ClaimStatus,
  PublicClaimRecord,
  PublicReunificationCase,
  ReunificationDirection,
  ReunificationKind,
  ReunificationMatchCandidate,
  ReunificationSummary,
} from '../types/reunification';
import ListSkeleton from './shell/ListSkeleton';
import { curatorAuthHeaders } from '../lib/curatorSession';

interface ReunificationPhase2DeckProps {
  activeRole: TacticalRoleId;
}

const ECUADOR_PROVINCES = [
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

/**
 * Re-encodes an uploaded image through an HTML canvas to remove hidden GPS/EXIF metadata
 * and keep the file lightweight before uploading.
 */
function stripExifAndResizeImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      reject(new Error('Formato no soportado. Usa JPEG, PNG o WebP.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('El archivo no es una imagen válida.'));
      img.onload = () => {
        const maxSide = 960;
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('No se pudo procesar la imagen en el navegador.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function caseStatusInfo(status: PublicReunificationCase['status']): { text: string; cls: string } {
  switch (status) {
    case 'active':
      return { text: 'En búsqueda / activo', cls: 'text-emerald-700' };
    case 'pending_review':
      return { text: 'Por revisar', cls: 'text-amber-700' };
    case 'potential_match':
      return { text: 'Posible coincidencia', cls: 'text-sky-700' };
    case 'reunited':
      return { text: 'Reunificado', cls: 'text-emerald-800' };
    case 'rejected':
      return { text: 'Descartado', cls: 'text-red-700' };
    default:
      return { text: 'Archivado', cls: 'text-slate-500' };
  }
}

function claimStatusInfo(status: ClaimStatus): { text: string; cls: string } {
  switch (status) {
    case 'authorized_supervised':
      return { text: 'Autorizado para contacto supervisado', cls: 'text-emerald-700' };
    case 'more_proof_needed':
      return { text: 'Se requieren más pruebas', cls: 'text-amber-700' };
    case 'rejected':
      return { text: 'Rechazado', cls: 'text-red-700' };
    default:
      return { text: 'En verificación humana', cls: 'text-slate-700' };
  }
}

function affinityInfo(band: AffinityBand): { text: string; cls: string } {
  if (band === 'alta') return { text: 'Coincidencia alta', cls: 'text-emerald-700' };
  if (band === 'media') return { text: 'Coincidencia media', cls: 'text-amber-700' };
  return { text: 'Coincidencia baja', cls: 'text-slate-600' };
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString('es-EC', {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export default function ReunificationPhase2Deck({ activeRole }: ReunificationPhase2DeckProps) {
  const canModerate = activeRole === 'super_admin' || activeRole === 'official_media';

  const [subTab, setSubTab] = useState<'cases' | 'matches' | 'claims'>('cases');
  const [kindFilter, setKindFilter] = useState<'all' | ReunificationKind>('all');
  const [directionFilter, setDirectionFilter] = useState<'all' | ReunificationDirection>('all');
  const [provinceFilter, setProvinceFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ReunificationSummary | null>(null);
  const [cases, setCases] = useState<PublicReunificationCase[]>([]);
  const [matches, setMatches] = useState<ReunificationMatchCandidate[]>([]);
  const [claims, setClaims] = useState<PublicClaimRecord[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Match by photo state
  const [matchLoading, setMatchLoading] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [matchSummaryText, setMatchSummaryText] = useState<string | null>(null);
  const [queryPhotoUrl, setQueryPhotoUrl] = useState<string | null>(null);
  const [queryPhotoName, setQueryPhotoName] = useState<string | null>(null);

  // New report modal
  const [formOpen, setFormOpen] = useState(false);
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [photoAnalyzing, setPhotoAnalyzing] = useState(false);
  const [photoTip, setPhotoTip] = useState<string | null>(null);
  const [formKind, setFormKind] = useState<ReunificationKind>('pet');
  const [formDirection, setFormDirection] = useState<ReunificationDirection>('missing');
  const [formIsMinor, setFormIsMinor] = useState(false);
  const [formName, setFormName] = useState('');
  const [formAge, setFormAge] = useState('');
  const [formProfile, setFormProfile] = useState('Perro mestizo');
  const [formDesc, setFormDesc] = useState('');
  const [formMarks, setFormMarks] = useState('');
  const [formClothing, setFormClothing] = useState('');
  const [formSecret, setFormSecret] = useState('');
  const [formProvince, setFormProvince] = useState('Manabí');
  const [formCanton, setFormCanton] = useState('');
  const [formZone, setFormZone] = useState('');
  const [formReporterName, setFormReporterName] = useState('');
  const [formReporterContact, setFormReporterContact] = useState('');
  const [formPhotoUrl, setFormPhotoUrl] = useState<string | null>(null);
  const [formPhotoName, setFormPhotoName] = useState<string | null>(null);
  const [formConsent, setFormConsent] = useState(false);
  const [formGuardianAuth, setFormGuardianAuth] = useState(false);

  // Anti-impersonation claim modal
  const [claimTarget, setClaimTarget] = useState<PublicReunificationCase | null>(null);
  const [claimSubmitting, setClaimSubmitting] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimRelation, setClaimRelation] = useState('Familiar directo');
  const [claimName, setClaimName] = useState('');
  const [claimContact, setClaimContact] = useState('');
  const [claimProof, setClaimProof] = useState('');
  const [claimIdAgreed, setClaimIdAgreed] = useState(false);
  const [claimConsent, setClaimConsent] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams();
      if (kindFilter !== 'all') params.set('kind', kindFilter);
      if (directionFilter !== 'all') params.set('direction', directionFilter);
      if (provinceFilter) params.set('province', provinceFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());

      const res = await fetch(`/api/v2/reunification/cases?${params.toString()}`, {
        headers: curatorAuthHeaders(),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoadError(data.error || 'No se pudieron cargar los reportes.');
        return;
      }
      setSummary(data.summary);
      setCases(data.cases || []);
      setMatches(data.matches || []);
      setClaims(data.claims || []);
      setSelectedCaseId((prev) => {
        if (prev && (data.cases || []).some((c: PublicReunificationCase) => c.id === prev)) return prev;
        return data.cases?.[0]?.id ?? null;
      });
    } catch {
      setLoadError('No se pudo conectar con el servidor.');
    } finally {
      setLoading(false);
    }
  }, [kindFilter, directionFilter, provinceFilter, searchQuery, activeRole]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectedCase = cases.find((c) => c.id === selectedCaseId) || null;
  const selectedCaseMatches = selectedCase
    ? matches.filter(
        (m) => m.source_case_id === selectedCase.id || m.candidate_case_id === selectedCase.id
      )
    : [];

  const handlePhotoUpload = async (
    event: ChangeEvent<HTMLInputElement>,
    target: 'form' | 'query'
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const cleanDataUrl = await stripExifAndResizeImage(file);
      if (target === 'form') {
        setFormPhotoUrl(cleanDataUrl);
        setFormPhotoName(file.name);
        setFormError(null);
        setPhotoTip(null);
      } else {
        setQueryPhotoUrl(cleanDataUrl);
        setQueryPhotoName(file.name);
        setMatchError(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al procesar la imagen.';
      if (target === 'form') setFormError(msg);
      else setMatchError(msg);
    }
  };

  const handleAnalyzeFormPhoto = async () => {
    if (!formPhotoUrl) return;
    setPhotoAnalyzing(true);
    setFormError(null);
    setPhotoTip(null);
    try {
      const res = await fetch('/api/v2/reunification/analyze-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject_kind: formKind, photo_data_url: formPhotoUrl }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'No se pudo analizar la foto.');
        return;
      }
      const t = data.traits || {};
      if (t.suggested_profile) setFormProfile(String(t.suggested_profile));
      if (t.approximate_age) setFormAge(String(t.approximate_age));
      if (t.physical_description) setFormDesc(String(t.physical_description));
      if (t.clothing_or_collar) setFormClothing(String(t.clothing_or_collar));
      if (t.distinctive_marks) setFormMarks(String(t.distinctive_marks));
      if (t.verification_tip) setPhotoTip(String(t.verification_tip));
    } catch {
      setFormError('No se pudo conectar para analizar la foto.');
    } finally {
      setPhotoAnalyzing(false);
    }
  };

  const handleCreateCase = async (e: FormEvent) => {
    e.preventDefault();
    setFormSubmitting(true);
    setFormError(null);
    try {
      const res = await fetch('/api/v2/reunification/cases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject_kind: formKind,
          direction: formDirection,
          is_minor: formKind === 'person' ? formIsMinor : false,
          full_name: formName,
          approximate_age: formAge,
          species_or_profile: formProfile,
          physical_description: formDesc,
          distinctive_marks: formMarks,
          clothing_or_collar: formClothing,
          private_verification_detail: formSecret,
          province: formProvince,
          canton: formCanton,
          last_seen_zone: formZone,
          last_seen_at: new Date().toISOString(),
          reporter_name: formReporterName,
          reporter_contact: formReporterContact,
          photo_data_url: formPhotoUrl,
          photo_public_mode:
            formKind === 'person' && formIsMinor
              ? 'hidden_minor'
              : formKind === 'pet'
                ? 'visible'
                : 'blurred_pending',
          lopdp_consent_accepted: formConsent,
          guardian_authorization: formKind === 'person' && formIsMinor ? formGuardianAuth : false,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'No se pudo guardar el reporte.');
        return;
      }
      setFormOpen(false);
      setFormName('');
      setFormAge('');
      setFormDesc('');
      setFormMarks('');
      setFormClothing('');
      setFormSecret('');
      setFormCanton('');
      setFormZone('');
      setFormReporterName('');
      setFormReporterContact('');
      setFormPhotoUrl(null);
      setFormPhotoName(null);
      setPhotoTip(null);
      setFormConsent(false);
      setFormGuardianAuth(false);
      setFeedback({
        type: 'ok',
        text: `Reporte ${data.case.case_code} recibido. Queda en revisión humana y tu contacto y detalle secreto están protegidos.`,
      });
      await loadData();
      setSelectedCaseId(data.case.id);
    } catch {
      setFormError('No se pudo conectar con el servidor.');
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleRunAiMatch = async () => {
    if (!selectedCase) return;
    setMatchLoading(true);
    setMatchError(null);
    setMatchSummaryText(null);
    try {
      const res = await fetch('/api/v2/reunification/ai-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_case_id: selectedCase.id,
          query_photo_data_url: queryPhotoUrl || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMatchError(data.error || 'No se pudo buscar coincidencias.');
        return;
      }
      setMatchSummaryText(
        data.analysis_summary || data.note || 'Búsqueda de coincidencias completada.'
      );
      await loadData();
    } catch {
      setMatchError('No se pudo conectar para comparar coincidencias.');
    } finally {
      setMatchLoading(false);
    }
  };

  const handleSubmitClaim = async (e: FormEvent) => {
    e.preventDefault();
    if (!claimTarget) return;
    setClaimSubmitting(true);
    setClaimError(null);
    try {
      const res = await fetch(`/api/v2/reunification/cases/${claimTarget.id}/claims`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          relationship_type: claimRelation,
          claimant_name: claimName,
          claimant_contact: claimContact,
          proof_description: claimProof,
          in_person_id_agreed: claimIdAgreed,
          lopdp_consent_accepted: claimConsent,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setClaimError(data.error || 'No se pudo enviar la solicitud.');
        return;
      }
      setClaimTarget(null);
      setClaimName('');
      setClaimContact('');
      setClaimProof('');
      setClaimIdAgreed(false);
      setClaimConsent(false);
      setFeedback({ type: 'ok', text: data.message });
      setSubTab('claims');
      await loadData();
    } catch {
      setClaimError('Error de conexión al enviar tu solicitud.');
    } finally {
      setClaimSubmitting(false);
    }
  };

  const handleModerate = async (
    caseId: string,
    decision: 'approve' | 'reject' | 'mark_reunited' | 'archive'
  ) => {
    try {
      const res = await fetch(`/api/v2/reunification/cases/${caseId}/moderate`, {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          decision,
          note: 'Revisión realizada por equipo autorizado.',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'No tienes permisos para esta acción.' });
        return;
      }
      setFeedback({ type: 'ok', text: `Estado actualizado para ${data.case.case_code}.` });
      await loadData();
    } catch {
      setFeedback({ type: 'err', text: 'Error al actualizar el caso.' });
    }
  };

  const handleReviewMatch = async (matchId: string, decision: 'confirm_reunion' | 'dismiss') => {
    try {
      const res = await fetch(`/api/v2/reunification/matches/${matchId}/review`, {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          decision,
          note:
            decision === 'confirm_reunion'
              ? 'Coincidencia validada para pasar a verificación presencial.'
              : 'Descartada tras revisión humana.',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Acción no permitida.' });
        return;
      }
      setFeedback({
        type: 'ok',
        text:
          decision === 'confirm_reunion'
            ? 'Coincidencia aprobada para verificación presencial.'
            : 'Coincidencia descartada.',
      });
      await loadData();
    } catch {
      setFeedback({ type: 'err', text: 'Error de conexión.' });
    }
  };

  const handleReviewClaim = async (
    claimId: string,
    decision: 'authorize_supervised' | 'more_proof_needed' | 'reject'
  ) => {
    try {
      const res = await fetch(`/api/v2/reunification/claims/${claimId}/review`, {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          decision,
          note:
            decision === 'authorize_supervised'
              ? 'Detalle privado verificado. Coordinar encuentro con cédula en punto oficial.'
              : decision === 'more_proof_needed'
                ? 'Faltan detalles verificables o documento de respaldo.'
                : 'Los datos aportados no coinciden con el registro privado.',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFeedback({ type: 'err', text: data.error || 'Acción no permitida.' });
        return;
      }
      setFeedback({ type: 'ok', text: `Reclamo ${data.claim.claim_code} actualizado.` });
      await loadData();
    } catch {
      setFeedback({ type: 'err', text: 'Error de conexión.' });
    }
  };

  return (
    <div className="space-y-6">
      {/* Simple 3-step explainer for everyday families */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="surface-panel p-5 space-y-1.5">
          <p className="text-xs font-medium text-emerald-700">01. Sube o toma una foto</p>
          <p className="text-sm font-semibold text-slate-900">Detecta rasgos visibles</p>
          <p className="text-xs text-slate-600 leading-relaxed">
            La IA ayuda a describir ropa, tatuajes, cicatrices, pelaje o collar. Los datos GPS ocultos de la foto se eliminan automáticamente.
          </p>
        </div>
        <div className="surface-panel p-5 space-y-1.5">
          <p className="text-xs font-medium text-emerald-700">02. Busca coincidencias</p>
          <p className="text-sm font-semibold text-slate-900">Cruza reportes opuestos</p>
          <p className="text-xs text-slate-600 leading-relaxed">
            Compara casos extraviados con encontrados (tanto personas como mascotas) y muestra similitudes y diferencias claras.
          </p>
        </div>
        <div className="surface-panel p-5 space-y-1.5">
          <p className="text-xs font-medium text-emerald-700">03. Protege la entrega</p>
          <p className="text-sm font-semibold text-slate-900">Evita reclamos falsos</p>
          <p className="text-xs text-slate-600 leading-relaxed">
            Nunca mostramos teléfonos ni direcciones exactas. Quien reclame debe demostrar un detalle privado y validar su identidad en persona (con DINAPEN si es menor).
          </p>
        </div>
      </section>

      {/* Primary Action & Quiet Counters */}
      <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-8">
          <div>
            <p className="text-2xl font-bold text-slate-900 tabular-nums">{summary?.active_persons ?? 0}</p>
            <p className="text-xs text-slate-500">Personas activas</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-slate-900 tabular-nums">{summary?.active_pets ?? 0}</p>
            <p className="text-xs text-slate-500">Mascotas activas</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-slate-900 tabular-nums">{summary?.pending_review ?? 0}</p>
            <p className="text-xs text-slate-500">Por revisar</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-slate-900 tabular-nums">{summary?.pending_claims ?? 0}</p>
            <p className="text-xs text-slate-500">Reclamos por verificar</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setFormOpen(true)}
          className="nb-btn nb-btn-primary px-4 py-2.5 text-xs inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 w-fit"
        >
          <Plus className="w-4 h-4" />
          Reportar persona o mascota
        </button>
      </section>

      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline cursor-pointer shrink-0"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* Sub-navigation & Filters */}
      <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {([
            { id: 'cases', label: `Casos (${cases.length})` },
            { id: 'matches', label: `Coincidencias (${matches.length})` },
            { id: 'claims', label: `Reclamos seguros (${claims.length})` },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === tab.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {subTab === 'cases' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {([
                { id: 'all', label: 'Todos' },
                { id: 'person', label: 'Personas' },
                { id: 'pet', label: 'Mascotas' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setKindFilter(opt.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    kindFilter === opt.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {([
                { id: 'all', label: 'Todos' },
                { id: 'missing', label: 'Extraviados' },
                { id: 'found', label: 'Encontrados' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDirectionFilter(opt.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    directionFilter === opt.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Filtrar por provincia"
              value={provinceFilter}
              onChange={(e) => setProvinceFilter(e.target.value)}
              className="nb-input w-full px-2.5 py-1.5 text-xs sm:w-auto"
            >
              <option value="">Todas las provincias</option>
              {ECUADOR_PROVINCES.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>

            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar ropa, zona o raza..."
                className="nb-input pl-8 pr-3 py-1.5 text-xs w-full sm:w-52"
              />
            </div>
          </div>
        )}
      </section>

      {loadError && (
        <div className="p-4 rounded-lg border border-red-200 bg-red-50 text-xs text-red-900">
          {loadError}
        </div>
      )}

      {/* TAB 1: CASES */}
      {subTab === 'cases' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Cases list */}
          <div className="xl:col-span-7 surface-panel overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between text-xs text-slate-500">
              <span className="font-medium text-slate-700">Reportes recientes</span>
              <span>Registros de demostración sin datos reales</span>
            </div>

            {loading ? (
              <ListSkeleton label="Cargando reportes" className="divide-y divide-slate-100" rowClassName="space-y-1.5 px-4 py-4" />
            ) : cases.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-600">
                No hay reportes con estos filtros. Prueba con otra búsqueda.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {cases.map((item) => {
                  const st = caseStatusInfo(item.status);
                  const isSelected = item.id === selectedCaseId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedCaseId(item.id);
                        setMatchSummaryText(null);
                        setMatchError(null);
                      }}
                      className={`w-full text-left px-4 py-4 transition-colors cursor-pointer ${
                        isSelected ? 'bg-emerald-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900">
                          {item.public_display_name}
                        </p>
                        <span className={`text-xs font-medium ${st.cls}`}>{st.text}</span>
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        {item.subject_kind === 'person' ? 'Persona' : 'Mascota'} ·{' '}
                        {item.direction === 'missing' ? 'Extraviado' : 'Encontrado'} ·{' '}
                        {item.province} / {item.canton} · {formatDate(item.created_at)}
                      </p>
                      <p className="text-xs text-slate-700 mt-1.5 line-clamp-2 leading-relaxed">
                        {item.clothing_or_collar ? `${item.clothing_or_collar} · ` : ''}
                        {item.physical_description}
                      </p>
                      {item.is_minor && (
                        <p className="text-xs text-amber-800 mt-1.5 flex items-center gap-1.5 font-medium">
                          <EyeOff className="w-3.5 h-3.5" />
                          Menor protegido: foto oculta y entrega solo con DINAPEN / autoridad
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Detail + AI photo match + Anti-fraud claim CTA */}
          <aside className="xl:col-span-5 surface-panel p-5 space-y-5">
            {!selectedCase ? (
              <p className="text-sm text-slate-500">Selecciona un caso para ver detalles y buscar coincidencias.</p>
            ) : (
              <>
                <div className="space-y-1.5 border-b border-slate-100 pb-4">
                  <p className="text-xs text-slate-500 font-mono">{selectedCase.case_code}</p>
                  <h2 className="text-lg font-bold text-slate-900">{selectedCase.public_display_name}</h2>
                  <p className="text-xs text-slate-600">
                    {selectedCase.species_or_profile} · {selectedCase.approximate_age} ·{' '}
                    {selectedCase.province} / {selectedCase.canton}
                  </p>
                </div>

                {selectedCase.photo_preview_url && !selectedCase.is_minor && (
                  <div className="rounded-lg overflow-hidden border border-slate-200 bg-slate-100">
                    <img
                      src={selectedCase.photo_preview_url}
                      alt={`Fotografía de ${selectedCase.public_display_name}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-52 object-cover"
                    />
                  </div>
                )}

                <div className="space-y-3 text-xs leading-relaxed">
                  <div>
                    <p className="font-medium text-slate-500">Descripción física</p>
                    <p className="text-slate-800 mt-0.5">{selectedCase.physical_description}</p>
                  </div>
                  {selectedCase.clothing_or_collar && (
                    <div>
                      <p className="font-medium text-slate-500">Ropa, collar o accesorios</p>
                      <p className="text-slate-800 mt-0.5">{selectedCase.clothing_or_collar}</p>
                    </div>
                  )}
                  {selectedCase.distinctive_marks && (
                    <div>
                      <p className="font-medium text-slate-500">Señas visibles (tatuajes, cicatrices, manchas)</p>
                      <p className="text-slate-800 mt-0.5">{selectedCase.distinctive_marks}</p>
                    </div>
                  )}
                  <div>
                    <p className="font-medium text-slate-500">Zona aproximada</p>
                    <p className="text-slate-800 mt-0.5">{selectedCase.last_seen_zone}</p>
                  </div>
                </div>

                {/* Safeguard against false claims */}
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 text-xs text-slate-700 space-y-1">
                  <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-emerald-700" />
                    Protección contra reclamos falsos
                  </p>
                  <p className="leading-relaxed">
                    {selectedCase.is_minor
                      ? 'Por seguridad de menores, no se muestran fotos ni contactos. Toda entrega requiere verificación presencial junto a DINAPEN o Policía Nacional.'
                      : 'Los datos de contacto nunca son públicos. Este caso guarda un detalle privado que solo el familiar o dueño real puede confirmar ante un revisor humano.'}
                  </p>
                </div>

                {/* Primary citizen CTA: anti-impersonation claim */}
                <button
                  type="button"
                  onClick={() => {
                    setClaimTarget(selectedCase);
                    setClaimError(null);
                  }}
                  className="nb-btn nb-btn-primary w-full px-4 py-2.5 text-xs inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {selectedCase.subject_kind === 'person'
                    ? 'Creo que es mi familiar (verificar identidad)'
                    : 'Creo que es mi mascota (verificar propiedad)'}
                </button>

                {/* Photo matching block */}
                <div className="border-t border-slate-100 pt-4 space-y-3">
                  <p className="text-xs font-semibold text-slate-900">Comparar con una foto (IA)</p>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Sube o toma una foto de referencia para que la IA compare ropa, tatuajes, manchas o collar contra los casos opuestos.
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    <label className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer">
                      <Camera className="w-3.5 h-3.5" />
                      <span>Tomar o subir foto</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        capture="environment"
                        className="sr-only"
                        onChange={(e) => handlePhotoUpload(e, 'query')}
                      />
                    </label>
                    {queryPhotoName && (
                      <span className="text-xs text-slate-500 truncate max-w-[160px]">{queryPhotoName}</span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleRunAiMatch}
                    disabled={matchLoading}
                    className="nb-btn w-full px-4 py-2 text-xs inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
                    {matchLoading ? 'Comparando casos...' : 'Buscar posibles coincidencias'}
                  </button>

                  {matchError && <p className="text-xs text-red-700">{matchError}</p>}
                  {matchSummaryText && (
                    <p className="text-xs text-slate-700 bg-emerald-50 border border-emerald-200 rounded-lg p-3 leading-relaxed">
                      {matchSummaryText}
                    </p>
                  )}

                  {selectedCaseMatches.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <p className="text-xs font-medium text-slate-500">
                        Coincidencias sugeridas ({selectedCaseMatches.length})
                      </p>
                      {selectedCaseMatches.map((m) => (
                        <div key={m.id} className="rounded-lg border border-slate-200 p-3 text-xs space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">{m.candidate_display_name}</span>
                            <span className={`font-medium ${affinityInfo(m.affinity_band).cls}`}>
                              {affinityInfo(m.affinity_band).text}
                            </span>
                          </div>
                          <p className="text-slate-600">{m.ai_rationale}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Authorized reviewer actions */}
                {canModerate && (
                  <div className="border-t border-slate-100 pt-4 space-y-2">
                    <p className="text-xs font-medium text-slate-500">Acciones de revisor autorizado</p>
                    <div className="flex flex-wrap gap-2">
                      {selectedCase.status === 'pending_review' && (
                        <button
                          type="button"
                          onClick={() => handleModerate(selectedCase.id, 'approve')}
                          className="nb-btn nb-btn-primary px-3 py-1.5 text-xs cursor-pointer"
                        >
                          Aprobar y publicar
                        </button>
                      )}
                      {selectedCase.status !== 'reunited' && (
                        <button
                          type="button"
                          onClick={() => handleModerate(selectedCase.id, 'mark_reunited')}
                          className="nb-btn px-3 py-1.5 text-xs cursor-pointer"
                        >
                          Marcar reunificado
                        </button>
                      )}
                      {selectedCase.status !== 'rejected' && (
                        <button
                          type="button"
                          onClick={() => handleModerate(selectedCase.id, 'reject')}
                          className="nb-btn px-3 py-1.5 text-xs text-red-700 cursor-pointer"
                        >
                          Descartar
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </aside>
        </div>
      )}

      {/* TAB 2: AI MATCHES */}
      {subTab === 'matches' && (
        <div className="surface-panel p-5 space-y-4">
          {matches.length === 0 ? (
            <p className="text-sm text-slate-600 py-8 text-center">
              Aún no hay coincidencias generadas. Selecciona un caso en la pestaña Casos y presiona «Buscar posibles coincidencias».
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {matches.map((m) => (
                <div key={m.id} className="py-4 first:pt-0 last:pb-0 space-y-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-900">
                      {m.source_display_name} ↔ {m.candidate_display_name}
                    </p>
                    <span className={`text-xs font-medium ${affinityInfo(m.affinity_band).cls}`}>
                      {affinityInfo(m.affinity_band).text}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed">{m.ai_rationale}</p>
                  {m.verification_checklist.length > 0 && (
                    <div className="text-xs text-slate-600 space-y-1">
                      <p className="font-medium text-slate-800">Preguntas recomendadas antes de entregar:</p>
                      <ul className="list-disc pl-5 space-y-0.5">
                        {m.verification_checklist.map((q, idx) => (
                          <li key={idx}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {canModerate && m.human_status === 'pending_human_review' && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleReviewMatch(m.id, 'confirm_reunion')}
                        className="nb-btn nb-btn-primary px-3 py-1.5 text-xs cursor-pointer"
                      >
                        Pasar a verificación presencial
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReviewMatch(m.id, 'dismiss')}
                        className="nb-btn px-3 py-1.5 text-xs cursor-pointer"
                      >
                        Descartar coincidencia
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ANTI-IMPERSONATION CLAIMS */}
      {subTab === 'claims' && (
        <div className="surface-panel p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-sm font-semibold text-slate-900">Solicitudes de verificación de entrega</h2>
            <p className="text-xs text-slate-600 mt-1">
              Los reclamos guardan la prueba privada y el contacto de forma cifrada. Ningún teléfono o dirección se libera hasta que un revisor humano confirme la identidad.
            </p>
          </div>
          {claims.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              Aún no hay solicitudes de entrega registradas.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {claims.map((clm) => {
                const st = claimStatusInfo(clm.status);
                return (
                  <div key={clm.id} className="py-4 first:pt-0 last:pb-0 space-y-2">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-semibold text-slate-900">
                        {clm.claim_code} · {clm.case_display_name}
                      </p>
                      <span className={`text-xs font-medium ${st.cls}`}>{st.text}</span>
                    </div>
                    <p className="text-xs text-slate-600">
                      Vínculo declarado: {clm.relationship_type} · Prueba privada cifrada · Verificación presencial aceptada
                      {clm.is_minor ? ' · Requiere DINAPEN / autoridad' : ''}
                    </p>
                    {clm.reviewer_note && (
                      <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
                        {clm.reviewer_note}
                      </p>
                    )}
                    {canModerate && clm.status === 'pending_verification' && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleReviewClaim(clm.id, 'authorize_supervised')}
                          className="nb-btn nb-btn-primary px-3 py-1.5 text-xs cursor-pointer"
                        >
                          Autorizar encuentro supervisado
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReviewClaim(clm.id, 'more_proof_needed')}
                          className="nb-btn px-3 py-1.5 text-xs cursor-pointer"
                        >
                          Pedir más pruebas
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReviewClaim(clm.id, 'reject')}
                          className="nb-btn px-3 py-1.5 text-xs text-red-700 cursor-pointer"
                        >
                          Rechazar
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MODAL 1: REPORT PERSON OR PET (WITH PHOTO AI TRAIT EXTRACTOR) */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setFormOpen(false)}
        >
          <form
            onSubmit={handleCreateCase}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Reportar persona o mascota</h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Sube una foto para que la IA complete los rasgos visibles y guarda un detalle secreto para verificar la entrega.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Cerrar formulario"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1.5">¿Qué reportas?</p>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setFormKind('pet');
                      setFormIsMinor(false);
                      setFormProfile('Perro mestizo');
                    }}
                    className={`py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      formKind === 'pet' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Mascota
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFormKind('person');
                      setFormProfile('Adulto');
                    }}
                    className={`py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      formKind === 'person' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Persona
                  </button>
                </div>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-600 mb-1.5">Situación</p>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setFormDirection('missing')}
                    className={`py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      formDirection === 'missing' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Extraviado
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormDirection('found')}
                    className={`py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      formDirection === 'found' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Encontrado
                  </button>
                </div>
              </div>
            </div>

            {formKind === 'person' && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formIsMinor}
                  onChange={(e) => setFormIsMinor(e.target.checked)}
                  className="accent-emerald-700"
                />
                <span>Es menor de 18 años (se ocultará su foto al público y solo se publicarán iniciales)</span>
              </label>
            )}

            {/* Photo upload + AI analyzer */}
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs">
                  <p className="font-semibold text-slate-900">Fotografía (opcional, recomendada)</p>
                  <p className="text-slate-600">Se eliminan los datos GPS antes de subirla.</p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{formPhotoName ? 'Cambiar foto' : 'Subir o tomar foto'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      capture="environment"
                      className="sr-only"
                      onChange={(e) => handlePhotoUpload(e, 'form')}
                    />
                  </label>
                  {formPhotoUrl && (
                    <button
                      type="button"
                      onClick={handleAnalyzeFormPhoto}
                      disabled={photoAnalyzing}
                      className="nb-btn nb-btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {photoAnalyzing ? 'Analizando...' : 'Analizar con IA'}
                    </button>
                  )}
                </div>
              </div>
              {formPhotoUrl && (
                <img
                  src={formPhotoUrl}
                  alt="Vista previa cargada"
                  className="w-32 h-32 object-cover rounded-lg border border-slate-200"
                />
              )}
              {photoTip && (
                <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md p-2.5">
                  Consejo de verificación: {photoTip}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Nombre o alias *</span>
                <input
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                  placeholder={formKind === 'pet' ? 'Ej: Canela' : 'Ej: María P.'}
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Edad aproximada</span>
                <input
                  value={formAge}
                  onChange={(e) => setFormAge(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                  placeholder={formKind === 'pet' ? 'Ej: 3 años' : 'Ej: 65 años'}
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Provincia *</span>
                <select
                  value={formProvince}
                  onChange={(e) => setFormProvince(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                >
                  {ECUADOR_PROVINCES.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Cantón *</span>
                <input
                  required
                  value={formCanton}
                  onChange={(e) => setFormCanton(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                  placeholder="Ej: Portoviejo"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Zona aproximada donde se vio o encontró *</span>
              <input
                required
                value={formZone}
                onChange={(e) => setFormZone(e.target.value)}
                className="nb-input w-full px-3 py-2"
                placeholder="No escribas tu dirección exacta de domicilio"
              />
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Descripción física *</span>
              <textarea
                required
                rows={2}
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
                className="nb-input w-full px-3 py-2"
                placeholder="Cabello, pelaje, contextura, estatura o tamaño aproximado"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Ropa, collar o accesorios</span>
                <input
                  value={formClothing}
                  onChange={(e) => setFormClothing(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                  placeholder="Colores y prendas visibles"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Tatuajes, cicatrices o manchas visibles</span>
                <input
                  value={formMarks}
                  onChange={(e) => setFormMarks(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                  placeholder="Solo señales visibles públicas"
                />
              </label>
            </div>

            {/* Anti-fraud private secret */}
            <label className="block space-y-1 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3.5">
              <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-emerald-700" />
                Detalle secreto para evitar reclamos falsos (nunca se publica)
              </span>
              <textarea
                rows={2}
                value={formSecret}
                onChange={(e) => setFormSecret(e.target.value)}
                className="nb-input w-full px-3 py-2 mt-1.5"
                placeholder={
                  formKind === 'pet'
                    ? 'Ej: número de microchip, veterinaria, seña oculta en el abdomen o truco único al llamarla.'
                    : 'Ej: lunar oculto, apodo familiar, medicamento exacto o escuela.'
                }
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Tu nombre (privado) *</span>
                <input
                  required
                  value={formReporterName}
                  onChange={(e) => setFormReporterName(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Teléfono o correo (cifrado) *</span>
                <input
                  required
                  value={formReporterContact}
                  onChange={(e) => setFormReporterContact(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                />
              </label>
            </div>

            <div className="space-y-2 text-xs text-slate-700">
              {formKind === 'person' && formIsMinor && (
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formGuardianAuth}
                    onChange={(e) => setFormGuardianAuth(e.target.checked)}
                    className="accent-emerald-700 mt-0.5"
                  />
                  <span>Confirmo que soy representante legal o autoridad autorizada para reportar a este menor.</span>
                </label>
              )}
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formConsent}
                  onChange={(e) => setFormConsent(e.target.checked)}
                  className="accent-emerald-700 mt-0.5"
                />
                <span>Autorizo el tratamiento privado de estos datos únicamente para ayudar a la reunificación conforme a la LOPDP Ecuador.</span>
              </label>
            </div>

            {formError && <p className="text-xs text-red-700">{formError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="nb-btn px-4 py-2 text-xs cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={formSubmitting}
                className="nb-btn nb-btn-primary px-5 py-2 text-xs cursor-pointer disabled:opacity-60"
              >
                {formSubmitting ? 'Enviando...' : 'Enviar para revisión'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 2: ANTI-IMPERSONATION CLAIM REQUEST */}
      {claimTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setClaimTarget(null)}
        >
          <form
            onSubmit={handleSubmitClaim}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Solicitar verificación segura</h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Caso: {claimTarget.public_display_name} ({claimTarget.case_code})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setClaimTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 leading-relaxed">
              {claimTarget.is_minor
                ? 'Importante: por tratarse de un menor de edad, ninguna entrega se hace por mensajes. Un revisor coordinará únicamente a través de DINAPEN o autoridad competente con cédula en persona.'
                : 'No compartimos el teléfono ni la dirección de quien hizo el reporte. Describe una prueba o seña privada para que un revisor humano verifique tu vínculo.'}
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">Vínculo o parentesco *</span>
              <select
                value={claimRelation}
                onChange={(e) => setClaimRelation(e.target.value)}
                className="nb-input w-full px-3 py-2"
              >
                <option value="Familiar directo">Familiar directo</option>
                <option value="Representante / tutor legal">Representante / tutor legal</option>
                <option value="Propietario / dueño de mascota">Propietario / dueño de mascota</option>
                <option value="Autoridad o refugio acreditado">Autoridad o refugio acreditado</option>
              </select>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Tu nombre completo *</span>
                <input
                  required
                  value={claimName}
                  onChange={(e) => setClaimName(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-700">Tu teléfono o correo *</span>
                <input
                  required
                  value={claimContact}
                  onChange={(e) => setClaimContact(e.target.value)}
                  className="nb-input w-full px-3 py-2"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-slate-700">
                Detalle privado que solo el familiar o dueño real conoce *
              </span>
              <textarea
                required
                rows={3}
                value={claimProof}
                onChange={(e) => setClaimProof(e.target.value)}
                className="nb-input w-full px-3 py-2"
                placeholder={
                  claimTarget.subject_kind === 'pet'
                    ? 'Número de microchip, veterinaria, seña oculta o marca en la placa...'
                    : 'Marca de nacimiento no pública, apodo familiar, medicamento, escuela o referencia de foto previa...'
                }
              />
            </label>

            <div className="space-y-2 text-xs text-slate-700">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={claimIdAgreed}
                  onChange={(e) => setClaimIdAgreed(e.target.checked)}
                  className="accent-emerald-700 mt-0.5"
                />
                <span>Acepto presentar mi documento de identidad en persona (y respaldo legal si corresponde) antes de cualquier entrega.</span>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={claimConsent}
                  onChange={(e) => setClaimConsent(e.target.checked)}
                  className="accent-emerald-700 mt-0.5"
                />
                <span>Autorizo el uso confidencial de esta información solo para verificar mi solicitud (LOPDP Ecuador).</span>
              </label>
            </div>

            {claimError && <p className="text-xs text-red-700">{claimError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setClaimTarget(null)}
                className="nb-btn px-4 py-2 text-xs cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={claimSubmitting}
                className="nb-btn nb-btn-primary px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {claimSubmitting ? 'Enviando...' : 'Enviar solicitud segura'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
