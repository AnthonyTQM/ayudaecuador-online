import { useCallback, useEffect, useMemo, useState } from 'react';
import ListSkeleton from './shell/ListSkeleton';
import { ArrowRight, Check, Copy, ExternalLink, Plus, RefreshCw, Rss, Trash2 } from 'lucide-react';
import {
  ECUADOR_PROVINCES,
  EMERGENCY_CATEGORIES,
  EMERGENCY_CATEGORY_LABELS,
  FACT_CHECK_VERDICT_LABELS,
  type EmergencyTypeId,
  type IntelligenceFeedEntry,
} from '../types/sitedeck';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import RichDetailPopover from './RichDetailPopover';
import { curatorAuthHeaders } from '../lib/curatorSession';

interface TacticalNewsPanelProps {
  activeRole?: TacticalRoleId;
  onDonateForEmergency: (province: string, emergencyType: EmergencyTypeId) => void;
  onOpenReports: () => void;
  onOpenVerification?: () => void;
}

interface SourceCheck {
  id: string;
  name: string;
  url: string;
  source_group?: 'publico' | 'privado' | 'verificacion';
  status: 'live_rss' | 'unavailable';
  items_count: number;
  builtin: boolean;
}

interface FeedResponse {
  updated_at: string;
  live_rss_count: number;
  validated_emergencies_count: number;
  fact_checks_count: number;
  source_checks: SourceCheck[];
  outbound_rss?: Array<{ id: string; label: string; url: string }>;
  lnd_summary: {
    feed_url: string;
    verified_centers: number;
    critical_needs: number;
    emergency_types_tracked: number;
  };
  entries: IntelligenceFeedEntry[];
}

const DEFAULT_OUTBOUND_RSS = [
  { id: 'all', label: 'Todo el flujo', url: '/api/v1/feeds/all.rss' },
  { id: 'emergencies', label: 'Emergencias validadas', url: '/api/v1/feeds/emergencies.rss' },
  { id: 'factcheck', label: 'Verificaciones', url: '/api/v1/feeds/factcheck.rss' },
  { id: 'needs', label: 'Necesidades críticas', url: '/api/v1/feeds/needs.rss' },
];

const SOURCE_GROUP_LABELS: Record<'publico' | 'privado' | 'verificacion', string> = {
  publico: 'Oficial pública',
  privado: 'Medio privado',
  verificacion: 'Verificación',
};

function sourceBadge(entry: IntelligenceFeedEntry): { label: string; className: string } {
  if (entry.source_kind === 'verificacion_periodistica' && entry.verdict) {
    const tone =
      entry.verdict === 'verificado_real'
        ? 'text-emerald-700'
        : entry.verdict === 'falso_manipulado'
          ? 'text-red-700'
          : 'text-amber-700';
    return { label: FACT_CHECK_VERDICT_LABELS[entry.verdict], className: tone };
  }
  if (entry.source_kind === 'emergencia_validada') {
    const tone =
      entry.alert_level === 'roja'
        ? 'text-red-700'
        : entry.alert_level === 'naranja'
          ? 'text-amber-700'
          : 'text-emerald-700';
    return { label: `Emergencia validada (${entry.alert_level})`, className: tone };
  }
  if (entry.source_status === 'live_rss') {
    if (entry.source_group === 'verificacion') {
      return { label: 'RSS verificación en vivo', className: 'text-amber-700' };
    }
    if (entry.source_group === 'privado') {
      return { label: 'RSS medio privado en vivo', className: 'text-slate-700' };
    }
    return { label: 'RSS oficial pública en vivo', className: 'text-emerald-700' };
  }
  return { label: 'Fuente registrada', className: 'text-slate-600' };
}

export default function TacticalNewsPanel({
  activeRole = 'public',
  onDonateForEmergency,
  onOpenReports,
  onOpenVerification,
}: TacticalNewsPanelProps) {
  const [data, setData] = useState<FeedResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<string>('');
  const [sourceGroupFilter, setSourceGroupFilter] = useState<string>('');
  const [provinceFilter, setProvinceFilter] = useState('');
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [showSources, setShowSources] = useState(false);

  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newProvince, setNewProvince] = useState('Ecuador');
  const [newType, setNewType] = useState<EmergencyTypeId>('otra');
  const [sourceMsg, setSourceMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [savingSource, setSavingSource] = useState(false);

  const canManageSources = activeRole === 'official_media' || activeRole === 'super_admin';

  const loadFeeds = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/intelligence/feeds');
      const json = await res.json();
      if (!res.ok) throw new Error('No se pudo consultar el panel de feeds.');
      setData(json as FeedResponse);
    } catch {
      setError('No se pudo actualizar el monitoreo de fuentes RSS en este momento.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFeeds();
  }, [loadFeeds]);

  const provinces = useMemo(() => {
    if (!data) return [];
    return Array.from(new Set(data.entries.map((e) => e.province))).sort();
  }, [data]);

  const filteredEntries = useMemo(() => {
    if (!data) return [];
    return data.entries.filter((entry) => {
      if (kindFilter && entry.source_kind !== kindFilter) return false;
      if (sourceGroupFilter) {
        const effectiveGroup =
          entry.source_group ||
          (entry.source_kind === 'verificacion_periodistica' ? 'verificacion' : 'publico');
        if (effectiveGroup !== sourceGroupFilter) return false;
      }
      if (provinceFilter && entry.province !== provinceFilter) return false;
      return true;
    });
  }, [data, kindFilter, sourceGroupFilter, provinceFilter]);

  const outboundRss = data?.outbound_rss?.length ? data.outbound_rss : DEFAULT_OUTBOUND_RSS;

  const handleCopyRss = async (relativeUrl: string) => {
    const fullUrl = `${window.location.origin}${relativeUrl}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopiedUrl(relativeUrl);
      window.setTimeout(() => setCopiedUrl((prev) => (prev === relativeUrl ? null : prev)), 2000);
    } catch {
      setCopiedUrl(null);
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    setSourceMsg(null);
    setSavingSource(true);
    try {
      const res = await fetch('/api/v1/intelligence/rss-sources', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name: newName,
          url: newUrl,
          province: newProvince,
          emergency_type: newType,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo agregar la fuente RSS.');
      setNewName('');
      setNewUrl('');
      setSourceMsg({ kind: 'ok', text: `Fuente "${json.source.name}" agregada. Actualizando feeds...` });
      await loadFeeds();
    } catch (err) {
      setSourceMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Error agregando RSS.' });
    } finally {
      setSavingSource(false);
    }
  };

  const handleRemoveSource = async (id: string) => {
    setSourceMsg(null);
    try {
      const res = await fetch(`/api/v1/intelligence/rss-sources/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo eliminar la fuente.');
      setSourceMsg({ kind: 'ok', text: 'Fuente RSS eliminada.' });
      await loadFeeds();
    } catch (err) {
      setSourceMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Error eliminando RSS.' });
    }
  };

  return (
    <div className="space-y-6 cq-shell">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="max-w-2xl">
          <p className="text-xs font-medium text-emerald-700 mb-1.5">
            Emergencias validadas y verificaciones con su fuente
          </p>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">
            Noticias, alertas y canales RSS
          </h2>
          <p className="text-sm text-slate-600 mt-1 leading-relaxed">
            Suscríbete a los feeds RSS 2.0 abiertos desde tu lector favorito, n8n, Slack, Telegram o Apprise, y consulta únicamente boletines oficiales en vivo y registros verificados.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {onOpenVerification && (
            <button
              type="button"
              onClick={onOpenVerification}
              className="nb-btn px-3.5 py-2 text-xs cursor-pointer whitespace-nowrap"
            >
              Verificar link o emergencia
            </button>
          )}
          <button
            type="button"
            onClick={loadFeeds}
            disabled={loading}
            className="nb-btn px-3.5 py-2 text-xs inline-flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Actualizando...' : 'Actualizar RSS'}
          </button>
          <button
            type="button"
            onClick={onOpenReports}
            className="nb-btn nb-btn-primary px-3.5 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            Informes .lnd
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Prominent Outbound RSS 2.0 Subscription Bar */}
      <section className="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rss className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900">
              Suscríbete por RSS 2.0 (sin cuenta ni datos personales)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setShowSources((prev) => !prev)}
            className="text-xs font-medium text-emerald-800 hover:text-emerald-950 underline underline-offset-4 cursor-pointer self-start sm:self-auto"
          >
            {showSources ? 'Ocultar fuentes monitoreadas' : `Gestionar fuentes RSS (${data?.source_checks.length ?? 1})`}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {outboundRss.map((feed) => (
            <div
              key={feed.id}
              className="border border-slate-200 rounded-lg p-3 flex flex-col justify-between gap-2 bg-slate-50/50"
            >
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-slate-900">{feed.label}</p>
                <p className="text-[11px] font-mono text-slate-500 truncate">{feed.url}</p>
              </div>
              <div className="flex items-center gap-3 pt-1 text-xs">
                <button
                  type="button"
                  onClick={() => handleCopyRss(feed.url)}
                  className="font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  {copiedUrl === feed.url ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-700" aria-hidden="true" />
                      Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" aria-hidden="true" />
                      Copiar URL
                    </>
                  )}
                </button>
                <a
                  href={feed.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-800 hover:text-emerald-950 underline underline-offset-2 whitespace-nowrap"
                >
                  Abrir XML
                </a>
              </div>
            </div>
          ))}
        </div>

        {showSources && (
          <div className="pt-3 border-t border-slate-200 space-y-4">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-900">Fuentes RSS externas monitoreadas</p>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
                {(data?.source_checks || []).map((src) => (
                  <div
                    key={src.id}
                    className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium text-slate-900 truncate">{src.name}</p>
                        {src.source_group && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                            {SOURCE_GROUP_LABELS[src.source_group]}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] font-mono text-slate-500 truncate">{src.url}</p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className={src.status === 'live_rss' ? 'text-emerald-700 font-medium' : 'text-slate-500'}>
                        {src.status === 'live_rss' ? `${src.items_count} boletines en vivo` : 'Sin respuesta'}
                      </span>
                      {!src.builtin && canManageSources && (
                        <button
                          type="button"
                          onClick={() => handleRemoveSource(src.id)}
                          aria-label={`Eliminar fuente ${src.name}`}
                          className="text-slate-500 hover:text-red-700 cursor-pointer p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {canManageSources ? (
              <form onSubmit={handleAddSource} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end">
                <label className="space-y-1 text-xs text-slate-700">
                  <span>Nombre oficial</span>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Ej. IG-EPN o GAD Cantonal"
                    className="nb-input w-full px-3 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-1 text-xs text-slate-700 lg:col-span-2">
                  <span>URL HTTPS del feed RSS</span>
                  <input
                    type="url"
                    required
                    value={newUrl}
                    onChange={(e) => setNewUrl(e.target.value)}
                    placeholder="https://institucion.gob.ec/feed/"
                    className="nb-input w-full px-3 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-1 text-xs text-slate-700">
                  <span>Provincia / ámbito</span>
                  <select
                    value={newProvince}
                    onChange={(e) => setNewProvince(e.target.value)}
                    className="nb-input w-full px-2.5 py-1.5 text-xs"
                  >
                    <option value="Ecuador">Ecuador (nacional)</option>
                    {ECUADOR_PROVINCES.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </label>
                <button
                  type="submit"
                  disabled={savingSource}
                  className="nb-btn nb-btn-primary px-3 py-1.5 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  {savingSource ? 'Guardando...' : 'Agregar RSS'}
                </button>
                <label className="space-y-1 text-xs text-slate-700 sm:col-span-2 lg:col-span-2">
                  <span>Tipo de evento predominante</span>
                  <select
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as EmergencyTypeId)}
                    className="nb-input w-full px-2.5 py-1.5 text-xs"
                  >
                    {EMERGENCY_CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>{c.label}</option>
                    ))}
                  </select>
                </label>
              </form>
            ) : (
              <p className="text-xs text-slate-500">
                Para agregar o quitar fuentes RSS externas, cambia la vista superior a <strong>Periodista / Medio verificado</strong> o <strong>Super admin</strong>.
              </p>
            )}

            <p className="text-[11px] text-slate-500 leading-relaxed">
              ¿Necesitas seguir redes sociales o páginas públicas sin RSS nativo? Si despliegas un puente opcional como <strong>FreshRSS</strong> o <strong>RSSHub</strong> en tu instancia de Easypanel, puedes agregar su URL HTTPS directamente con el formulario superior.
            </p>

            {sourceMsg && (
              <p className={`text-xs ${sourceMsg.kind === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                {sourceMsg.text}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Filter & quiet summary strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: '', label: 'Todas' },
              { id: 'publico', label: 'Públicas / Oficiales' },
              { id: 'privado', label: 'Medios privados' },
              { id: 'verificacion', label: 'Verificación / Fact-check' },
            ] as const
          ).map((grp) => (
            <button
              key={grp.id || 'all-grp'}
              type="button"
              onClick={() => setSourceGroupFilter(grp.id)}
              className={`px-2.5 py-1 rounded-md text-xs cursor-pointer transition-colors ${
                sourceGroupFilter === grp.id ? 'chip-soft-active' : 'chip-soft'
              }`}
            >
              {grp.label}
            </button>
          ))}
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            aria-label="Filtrar por tipo de entrada"
            className="nb-input px-3 py-1.5 text-xs"
          >
            <option value="">Todo tipo</option>
            <option value="emergencia_validada">Emergencias validadas</option>
            <option value="verificacion_periodistica">Verificaciones / desmentidos</option>
            <option value="rss_oficial">RSS en vivo</option>
          </select>
          <select
            value={provinceFilter}
            onChange={(e) => setProvinceFilter(e.target.value)}
            aria-label="Filtrar noticias por provincia"
            className="nb-input px-3 py-1.5 text-xs"
          >
            <option value="">Todas las provincias</option>
            {provinces.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>

        {data && (
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500">
            <span className="tabular-nums">{data.validated_emergencies_count} emergencias validadas</span>
            <span className="tabular-nums">{data.fact_checks_count} verificaciones</span>
            <span className="tabular-nums">{data.live_rss_count} RSS en vivo</span>
            <a
              href={data.lnd_summary.feed_url}
              target="_blank"
              rel="noreferrer"
              className="text-slate-700 hover:text-slate-900 underline underline-offset-2 whitespace-nowrap"
            >
              Feed .lnd
            </a>
          </div>
        )}
      </div>

      {error && <p className="text-xs text-red-700">{error}</p>}

      <div className="surface-panel divide-y divide-slate-100">
        {loading && !data ? (
          <ListSkeleton
            label="Consultando fuentes oficiales y registros validados"
            className="divide-y divide-slate-100"
            rows={4}
          />
        ) : filteredEntries.length === 0 ? (
          <div className="p-10 text-center space-y-2.5">
            <p className="text-sm font-medium text-slate-800">
              No hay boletines o alertas activas para mostrar con este filtro.
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Registra una emergencia con su fuente oficial o publica una verificación periodística en la sección Verificación.
            </p>
            {onOpenVerification && (
              <button
                type="button"
                onClick={onOpenVerification}
                className="nb-btn nb-btn-primary px-4 py-2 text-xs cursor-pointer"
              >
                Abrir Verificación
              </button>
            )}
          </div>
        ) : (
          filteredEntries.map((entry) => {
            const badge = sourceBadge(entry);
            return (
              <article key={entry.id} className="p-5 space-y-2 hover:bg-slate-50/70 transition-colors">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 text-slate-500">
                    <span className={`font-semibold ${badge.className}`}>{badge.label}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-slate-700">{entry.source_name}</span>
                    <span aria-hidden="true">·</span>
                    <span>{entry.province}</span>
                    {entry.source_kind === 'emergencia_validada' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{EMERGENCY_CATEGORY_LABELS[entry.emergency_type]}</span>
                      </>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-2">
                    <span className="text-slate-400">{entry.published_at}</span>
                    <RichDetailPopover
                      label={`Datos completos de ${entry.title}`}
                      title={entry.title}
                      align="right"
                      fields={[
                        { label: 'Provincia', value: entry.province },
                        { label: 'Cantón', value: '' },
                        { label: 'Verificación', value: badge.label },
                        { label: 'Fuente', value: entry.source_name },
                        { label: 'Actualización', value: entry.published_at },
                        { label: 'Necesidades', value: entry.summary },
                      ]}
                    />
                  </span>
                </div>

                <h3 className="text-base font-semibold text-slate-900 leading-snug">
                  {entry.title}
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed max-w-4xl">
                  {entry.summary}
                </p>

                <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                  {entry.source_kind === 'emergencia_validada' && (
                    <button
                      type="button"
                      onClick={() =>
                        onDonateForEmergency(
                          entry.province === 'Ecuador' ? '' : entry.province,
                          entry.emergency_type
                        )
                      }
                      className="font-medium text-emerald-700 hover:text-emerald-900 inline-flex items-center gap-1 cursor-pointer"
                    >
                      Priorizar donación aquí
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {entry.url && (
                    <a
                      href={entry.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 underline underline-offset-2"
                    >
                      Ver fuente
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
