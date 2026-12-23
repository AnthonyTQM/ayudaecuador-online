import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Plus,
  QrCode,
  ShieldCheck,
  X,
} from 'lucide-react';
import ListSkeleton from './shell/ListSkeleton';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { ECUADOR_PROVINCES } from '../types/sitedeck';
import { curatorAuthHeaders } from '../lib/curatorSession';

interface SourceAuditEntry {
  timestamp: string;
  actor_role: string;
  prev_status: string;
  next_status: string;
  reason: string;
}

export interface SourceRecordClient {
  id: string;
  code: string;
  title: string;
  issuer_name: string;
  trust_tier: 1 | 2 | 3 | 4;
  trust_weight: number;
  tier_label: string;
  origin_kind: string;
  verification_status: 'verificada' | 'cuarentena_no_verificada' | 'duplicado_posible' | 'revocada';
  province: string;
  canton: string;
  address_summary: string;
  items_summary: string;
  source_url: string | null;
  media_ref: string | null;
  evidence_sha256: string;
  redacted_flags: string[];
  duplicate_of_code: string | null;
  priority_flag: 'normal' | 'alta' | 'critica_salud_vial';
  submitted_by_role: string;
  verified_by_role: string | null;
  short_code: string;
  verify_url: string;
  canonical_url: string;
  created_at: string;
  updated_at: string;
  audit_history: SourceAuditEntry[];
}

interface SourceQrPayload {
  code: string;
  title: string;
  trust_tier: number;
  trust_weight: number;
  verification_status: string;
  internal_url: string;
  canonical_url: string;
  evidence_sha256: string;
  qr_svg: string;
  barcode_svg: string;
}

interface AiBudgetData {
  policy: string;
  limits: { max_per_min: number; max_per_hour: number; reserved_critical_pct: number };
  current: { used_last_min: number; used_last_hour: number; remaining_hour: number };
  counters: {
    rules_handled: number;
    lnd_cache_hits: number;
    ai_calls_used: number;
    ai_calls_blocked: number;
    total_handled: number;
    estimated_savings_pct: number;
  };
}

interface ShortLinkItem {
  code: string;
  kind: string;
  label: string;
  status: string;
  scan_count: number;
  internal_url: string;
  external_redir_url: string | null;
}

const FLAG_LABELS: Record<string, string> = {
  telefono_oculto: 'Teléfono redactado',
  cuenta_bancaria_redactada: 'Cuenta bancaria redactada',
  cedula_redactada: 'Cédula redactada',
  titular_personal_riesgo_fraude: 'Titular personal (revisar)',
  requiere_respaldo_ruc: 'Requiere respaldo RUC',
  verificar_ruc_sri: 'Cruzar RUC con SRI',
  sin_firma_oficial: 'Sin firma oficial',
  urgencia_medica_sin_verificar: 'Urgencia médica reportada',
  via_cerrada_sin_verificar: 'Vía cerrada reportada',
  sin_direccion_exacta: 'Sin dirección exacta',
  candidato_nivel_3_verificar_canal_oficial: 'Candidato Nivel 3',
  candidato_nivel_2_verificar_gob_ec: 'Candidato Nivel 2 (.gob.ec)',
  posible_duplicado: 'Posible duplicado',
  medicinas_requieren_control_sanitario: 'Control sanitario requerido',
};

const STATUS_LABELS: Record<SourceRecordClient['verification_status'], string> = {
  verificada: 'Verificada',
  cuarentena_no_verificada: 'En cuarentena (no verificada)',
  duplicado_posible: 'Posible duplicado',
  revocada: 'Revocada',
};

function sanitizeSvg(svg: string): string {
  return svg.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+="[^"]*"/gi, '');
}

export default function SourceRepositoryHub({
  activeRole,
  highlightedCode,
  onClearHighlight,
}: {
  activeRole: TacticalRoleId;
  highlightedCode?: string | null;
  onClearHighlight?: () => void;
}) {
  const [tab, setTab] = useState<'verified' | 'quarantine' | 'submit' | 'ops'>('verified');
  const [sources, setSources] = useState<SourceRecordClient[]>([]);
  const [counts, setCounts] = useState({ total: 0, verified: 0, quarantined: 0, duplicates: 0, revoked: 0 });
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Verifier QR modal
  const [qrSource, setQrSource] = useState<SourceQrPayload | null>(null);
  const [qrLoading, setQrLoading] = useState(false);

  // Review state
  const [reviewTarget, setReviewTarget] = useState<SourceRecordClient | null>(null);
  const [reviewAction, setReviewAction] = useState<'approve' | 'revoke' | 'mark_duplicate'>('approve');
  const [reviewTier, setReviewTier] = useState<1 | 2 | 3>(3);
  const [reviewReason, setReviewReason] = useState('');

  // Submit new source state
  const [newTitle, setNewTitle] = useState('');
  const [newIssuer, setNewIssuer] = useState('');
  const [newKind, setNewKind] = useState('post_x');
  const [newProvince, setNewProvince] = useState('Manabí');
  const [newCanton, setNewCanton] = useState('');
  const [newAddr, setNewAddr] = useState('');
  const [newItems, setNewItems] = useState('');
  const [newUrl, setNewUrl] = useState('');

  // Ops tab state (AI budget + short links)
  const [budget, setBudget] = useState<AiBudgetData | null>(null);
  const [links, setLinks] = useState<ShortLinkItem[]>([]);

  const canReview = ['super_admin', 'coordinator', 'official_media'].includes(activeRole);

  const loadSources = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/v1/sources');
      if (!res.ok) return;
      const d = (await res.json()) as {
        counts: typeof counts;
        sources: SourceRecordClient[];
      };
      setCounts(d.counts);
      setSources(d.sources || []);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadOps = useCallback(async () => {
    const [bRes, lRes] = await Promise.all([
      fetch('/api/v1/ai/budget').then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/v1/short-links').then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (bRes) setBudget(bRes as AiBudgetData);
    if (lRes?.links) setLinks(lRes.links as ShortLinkItem[]);
  }, []);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  useEffect(() => {
    if (tab === 'ops') void loadOps();
  }, [tab, loadOps]);

  useEffect(() => {
    if (!highlightedCode || !sources.length) return;
    const match = sources.find((s) => s.code.toLowerCase() === highlightedCode.toLowerCase());
    if (match) {
      setTab(match.verification_status === 'verificada' ? 'verified' : 'quarantine');
      setReviewTarget(match);
    }
  }, [highlightedCode, sources]);

  const openQrVerifier = async (code: string) => {
    setQrLoading(true);
    try {
      const res = await fetch(`/api/v1/sources/${encodeURIComponent(code)}/qr`);
      if (!res.ok) return;
      setQrSource((await res.json()) as SourceQrPayload);
    } finally {
      setQrLoading(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleSubmitSource = async (e: FormEvent) => {
    e.preventDefault();
    setNotice('');
    const res = await fetch('/api/v1/sources', {
      method: 'POST',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        title: newTitle,
        issuer_name: newIssuer,
        origin_kind: newKind,
        province: newProvince,
        canton: newCanton,
        address_summary: newAddr,
        items_summary: newItems,
        source_url: newUrl || null,
      }),
    });
    const d = (await res.json()) as { source?: SourceRecordClient; duplicate_detected?: boolean; error?: string };
    if (!res.ok) {
      setNotice(d.error || 'No se pudo registrar la fuente.');
      return;
    }
    setNewTitle('');
    setNewIssuer('');
    setNewCanton('');
    setNewAddr('');
    setNewItems('');
    setNewUrl('');
    setNotice(
      d.duplicate_detected
        ? `Registrada como posible duplicado (${d.source?.code}). Teléfonos y cuentas fueron redactados automáticamente.`
        : `Fuente ${d.source?.code} registrada en ${d.source?.verification_status}. Teléfonos y cuentas fueron protegidos.`
    );
    await loadSources();
    setTab(d.source?.verification_status === 'verificada' ? 'verified' : 'quarantine');
  };

  const handleConfirmReview = async (e: FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setNotice('');
    const res = await fetch(`/api/v1/sources/${encodeURIComponent(reviewTarget.code)}/review`, {
      method: 'PATCH',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        action: reviewAction,
        reason: reviewReason,
        new_tier: reviewAction === 'approve' ? reviewTier : undefined,
      }),
    });
    const d = (await res.json()) as { error?: string };
    if (!res.ok) {
      setNotice(d.error || 'No se pudo actualizar el estado.');
      return;
    }
    setReviewReason('');
    setReviewTarget(null);
    onClearHighlight?.();
    setNotice('Estado actualizado y auditado. El QR verificador refleja el cambio de inmediato.');
    await loadSources();
  };

  const verifiedList = sources.filter((s) => s.verification_status === 'verificada');
  const quarantineList = sources.filter((s) => s.verification_status !== 'verificada');

  const downloadSvg = (filename: string, svg: string) => {
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
        <div className="space-y-1.5 max-w-2xl">
          <p className="text-xs font-medium text-[var(--accent-ink)]">
            Cada fuente con su nivel de confianza y su evidencia
          </p>
          <h2 className="text-2xl font-bold tracking-tight text-[var(--ink-primary)]">
            Repositorio de fuentes oficiales y cuarentena antifraude
          </h2>
          <p className="text-sm text-[var(--ink-muted)] leading-relaxed">
            Priorizamos Estado Nacional y Asamblea Nacional (Nivel 1, peso 100). Los afiches sin respaldo entran en cuarentena sin teléfonos ni cuentas bancarias públicas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
          <a
            href="/api/v1/sources/export.lnd"
            target="_blank"
            rel="noreferrer"
            className="nb-btn px-3 py-2 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Exportar .lnd
          </a>
          <a
            href="/api/v1/portable/schema.sql"
            target="_blank"
            rel="noreferrer"
            className="nb-btn px-3 py-2 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            SQL portable
          </a>
        </div>
      </div>

      {notice && (
        <div role="status" className="surface-tinted px-4 py-3 rounded-xl text-xs">
          {notice}
        </div>
      )}

      <div role="tablist" aria-label="Bandejas de fuentes" className="seg-bar flex flex-wrap gap-1 w-fit">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'verified'}
          onClick={() => setTab('verified')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
            tab === 'verified' ? 'seg-btn-active' : 'seg-btn-idle'
          }`}
        >
          Verificadas ({counts.verified})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'quarantine'}
          onClick={() => setTab('quarantine')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
            tab === 'quarantine' ? 'seg-btn-active' : 'seg-btn-idle'
          }`}
        >
          Cuarentena Manabí / redes ({counts.quarantined + counts.duplicates + counts.revoked})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'submit'}
          onClick={() => setTab('submit')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap inline-flex items-center gap-1 ${
            tab === 'submit' ? 'seg-btn-active' : 'seg-btn-idle'
          }`}
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          Registrar fuente
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ops'}
          onClick={() => setTab('ops')}
          className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
            tab === 'ops' ? 'seg-btn-active' : 'seg-btn-idle'
          }`}
        >
          Motor QR y cuota IA
        </button>
      </div>

      {loading && !sources.length && (
        <ListSkeleton label="Cargando repositorio de fuentes" className="space-y-3" rowClassName="surface-panel space-y-2 p-5" />
      )}

      {(tab === 'verified' || tab === 'quarantine') && (
        <div className="space-y-4">
          {tab === 'quarantine' && (
            <div className="surface-panel p-4 flex items-start gap-3 text-xs text-[var(--ink-secondary)]">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold text-[var(--ink-primary)]">
                  Afiches del collage de Manabí marcados como «DATOS NO VERIFICADOS»
                </p>
                <p className="leading-relaxed">
                  Todos los teléfonos personales, cédulas y cuentas bancarias fueron redactados. La alerta de <strong>San Agustín</strong> (niños con fiebre y vía cerrada) se priorizó arriba para verificación urgente con ECU 911 / MSP.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {(tab === 'verified' ? verifiedList : quarantineList).map((s) => (
              <article
                key={s.code}
                className="surface-panel p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
                    <span className="font-mono">
                      {s.code} · Nivel {s.trust_tier} (peso {s.trust_weight})
                    </span>
                    <span
                      className={
                        s.verification_status === 'verificada'
                          ? 'font-semibold text-[var(--accent-ink)]'
                          : s.verification_status === 'revocada'
                            ? 'font-semibold text-red-700'
                            : 'font-semibold text-amber-700'
                      }
                    >
                      {STATUS_LABELS[s.verification_status]}
                    </span>
                  </div>

                  <h3 className="text-base font-semibold text-[var(--ink-primary)] leading-snug">
                    {s.title}
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {s.issuer_name} · {s.province} ({s.canton})
                  </p>
                  <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                    {s.address_summary}
                  </p>
                  <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                    {s.items_summary}
                  </p>

                  {s.redacted_flags.length > 0 && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                      Alertas: {s.redacted_flags.map((f) => FLAG_LABELS[f] || f).join(' · ')}
                      {s.duplicate_of_code ? ` (ref. ${s.duplicate_of_code})` : ''}
                    </p>
                  )}

                  <p className="font-mono text-[10px] text-[var(--ink-muted)] truncate">
                    SHA-256: {s.evidence_sha256}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--border-hairline)] text-xs">
                  <button
                    type="button"
                    onClick={() => void openQrVerifier(s.code)}
                    className="nb-btn nb-btn-primary px-3 py-1.5 text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                    QR verificador
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReviewTarget(s);
                      setReviewAction(s.verification_status === 'verificada' ? 'revoke' : 'approve');
                      setReviewTier(s.title.includes('Prefectura') ? 2 : 3);
                    }}
                    className="nb-btn px-3 py-1.5 text-[11px] cursor-pointer"
                  >
                    {canReview ? 'Revisar / dictaminar' : 'Ver auditoría'}
                  </button>
                  {s.media_ref && (
                    <a
                      href={s.media_ref}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-[var(--accent-ink)] underline underline-offset-2 inline-flex items-center gap-1 ml-auto"
                    >
                      Ver evidencia
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                  {!s.media_ref && s.source_url && (
                    <a
                      href={s.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] text-[var(--accent-ink)] underline underline-offset-2 inline-flex items-center gap-1 ml-auto"
                    >
                      Abrir fuente
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {tab === 'submit' && (
        <form onSubmit={handleSubmitSource} className="surface-panel p-5 sm:p-6 space-y-4">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Ingestar nueva fuente (post de X, imagen oficial, PDF o reporte)
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Los teléfonos, cédulas y cuentas bancarias se redactan automáticamente antes de guardar. Todo ingreso ciudadano entra en Nivel 4 (cuarentena) hasta validación humana.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="space-y-1">
              <span>Título descriptivo *</span>
              <input required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Ej. Punto oficial GAD cantonal..." className="nb-input w-full px-3 py-2" />
            </label>
            <label className="space-y-1">
              <span>Institución / emisor *</span>
              <input required value={newIssuer} onChange={(e) => setNewIssuer(e.target.value)} placeholder="Ej. Asamblea Nacional / Municipio / Cuenta X" className="nb-input w-full px-3 py-2" />
            </label>
            <label className="space-y-1">
              <span>Tipo de origen</span>
              <select value={newKind} onChange={(e) => setNewKind(e.target.value)} className="nb-input w-full px-3 py-2">
                <option value="post_x">Post oficial en X / Twitter</option>
                <option value="imagen_oficial">Imagen / afiche oficial</option>
                <option value="pdf_oficial">PDF oficial (.gob.ec)</option>
                <option value="collage_no_verificado">Collage / captura ciudadana</option>
                <option value="medio_privado">Medio de comunicación</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>Provincia</span>
              <select value={newProvince} onChange={(e) => setNewProvince(e.target.value)} className="nb-input w-full px-3 py-2">
                <option value="Nacional">Nacional</option>
                {ECUADOR_PROVINCES.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span>Cantón / sector</span>
              <input value={newCanton} onChange={(e) => setNewCanton(e.target.value)} placeholder="Ej. San Vicente / Portoviejo" className="nb-input w-full px-3 py-2" />
            </label>
            <label className="space-y-1">
              <span>Enlace HTTPS de respaldo (opcional)</span>
              <input type="url" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} placeholder="https://..." className="nb-input w-full px-3 py-2" />
            </label>
          </div>
          <label className="block space-y-1 text-xs">
            <span>Dirección o resumen del reporte *</span>
            <textarea required rows={2} value={newAddr} onChange={(e) => setNewAddr(e.target.value)} placeholder="Ubicación y horario; evita incluir teléfonos personales..." className="nb-input w-full px-3 py-2" />
          </label>
          <label className="block space-y-1 text-xs">
            <span>Insumos aceptados o urgencia (opcional)</span>
            <input value={newItems} onChange={(e) => setNewItems(e.target.value)} placeholder="Agua, alimentos, rescate..." className="nb-input w-full px-3 py-2" />
          </label>
          <div className="flex justify-end">
            <button type="submit" className="nb-btn nb-btn-primary px-4 py-2 text-xs cursor-pointer">
              Registrar y proteger evidencia
            </button>
          </div>
        </form>
      )}

      {tab === 'ops' && (
        <div className="space-y-5">
          {budget && (
            <div className="surface-panel p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                  Presupuesto y ahorro de IA (reglas + .lnd primero)
                </h3>
                <span className="font-mono text-xs text-[var(--accent-ink)] font-semibold tabular-nums">
                  {budget.counters.estimated_savings_pct}% llamadas ahorradas
                </span>
              </div>
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <dt className="text-[var(--ink-muted)]">Resueltas por reglas</dt>
                  <dd className="text-lg font-bold tabular-nums">{budget.counters.rules_handled}</dd>
                </div>
                <div>
                  <dt className="text-[var(--ink-muted)]">Aciertos de caché .lnd</dt>
                  <dd className="text-lg font-bold tabular-nums">{budget.counters.lnd_cache_hits}</dd>
                </div>
                <div>
                  <dt className="text-[var(--ink-muted)]">Llamadas IA usadas (1h)</dt>
                  <dd className="text-lg font-bold tabular-nums">
                    {budget.current.used_last_hour} / {budget.limits.max_per_hour}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--ink-muted)]">Reserva para críticos</dt>
                  <dd className="text-lg font-bold tabular-nums">{budget.limits.reserved_critical_pct}%</dd>
                </div>
              </dl>
            </div>
          )}

          <div className="surface-panel overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--ink-primary)]">
                Motor interno de redirecciones QR (/r/:code) — sin depender de terceros
              </span>
              <span className="font-mono text-[var(--ink-muted)] tabular-nums">{links.length} códigos</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs min-w-[680px]">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[var(--ink-muted)] font-semibold">
                    <th className="py-2.5 px-4">Código</th>
                    <th className="py-2.5 px-4">Destino</th>
                    <th className="py-2.5 px-4">Estado</th>
                    <th className="py-2.5 px-4 text-right">Escaneos</th>
                    <th className="py-2.5 px-4 text-right">Alias redir.page</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {links.slice(0, 25).map((l) => (
                    <tr key={l.code}>
                      <td className="py-2.5 px-4 font-mono">{l.code}</td>
                      <td className="py-2.5 px-4 truncate max-w-[260px]">{l.label}</td>
                      <td className="py-2.5 px-4">
                        <span className={l.status === 'activo' ? 'text-[var(--accent-ink)] font-medium' : 'text-red-700 font-semibold'}>
                          {l.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums">{l.scan_count}</td>
                      <td className="py-2.5 px-4 text-right text-[var(--ink-muted)]">
                        {l.external_redir_url ? 'Activo' : 'Solo interno'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Review / Audit Modal */}
      {reviewTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            setReviewTarget(null);
            onClearHighlight?.();
          }}
        >
          <div
            className="w-full max-w-xl rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-panel)] shadow-2xl p-5 sm:p-6 space-y-4 max-h-[90dvh] overflow-y-auto text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-[11px] text-[var(--accent-ink)]">
                  {reviewTarget.code} · Nivel {reviewTarget.trust_tier} (peso {reviewTarget.trust_weight})
                </p>
                <h3 className="text-lg font-bold text-[var(--ink-primary)] mt-0.5">
                  {reviewTarget.title}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Cerrar revisión"
                onClick={() => {
                  setReviewTarget(null);
                  onClearHighlight?.();
                }}
                className="nb-btn p-1.5 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-[var(--ink-secondary)] leading-relaxed">{reviewTarget.address_summary}</p>
            <p className="font-mono text-[11px] text-[var(--ink-muted)] break-all">
              SHA-256: {reviewTarget.evidence_sha256}
            </p>

            {canReview ? (
              <form onSubmit={handleConfirmReview} className="space-y-3 border-t border-[var(--border-hairline)] pt-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span>Acción</span>
                    <select value={reviewAction} onChange={(e) => setReviewAction(e.target.value as typeof reviewAction)} className="nb-input w-full px-3 py-2">
                      <option value="approve">Aprobar / publicar fuente</option>
                      <option value="mark_duplicate">Marcar como duplicado</option>
                      <option value="revoke">Revocar (alerta en QR)</option>
                    </select>
                  </label>
                  {reviewAction === 'approve' && (
                    <label className="space-y-1">
                      <span>Nivel de confianza</span>
                      <select value={reviewTier} onChange={(e) => setReviewTier(Number(e.target.value) as 1 | 2 | 3)} className="nb-input w-full px-3 py-2">
                        <option value={1}>Nivel 1 · Estado (peso 100)</option>
                        <option value={2}>Nivel 2 · GAD (peso 80)</option>
                        <option value={3}>Nivel 3 · Cámara / ONG (peso 60)</option>
                      </select>
                    </label>
                  )}
                </div>
                <label className="block space-y-1">
                  <span>Motivo auditable (obligatorio)</span>
                  <input required minLength={6} value={reviewReason} onChange={(e) => setReviewReason(e.target.value)} placeholder="Ej. Verificado en portal .gob.ec o duplicado confirmado..." className="nb-input w-full px-3 py-2" />
                </label>
                <div className="flex justify-end gap-2">
                  <button type="submit" className="nb-btn nb-btn-primary px-4 py-2 cursor-pointer">
                    Guardar dictamen
                  </button>
                </div>
              </form>
            ) : (
              <p className="surface-tinted px-3.5 py-2 rounded-lg">
                Para aprobar, fusionar duplicados o revocar fuentes, cambia la vista superior a <strong>Coordinador</strong>, <strong>Periodista verificado</strong> o <strong>Super admin</strong>.
              </p>
            )}

            <div className="border-t border-[var(--border-hairline)] pt-3 space-y-1.5">
              <h4 className="font-semibold text-[var(--ink-primary)]">Historial auditable</h4>
              {reviewTarget.audit_history.map((h, i) => (
                <p key={i} className="text-[11px] text-[var(--ink-muted)] leading-relaxed">
                  <span className="font-mono">{h.prev_status} → {h.next_status}</span> · {h.actor_role} · {h.reason}
                </p>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* QR Verifier Modal */}
      {(qrLoading || qrSource) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45"
          role="dialog"
          aria-modal="true"
          onClick={() => setQrSource(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-panel)] shadow-2xl p-5 sm:p-6 space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--accent-ink)] shrink-0" aria-hidden="true" />
                <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                  QR verificador para noticias y PDFs
                </h3>
              </div>
              <button type="button" aria-label="Cerrar QR" onClick={() => setQrSource(null)} className="nb-btn p-1.5 cursor-pointer">
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {qrLoading || !qrSource ? (
              <p className="py-8 text-center text-[var(--ink-muted)]">Generando QR verificador y código de barras...</p>
            ) : (
              <>
                <div className="border border-[var(--border-hairline)] rounded-xl p-4 bg-white text-stone-900 flex flex-col items-center text-center space-y-2.5">
                  <div className="w-44 h-44 [&>svg]:w-full [&>svg]:h-full" dangerouslySetInnerHTML={{ __html: sanitizeSvg(qrSource.qr_svg) }} />
                  <p className="font-mono text-xs font-bold">{qrSource.code} · Nivel {qrSource.trust_tier} (peso {qrSource.trust_weight})</p>
                  <p className="text-xs font-semibold leading-snug">{qrSource.title}</p>
                  <div className="max-w-full overflow-hidden [&>svg]:h-12 [&>svg]:w-auto" dangerouslySetInnerHTML={{ __html: sanitizeSvg(qrSource.barcode_svg) }} />
                  <p className="font-mono text-[10px] text-stone-500 break-all">{qrSource.internal_url}</p>
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy('url', qrSource.internal_url)}
                    className="nb-btn px-3 py-1.5 inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedKey === 'url' ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
                    {copiedKey === 'url' ? 'Copiado' : 'Copiar enlace'}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadSvg(`qr-fuente-${qrSource.code}.svg`, qrSource.qr_svg)}
                    className="nb-btn px-3 py-1.5 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    QR SVG
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadSvg(`barcode-${qrSource.code}.svg`, qrSource.barcode_svg)}
                    className="nb-btn nb-btn-primary px-3 py-1.5 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Code128 SVG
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
