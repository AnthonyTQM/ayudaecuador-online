import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Link2,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import {
  ECUADOR_PROVINCES,
  EMERGENCY_ALERT_LABELS,
  EMERGENCY_CATEGORIES,
  EMERGENCY_CATEGORY_LABELS,
  EMERGENCY_STATUS_LABELS,
  FACT_CHECK_VERDICT_LABELS,
  NEED_CATEGORIES,
  type EmergencyAlertLevel,
  type EmergencyStatus,
  type EmergencyTypeId,
  type FactCheckAiAnalysis,
  type FactCheckItem,
  type FactCheckMediaKind,
  type FactCheckVerdict,
  type NeedCategory,
  type RegisteredEmergency,
} from '../types/sitedeck';
import ListSkeleton from './shell/ListSkeleton';
import { curatorAuthHeaders } from '../lib/curatorSession';

interface FactCheckDeskProps {
  activeRole: TacticalRoleId;
  onSelectRole: (role: TacticalRoleId) => void;
  onEmergenciesChanged?: () => void;
}

const PLATFORMS = [
  'X / Twitter',
  'Facebook',
  'TikTok',
  'Instagram',
  'WhatsApp / Telegram',
  'YouTube',
  'Portal web / medio',
  'Documento / captura directa',
];

function verdictTone(verdict: FactCheckVerdict): string {
  if (verdict === 'verificado_real') return 'text-emerald-700';
  if (verdict === 'falso_manipulado') return 'text-red-700';
  if (verdict === 'fuera_de_contexto' || verdict === 'parcialmente_cierto') return 'text-amber-700';
  return 'text-slate-600';
}

function emergencyStatusTone(status: EmergencyStatus): string {
  if (status === 'activa_verificada') return 'text-emerald-700';
  if (status === 'en_monitoreo') return 'text-amber-700';
  if (status === 'rechazada') return 'text-red-700';
  return 'text-slate-600';
}

async function stripExifToJpegDataUrl(file: File): Promise<{ dataUrl: string; name: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 1400;
        let { width, height } = img;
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
          reject(new Error('No se pudo procesar la imagen.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.86), name: file.name });
      };
      img.onerror = () => reject(new Error('Archivo de imagen inválido.'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    reader.readAsDataURL(file);
  });
}

async function readDocumentDataUrl(file: File): Promise<{ dataUrl: string; name: string }> {
  return new Promise((resolve, reject) => {
    if (file.size > 2.8 * 1024 * 1024) {
      reject(new Error('El documento supera el límite de 2.8 MB.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({ dataUrl: String(reader.result), name: file.name });
    reader.onerror = () => reject(new Error('No se pudo leer el documento.'));
    reader.readAsDataURL(file);
  });
}

export default function FactCheckDesk({
  activeRole,
  onSelectRole,
  onEmergenciesChanged,
}: FactCheckDeskProps) {
  const isEditor = activeRole === 'official_media' || activeRole === 'super_admin';
  const [tab, setTab] = useState<'factcheck' | 'emergencies'>('factcheck');

  // Data
  const [factChecks, setFactChecks] = useState<FactCheckItem[]>([]);
  const [emergencies, setEmergencies] = useState<RegisteredEmergency[]>([]);
  const [loading, setLoading] = useState(false);

  // Filters
  const [fcQuery, setFcQuery] = useState('');
  const [fcVerdictFilter, setFcVerdictFilter] = useState('');

  // Fact-check submission state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mediaKind, setMediaKind] = useState<FactCheckMediaKind>('url');
  const [headline, setHeadline] = useState('');
  const [claimSummary, setClaimSummary] = useState('');
  const [platform, setPlatform] = useState(PLATFORMS[0]);
  const [sourceUrl, setSourceUrl] = useState('');
  const [fcProvince, setFcProvince] = useState('Nacional');
  const [fcEmergencyId, setFcEmergencyId] = useState('');
  const [verdict, setVerdict] = useState<FactCheckVerdict>('en_revision');
  const [explanation, setExplanation] = useState('');
  const [refLabel, setRefLabel] = useState('');
  const [refUrl, setRefUrl] = useState('');
  const [authorName, setAuthorName] = useState('');
  const [attachmentDataUrl, setAttachmentDataUrl] = useState<string | null>(null);
  const [attachmentName, setAttachmentName] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiAnalysis, setAiAnalysis] = useState<FactCheckAiAnalysis | null>(null);
  const [fcError, setFcError] = useState<string | null>(null);
  const [fcSuccess, setFcSuccess] = useState<string | null>(null);
  const [fcSubmitting, setFcSubmitting] = useState(false);

  // Inline reviewer modal/row state
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [reviewVerdict, setReviewVerdict] = useState<FactCheckVerdict>('falso_manipulado');
  const [reviewExplanation, setReviewExplanation] = useState('');
  const [reviewRefUrl, setReviewRefUrl] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);

  // Emergency registry state
  const [emTitle, setEmTitle] = useState('');
  const [emCategory, setEmCategory] = useState<EmergencyTypeId>('inundaciones');
  const [emAlert, setEmAlert] = useState<EmergencyAlertLevel>('naranja');
  const [emProvinces, setEmProvinces] = useState<string[]>([]);
  const [emCantons, setEmCantons] = useState('');
  const [emOrg, setEmOrg] = useState('');
  const [emSourceLabel, setEmSourceLabel] = useState('');
  const [emSourceUrl, setEmSourceUrl] = useState('');
  const [emDate, setEmDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [emSummary, setEmSummary] = useState('');
  const [emNeeds, setEmNeeds] = useState<NeedCategory[]>([]);
  const [emValidateNow, setEmValidateNow] = useState(true);
  const [emError, setEmError] = useState<string | null>(null);
  const [emSuccess, setEmSuccess] = useState<string | null>(null);
  const [emSubmitting, setEmSubmitting] = useState(false);
  const [emActionBusy, setEmActionBusy] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const fcParams = new URLSearchParams();
      if (fcVerdictFilter) fcParams.set('verdict', fcVerdictFilter);
      if (fcQuery.trim()) fcParams.set('q', fcQuery.trim());

      const [fcRes, emRes] = await Promise.all([
        fetch(`/api/v1/factcheck?${fcParams.toString()}`),
        fetch('/api/v1/emergencies'),
      ]);
      const fcJson = await fcRes.json();
      const emJson = await emRes.json();
      if (fcRes.ok && Array.isArray(fcJson.items)) setFactChecks(fcJson.items);
      if (emRes.ok && Array.isArray(emJson.emergencies)) setEmergencies(emJson.emergencies);
    } finally {
      setLoading(false);
    }
  }, [fcQuery, fcVerdictFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFcError(null);
    try {
      if (file.type.startsWith('image/')) {
        const processed = await stripExifToJpegDataUrl(file);
        setAttachmentDataUrl(processed.dataUrl);
        setAttachmentName(processed.name);
        setMediaKind('imagen');
      } else if (file.type === 'application/pdf' || file.type === 'text/plain') {
        const processed = await readDocumentDataUrl(file);
        setAttachmentDataUrl(processed.dataUrl);
        setAttachmentName(processed.name);
        setMediaKind('documento');
      } else {
        setFcError('Solo se permiten imágenes (JPG/PNG/WebP) o documentos (PDF/TXT).');
      }
    } catch (err) {
      setFcError(err instanceof Error ? err.message : 'No se pudo cargar el archivo.');
    }
  };

  const handleAnalyzeWithAi = async () => {
    setAiLoading(true);
    setFcError(null);
    try {
      const res = await fetch('/api/v1/factcheck/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          headline,
          claim_summary: claimSummary,
          source_url: sourceUrl,
          platform,
          attachment_data_url: attachmentDataUrl || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFcError(json.error || 'No se pudo ejecutar el asistente de revisión.');
        return;
      }
      setAiAnalysis(json.analysis as FactCheckAiAnalysis);
      if (isEditor && json.analysis?.recommended_verdict) {
        setVerdict(json.analysis.recommended_verdict);
      }
    } catch {
      setFcError('Error de conexión con el asistente de revisión.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleSubmitFactCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    setFcError(null);
    setFcSuccess(null);
    setFcSubmitting(true);
    try {
      const res = await fetch('/api/v1/factcheck', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          headline,
          claim_summary: claimSummary,
          media_kind: mediaKind,
          platform,
          source_url: sourceUrl,
          file_name: attachmentName,
          attachment_data_url: attachmentDataUrl || undefined,
          province: fcProvince,
          emergency_id: fcEmergencyId || undefined,
          verdict: isEditor ? verdict : 'en_revision',
          explanation,
          reference_source_label: refLabel,
          reference_source_url: refUrl,
          submitted_by_name: authorName || (isEditor ? 'Redacción verificada' : 'Reporte ciudadano'),
          ai_analysis: aiAnalysis,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFcError(json.error || 'No se pudo guardar la verificación.');
        return;
      }
      setFcSuccess(json.message);
      setHeadline('');
      setClaimSummary('');
      setSourceUrl('');
      setExplanation('');
      setRefLabel('');
      setRefUrl('');
      setAttachmentDataUrl(null);
      setAttachmentName(null);
      setAiAnalysis(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadAll();
    } catch {
      setFcError('Error de red al enviar la verificación.');
    } finally {
      setFcSubmitting(false);
    }
  };

  const handleSaveReview = async (id: string) => {
    setReviewBusy(true);
    setFcError(null);
    try {
      const res = await fetch(`/api/v1/factcheck/${encodeURIComponent(id)}/review`, {
        method: 'PATCH',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          verdict: reviewVerdict,
          explanation: reviewExplanation,
          reference_source_url: reviewRefUrl,
          reference_source_label: 'Fuente de contraste',
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFcError(json.error || 'No se pudo publicar el veredicto.');
        return;
      }
      setReviewingId(null);
      setReviewExplanation('');
      setReviewRefUrl('');
      await loadAll();
    } finally {
      setReviewBusy(false);
    }
  };

  const toggleEmProvince = (prov: string) => {
    setEmProvinces((prev) =>
      prev.includes(prov) ? prev.filter((p) => p !== prov) : [...prev, prov]
    );
  };

  const toggleEmNeed = (cat: NeedCategory) => {
    setEmNeeds((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleCreateEmergency = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmError(null);
    setEmSuccess(null);
    setEmSubmitting(true);
    try {
      const res = await fetch('/api/v1/emergencies', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          title: emTitle,
          category: emCategory,
          alert_level: emAlert,
          provinces: emProvinces,
          cantons: emCantons,
          issuing_org: emOrg,
          source_label: emSourceLabel || emOrg,
          source_url: emSourceUrl,
          event_date: emDate,
          summary: emSummary,
          recommended_categories: emNeeds,
          validate_now: isEditor && emValidateNow,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setEmError(json.error || 'No se pudo registrar la emergencia.');
        return;
      }
      setEmSuccess(json.message);
      setEmTitle('');
      setEmCantons('');
      setEmOrg('');
      setEmSourceLabel('');
      setEmSourceUrl('');
      setEmSummary('');
      setEmProvinces([]);
      setEmNeeds([]);
      await loadAll();
      onEmergenciesChanged?.();
    } catch {
      setEmError('Error de conexión al registrar la emergencia.');
    } finally {
      setEmSubmitting(false);
    }
  };

  const handleChangeEmergencyStatus = async (id: string, status: EmergencyStatus) => {
    setEmActionBusy(id);
    setEmError(null);
    try {
      const res = await fetch(`/api/v1/emergencies/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          status,
          note: `Actualizado a ${EMERGENCY_STATUS_LABELS[status]} desde mesa editorial.`,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setEmError(json.error || 'No se pudo actualizar el estado.');
        return;
      }
      await loadAll();
      onEmergenciesChanged?.();
    } finally {
      setEmActionBusy(null);
    }
  };

  const activeEmergenciesCount = useMemo(
    () => emergencies.filter((e) => e.status === 'activa_verificada' || e.status === 'en_monitoreo').length,
    [emergencies]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="border-b border-slate-200 pb-6 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="max-w-2xl">
          <p className="text-xs font-medium text-emerald-700 mb-2">
            Mesa editorial y control contra desinformación
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            Verificación y emergencias reales
          </h1>
          <p className="mt-2 text-sm sm:text-base text-slate-600 leading-relaxed">
            Revisa enlaces de redes sociales, fotos o documentos antes de compartirlos y registra emergencias únicamente con fuentes oficiales comprobables.
          </p>
          <p className="mt-2 text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Suscripción RSS 2.0:</span>
            <a
              href="/api/v1/feeds/factcheck.rss"
              target="_blank"
              rel="noreferrer"
              className="text-emerald-800 hover:text-emerald-950 underline underline-offset-2"
            >
              Verificaciones
            </a>
            <span aria-hidden="true">·</span>
            <a
              href="/api/v1/feeds/emergencies.rss"
              target="_blank"
              rel="noreferrer"
              className="text-emerald-800 hover:text-emerald-950 underline underline-offset-2"
            >
              Emergencias validadas
            </a>
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-500 shrink-0">
          <span>Perfil editorial:</span>
          <select
            value={activeRole}
            onChange={(e) => onSelectRole(e.target.value as TacticalRoleId)}
            aria-label="Cambiar rol editorial"
            className="nb-input px-2.5 py-1.5 text-xs font-medium text-slate-800"
          >
            <option value="public">Ciudadano (envía a revisión)</option>
            <option value="official_media">Periodista / Medio verificado</option>
            <option value="super_admin">Administrador (super_admin)</option>
          </select>
        </label>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('factcheck')}
            className={`px-4 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors whitespace-nowrap ${
              tab === 'factcheck' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Verificar publicaciones y archivos ({factChecks.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('emergencies')}
            className={`px-4 py-1.5 text-xs font-medium rounded-md cursor-pointer transition-colors whitespace-nowrap ${
              tab === 'emergencies' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Registro de emergencias ({activeEmergenciesCount} activas)
          </button>
        </div>

        <p className="text-xs text-slate-500">
          {isEditor
            ? 'Con tu credencial activa puedes validar emergencias y publicar veredictos.'
            : 'Modo ciudadano: tus envíos pasan a revisión de periodistas verificados.'}
        </p>
      </div>

      {tab === 'factcheck' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Fact-check submission form */}
          <form onSubmit={handleSubmitFactCheck} className="lg:col-span-5 surface-panel p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Publicar o enviar a verificación
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Calculamos una huella digital SHA-256 para detectar videos, fotos o PDFs reciclados.
              </p>
            </div>

            <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 rounded-lg">
              {([
                { id: 'url', label: 'Enlace', icon: Link2 },
                { id: 'imagen', label: 'Foto', icon: ImageIcon },
                { id: 'documento', label: 'Documento', icon: FileText },
                { id: 'texto', label: 'Texto', icon: ShieldCheck },
              ] as const).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMediaKind(item.id)}
                    className={`py-1.5 px-1 text-[11px] font-medium rounded-md cursor-pointer inline-flex items-center justify-center gap-1 transition-colors ${
                      mediaKind === item.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    {item.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1">
              <label htmlFor="fc-headline" className="text-xs font-medium text-slate-600 block">
                Titular o descripción breve
              </label>
              <input
                id="fc-headline"
                type="text"
                required
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder="Ej: Video viral afirma que se rompió un puente en..."
                className="nb-input w-full px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="fc-platform" className="text-xs font-medium text-slate-600 block">
                  Plataforma / origen
                </label>
                <select
                  id="fc-platform"
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-xs"
                >
                  {PLATFORMS.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="fc-province" className="text-xs font-medium text-slate-600 block">
                  Provincia
                </label>
                <select
                  id="fc-province"
                  value={fcProvince}
                  onChange={(e) => setFcProvince(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-xs"
                >
                  <option value="Nacional">Nacional</option>
                  {ECUADOR_PROVINCES.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="fc-url" className="text-xs font-medium text-slate-600 block">
                Enlace de la publicación, video o noticia (HTTPS)
              </label>
              <input
                id="fc-url"
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://..."
                className="nb-input w-full px-3 py-2 text-xs"
              />
            </div>

            {(mediaKind === 'imagen' || mediaKind === 'documento') && (
              <div className="space-y-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf,text/plain"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="nb-btn w-full py-2.5 text-xs inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {attachmentName
                    ? `Archivo listo: ${attachmentName}`
                    : 'Subir foto (JPG/PNG/WebP) o documento (PDF/TXT)'}
                </button>
                {attachmentDataUrl && mediaKind === 'imagen' && (
                  <img
                    src={attachmentDataUrl}
                    alt="Vista previa sin metadatos EXIF"
                    className="w-full max-h-40 object-cover rounded-lg border border-slate-200"
                  />
                )}
              </div>
            )}

            <div className="space-y-1">
              <label htmlFor="fc-claim" className="text-xs font-medium text-slate-600 block">
                ¿Qué afirma este contenido?
              </label>
              <textarea
                id="fc-claim"
                rows={3}
                required
                value={claimSummary}
                onChange={(e) => setClaimSummary(e.target.value)}
                placeholder="Resume la afirmación, fecha que menciona o qué pide difundir..."
                className="nb-input w-full px-3 py-2 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAnalyzeWithAi}
                disabled={aiLoading}
                className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-3.5 h-3.5 text-emerald-700" />
                {aiLoading ? 'Analizando...' : 'Analizar señales con IA'}
              </button>
              <span className="text-[11px] text-slate-400">
                Solo apoyo editorial; el veredicto siempre es humano.
              </span>
            </div>

            {aiAnalysis && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1.5 text-xs">
                <p className="font-semibold text-slate-900">
                  Señal de riesgo: <span className={aiAnalysis.risk_signal === 'alto' ? 'text-red-700' : aiAnalysis.risk_signal === 'medio' ? 'text-amber-700' : 'text-emerald-700'}>{aiAnalysis.risk_signal}</span>
                  {' · '}Sugerencia: {FACT_CHECK_VERDICT_LABELS[aiAnalysis.recommended_verdict]}
                </p>
                <p className="text-slate-600 leading-relaxed">{aiAnalysis.summary}</p>
                {aiAnalysis.verification_questions?.length > 0 && (
                  <p className="text-slate-500">
                    <strong>Comprobar:</strong> {aiAnalysis.verification_questions.join(' · ')}
                  </p>
                )}
              </div>
            )}

            {emergencies.length > 0 && (
              <div className="space-y-1">
                <label htmlFor="fc-em" className="text-xs font-medium text-slate-600 block">
                  Asociar a emergencia registrada (opcional)
                </label>
                <select
                  id="fc-em"
                  value={fcEmergencyId}
                  onChange={(e) => setFcEmergencyId(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-xs"
                >
                  <option value="">Ninguna específica</option>
                  {emergencies.map((em) => (
                    <option key={em.id} value={em.id}>
                      {em.code} · {em.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {isEditor && (
              <div className="border-t border-slate-100 pt-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="fc-verdict" className="text-xs font-medium text-slate-600 block">
                      Veredicto editorial
                    </label>
                    <select
                      id="fc-verdict"
                      value={verdict}
                      onChange={(e) => setVerdict(e.target.value as FactCheckVerdict)}
                      className="nb-input w-full px-3 py-2 text-xs font-medium"
                    >
                      {(Object.keys(FACT_CHECK_VERDICT_LABELS) as FactCheckVerdict[]).map((v) => (
                        <option key={v} value={v}>{FACT_CHECK_VERDICT_LABELS[v]}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="fc-author" className="text-xs font-medium text-slate-600 block">
                      Medio o periodista
                    </label>
                    <input
                      id="fc-author"
                      type="text"
                      value={authorName}
                      onChange={(e) => setAuthorName(e.target.value)}
                      placeholder="Ej: Redacción / Verificador"
                      className="nb-input w-full px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="fc-expl" className="text-xs font-medium text-slate-600 block">
                    Explicación pública / evidencia
                  </label>
                  <textarea
                    id="fc-expl"
                    rows={2}
                    value={explanation}
                    onChange={(e) => setExplanation(e.target.value)}
                    placeholder="Indica cómo se contrastó (fecha real, geolocalización, vocero oficial)..."
                    className="nb-input w-full px-3 py-2 text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={refLabel}
                    onChange={(e) => setRefLabel(e.target.value)}
                    placeholder="Nombre de fuente de contraste"
                    className="nb-input px-3 py-2 text-xs"
                  />
                  <input
                    type="url"
                    value={refUrl}
                    onChange={(e) => setRefUrl(e.target.value)}
                    placeholder="https://fuente-oficial..."
                    className="nb-input px-3 py-2 text-xs"
                  />
                </div>
              </div>
            )}

            {fcError && <p className="text-xs text-red-700">{fcError}</p>}
            {fcSuccess && <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{fcSuccess}</p>}

            <button
              type="submit"
              disabled={fcSubmitting}
              className="nb-btn nb-btn-primary w-full py-2.5 text-xs cursor-pointer disabled:opacity-60"
            >
              {fcSubmitting
                ? 'Guardando...'
                : isEditor
                  ? 'Publicar verificación'
                  : 'Enviar a revisión de periodistas'}
            </button>
          </form>

          {/* Right: Searchable public fact-check feed */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={fcQuery}
                  onChange={(e) => setFcQuery(e.target.value)}
                  placeholder="Buscar por enlace, palabra clave, folio o hash SHA-256"
                  className="nb-input w-full pl-9 pr-3 py-2 text-xs"
                />
              </div>
              <select
                value={fcVerdictFilter}
                onChange={(e) => setFcVerdictFilter(e.target.value)}
                aria-label="Filtrar por veredicto"
                className="nb-input px-3 py-2 text-xs"
              >
                <option value="">Todos los veredictos</option>
                {(Object.keys(FACT_CHECK_VERDICT_LABELS) as FactCheckVerdict[]).map((v) => (
                  <option key={v} value={v}>{FACT_CHECK_VERDICT_LABELS[v]}</option>
                ))}
              </select>
            </div>

            <div className="surface-panel divide-y divide-slate-100">
              {loading && factChecks.length === 0 ? (
                <ListSkeleton label="Cargando verificaciones" className="divide-y divide-slate-100" />
              ) : factChecks.length === 0 ? (
                <div className="p-8 text-center space-y-1.5">
                  <p className="text-sm font-medium text-slate-800">
                    No hay verificaciones registradas todavía.
                  </p>
                  <p className="text-xs text-slate-500">
                    Usa el formulario para comprobar un enlace de redes sociales, captura, foto o documento antes de compartirlo.
                  </p>
                </div>
              ) : (
                factChecks.map((item) => (
                  <article key={item.id} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`font-semibold ${verdictTone(item.verdict)}`}>
                          {FACT_CHECK_VERDICT_LABELS[item.verdict]}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono text-slate-500">{item.folio}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-500">{item.platform} · {item.province}</span>
                      </div>
                      <span className="text-[11px] text-slate-400">
                        {item.published_at ? item.published_at.slice(0, 10) : item.created_at.slice(0, 10)}
                      </span>
                    </div>

                    <h3 className="text-sm font-semibold text-slate-900">{item.headline}</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{item.claim_summary}</p>

                    {item.image_preview_data_url && (
                      <img
                        src={item.image_preview_data_url}
                        alt={item.headline}
                        className="max-h-44 rounded-lg border border-slate-200 object-cover"
                      />
                    )}

                    {item.explanation && (
                      <p className="text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 leading-relaxed">
                        <strong>Conclusión editorial:</strong> {item.explanation}
                      </p>
                    )}

                    {item.duplicate_of_folio && (
                      <p className="text-xs font-medium text-amber-800">
                        Huella SHA-256 repetida: coincide con {item.duplicate_of_folio}.
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
                      <span className="font-mono">SHA-256: {item.content_sha256.slice(0, 16)}…</span>
                      {item.source_url && (
                        <a
                          href={item.source_url}
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-2 hover:text-slate-900 inline-flex items-center gap-1"
                        >
                          Publicación evaluada
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {item.reference_sources.map((src, i) => (
                        <a
                          key={`${item.id}-src-${i}`}
                          href={src.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-emerald-700 underline underline-offset-2 hover:text-emerald-900 inline-flex items-center gap-1"
                        >
                          Fuente: {src.label}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ))}
                    </div>

                    {isEditor && (
                      <div className="pt-1">
                        {reviewingId === item.id ? (
                          <div className="border-t border-slate-100 pt-3 space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <select
                                value={reviewVerdict}
                                onChange={(e) => setReviewVerdict(e.target.value as FactCheckVerdict)}
                                className="nb-input px-2.5 py-1.5 text-xs"
                              >
                                {(Object.keys(FACT_CHECK_VERDICT_LABELS) as FactCheckVerdict[]).map((v) => (
                                  <option key={v} value={v}>{FACT_CHECK_VERDICT_LABELS[v]}</option>
                                ))}
                              </select>
                              <input
                                type="url"
                                value={reviewRefUrl}
                                onChange={(e) => setReviewRefUrl(e.target.value)}
                                placeholder="https://fuente-de-contraste..."
                                className="nb-input px-2.5 py-1.5 text-xs"
                              />
                            </div>
                            <textarea
                              rows={2}
                              value={reviewExplanation}
                              onChange={(e) => setReviewExplanation(e.target.value)}
                              placeholder="Explica la evidencia verificada..."
                              className="nb-input w-full px-2.5 py-1.5 text-xs"
                            />
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={reviewBusy}
                                onClick={() => handleSaveReview(item.id)}
                                className="nb-btn nb-btn-primary px-3 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                                Publicar veredicto
                              </button>
                              <button
                                type="button"
                                onClick={() => setReviewingId(null)}
                                className="nb-btn px-3 py-1.5 text-xs cursor-pointer"
                              >
                                Cancelar
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setReviewingId(item.id);
                              setReviewVerdict(item.verdict === 'en_revision' ? 'falso_manipulado' : item.verdict);
                              setReviewExplanation(item.explanation || '');
                            }}
                            className="text-xs font-medium text-emerald-700 hover:text-emerald-900 cursor-pointer"
                          >
                            Emitir o actualizar veredicto
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'emergencies' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Register real emergency with mandatory source URL */}
          <form onSubmit={handleCreateEmergency} className="lg:col-span-5 surface-panel p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Registrar emergencia con fuente
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                No se precargan emergencias antiguas. Toda entrada exige un enlace HTTPS de respaldo verificable.
              </p>
            </div>

            <div className="space-y-1">
              <label htmlFor="em-title" className="text-xs font-medium text-slate-600 block">
                Nombre de la emergencia actual
              </label>
              <input
                id="em-title"
                type="text"
                required
                value={emTitle}
                onChange={(e) => setEmTitle(e.target.value)}
                placeholder="Ej: Desbordamiento río / Corte de vía en..."
                className="nb-input w-full px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="em-cat" className="text-xs font-medium text-slate-600 block">
                  Tipo
                </label>
                <select
                  id="em-cat"
                  value={emCategory}
                  onChange={(e) => setEmCategory(e.target.value as EmergencyTypeId)}
                  className="nb-input w-full px-2.5 py-2 text-xs"
                >
                  {EMERGENCY_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>{c.shortLabel}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="em-alert" className="text-xs font-medium text-slate-600 block">
                  Nivel
                </label>
                <select
                  id="em-alert"
                  value={emAlert}
                  onChange={(e) => setEmAlert(e.target.value as EmergencyAlertLevel)}
                  className="nb-input w-full px-2.5 py-2 text-xs"
                >
                  {(Object.keys(EMERGENCY_ALERT_LABELS) as EmergencyAlertLevel[]).map((lvl) => (
                    <option key={lvl} value={lvl}>{EMERGENCY_ALERT_LABELS[lvl]}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="em-date" className="text-xs font-medium text-slate-600 block">
                  Fecha
                </label>
                <input
                  id="em-date"
                  type="date"
                  value={emDate}
                  onChange={(e) => setEmDate(e.target.value)}
                  className="nb-input w-full px-2.5 py-2 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-600 block">
                Provincias afectadas ({emProvinces.length})
              </span>
              <div className="max-h-32 overflow-y-auto border border-slate-200 rounded-lg p-2 grid grid-cols-2 gap-1 text-xs">
                {ECUADOR_PROVINCES.map((prov) => (
                  <label key={prov} className="flex items-center gap-1.5 cursor-pointer px-1 py-0.5 rounded hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={emProvinces.includes(prov)}
                      onChange={() => toggleEmProvince(prov)}
                      className="accent-emerald-700"
                    />
                    <span className="truncate">{prov}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={emCantons}
                onChange={(e) => setEmCantons(e.target.value)}
                placeholder="Cantones / zonas (opcional)"
                className="nb-input px-3 py-2 text-xs"
              />
              <input
                type="text"
                required
                value={emOrg}
                onChange={(e) => setEmOrg(e.target.value)}
                placeholder="Entidad o medio emisor *"
                className="nb-input px-3 py-2 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                value={emSourceLabel}
                onChange={(e) => setEmSourceLabel(e.target.value)}
                placeholder="Nombre de la fuente / resolución"
                className="nb-input px-3 py-2 text-xs"
              />
              <input
                type="url"
                required
                value={emSourceUrl}
                onChange={(e) => setEmSourceUrl(e.target.value)}
                placeholder="https://fuente-oficial... *"
                className="nb-input px-3 py-2 text-xs"
              />
            </div>

            <textarea
              rows={3}
              required
              value={emSummary}
              onChange={(e) => setEmSummary(e.target.value)}
              placeholder="Resumen verificable de la situación y afectaciones actuales..."
              className="nb-input w-full px-3 py-2 text-xs"
            />

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-slate-600 block">
                Apoyos prioritarios sugeridos (opcional)
              </span>
              <div className="max-h-28 overflow-y-auto border border-slate-200 rounded-lg p-2 grid grid-cols-2 gap-1 text-xs">
                {NEED_CATEGORIES.map((cat) => (
                  <label key={cat.id} className="flex items-center gap-1.5 cursor-pointer px-1 py-0.5 rounded hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={emNeeds.includes(cat.id)}
                      onChange={() => toggleEmNeed(cat.id)}
                      className="accent-emerald-700"
                    />
                    <span className="truncate">{cat.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {isEditor && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={emValidateNow}
                  onChange={(e) => setEmValidateNow(e.target.checked)}
                  className="accent-emerald-700"
                />
                Publicar inmediatamente como activa y verificada
              </label>
            )}

            {emError && <p className="text-xs text-red-700">{emError}</p>}
            {emSuccess && <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">{emSuccess}</p>}

            <button
              type="submit"
              disabled={emSubmitting}
              className="nb-btn nb-btn-primary w-full py-2.5 text-xs cursor-pointer disabled:opacity-60"
            >
              {emSubmitting
                ? 'Registrando...'
                : isEditor && emValidateNow
                  ? 'Registrar y validar emergencia'
                  : 'Enviar emergencia para validación'}
            </button>
          </form>

          {/* Right: Managed emergencies list */}
          <div className="lg:col-span-7 surface-panel divide-y divide-slate-100">
            {emergencies.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800">
                  Aún no hay emergencias registradas en el panel.
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                  Al registrar y validar una emergencia con su fuente oficial, aparecerá automáticamente en el Constructor de informes, en Noticias y alertas y en el Priorizador de donaciones.
                </p>
              </div>
            ) : (
              emergencies.map((em) => (
                <article key={em.id} className="p-5 space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`font-semibold ${emergencyStatusTone(em.status)}`}>
                        {EMERGENCY_STATUS_LABELS[em.status]}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="font-medium text-slate-700">
                        {EMERGENCY_ALERT_LABELS[em.alert_level]}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-slate-500">{em.code}</span>
                    </div>
                    <span className="text-slate-400 tabular-nums">{em.event_date}</span>
                  </div>

                  <h3 className="text-base font-semibold text-slate-900">{em.title}</h3>
                  <p className="text-xs text-slate-500">
                    {EMERGENCY_CATEGORY_LABELS[em.category]} · {em.provinces.join(', ')}
                    {em.cantons ? ` (${em.cantons})` : ''} · Emisor: {em.issuing_org}
                  </p>
                  <p className="text-xs text-slate-600 leading-relaxed">{em.summary}</p>

                  <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
                    {em.sources.map((src, idx) => (
                      <a
                        key={`${em.id}-src-${idx}`}
                        href={src.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-emerald-700 hover:text-emerald-900 underline underline-offset-2 inline-flex items-center gap-1"
                      >
                        {src.label}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ))}
                  </div>

                  {isEditor && (
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      {em.status !== 'activa_verificada' && (
                        <button
                          type="button"
                          disabled={emActionBusy === em.id}
                          onClick={() => handleChangeEmergencyStatus(em.id, 'activa_verificada')}
                          className="nb-btn nb-btn-primary px-2.5 py-1 text-xs cursor-pointer"
                        >
                          Validar activa
                        </button>
                      )}
                      {em.status !== 'en_monitoreo' && em.status !== 'cerrada' && (
                        <button
                          type="button"
                          disabled={emActionBusy === em.id}
                          onClick={() => handleChangeEmergencyStatus(em.id, 'en_monitoreo')}
                          className="nb-btn px-2.5 py-1 text-xs cursor-pointer"
                        >
                          Pasar a monitoreo
                        </button>
                      )}
                      {em.status !== 'cerrada' && (
                        <button
                          type="button"
                          disabled={emActionBusy === em.id}
                          onClick={() => handleChangeEmergencyStatus(em.id, 'cerrada')}
                          className="nb-btn px-2.5 py-1 text-xs cursor-pointer"
                        >
                          Cerrar
                        </button>
                      )}
                      {em.status === 'pendiente_validacion' && (
                        <button
                          type="button"
                          disabled={emActionBusy === em.id}
                          onClick={() => handleChangeEmergencyStatus(em.id, 'rechazada')}
                          className="text-xs text-red-700 hover:text-red-900 px-2 py-1 cursor-pointer"
                        >
                          Rechazar
                        </button>
                      )}
                    </div>
                  )}
                </article>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
