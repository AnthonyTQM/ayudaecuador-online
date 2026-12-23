import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CloudOff, LocateFixed, RefreshCw, Wifi } from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { ECUADOR_PROVINCES } from '../types/sitedeck';
import ListSkeleton from './shell/ListSkeleton';
import { curatorAuthHeaders } from '../lib/curatorSession';

export type InfraCategory =
  | 'dano_estructural'
  | 'via_colapsada'
  | 'puente_afectado'
  | 'maquinaria_pesada'
  | 'socorro_rescate'
  | 'apoyo_aereo';

export type InfraUrgency = 'critica' | 'alta' | 'media' | 'baja';
export type InfraStatus = 'reportado' | 'en_evaluacion' | 'atendido' | 'cerrado';

export interface InfrastructureReport {
  id: string;
  folio: string;
  category: InfraCategory;
  title: string;
  description: string;
  urgency: InfraUrgency;
  province: string;
  canton: string;
  latitude: number;
  longitude: number;
  evidence_url: string | null;
  evidence_sha256: string | null;
  status: InfraStatus;
  assigned_entity: string | null;
  source_mode: 'online' | 'offline_sync';
  created_at: string;
  history: Array<{ status: InfraStatus; timestamp: string; actor_role: string; note: string }>;
}

export const INFRA_CATEGORY_LABELS: Record<InfraCategory, string> = {
  dano_estructural: 'Daños estructurales',
  via_colapsada: 'Vías colapsadas',
  puente_afectado: 'Puentes afectados',
  maquinaria_pesada: 'Maquinaria pesada',
  socorro_rescate: 'Socorro y rescate',
  apoyo_aereo: 'Apoyo aéreo (helicóptero)',
};

const INFRA_QUEUE_KEY = 'ayudaec_offline_infra_queue';
const MODERATOR_ROLES = new Set<TacticalRoleId>(['super_admin', 'coordinator', 'official_media', 'center_admin']);

interface QueuedInfra {
  idempotency_key: string;
  payload: Record<string, unknown>;
}

function readQueue(): QueuedInfra[] {
  try {
    const raw = window.localStorage.getItem(INFRA_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedInfra[]) : [];
  } catch {
    return [];
  }
}

function saveQueue(q: QueuedInfra[]) {
  try {
    window.localStorage.setItem(INFRA_QUEUE_KEY, JSON.stringify(q));
  } catch {
    // ignore
  }
}

export default function InfrastructureReportsPanel({
  activeRole,
  onReportsUpdated,
}: {
  activeRole: TacticalRoleId;
  onReportsUpdated?: (items: InfrastructureReport[]) => void;
}) {
  const [reports, setReports] = useState<InfrastructureReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [queue, setQueue] = useState<QueuedInfra[]>(() => (typeof window === 'undefined' ? [] : readQueue()));
  const [notice, setNotice] = useState<string>('');
  const [syncing, setSyncing] = useState(false);

  const [category, setCategory] = useState<InfraCategory>('via_colapsada');
  const [urgency, setUrgency] = useState<InfraUrgency>('critica');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [province, setProvince] = useState('Manabí');
  const [canton, setCanton] = useState('');
  const [lat, setLat] = useState('-1.0546');
  const [lng, setLng] = useState('-80.4545');
  const [evidenceUrl, setEvidenceUrl] = useState('');

  const canManage = MODERATOR_ROLES.has(activeRole);

  const loadReports = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/infrastructure');
      if (!res.ok) return;
      const d = (await res.json()) as { reports?: InfrastructureReport[] };
      const list = d.reports || [];
      setReports(list);
      onReportsUpdated?.(list);
    } catch {
      // Offline mode keeps existing state
    } finally {
      setLoading(false);
    }
  }, [onReportsUpdated]);

  const flushQueue = useCallback(async () => {
    const pending = readQueue();
    if (pending.length === 0) return;
    setSyncing(true);
    const left: QueuedInfra[] = [];
    let sent = 0;
    for (const item of pending) {
      try {
        const res = await fetch('/api/v1/infrastructure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': item.idempotency_key },
          body: JSON.stringify({ ...item.payload, source_mode: 'offline_sync' }),
        });
        if (res.ok) sent += 1;
        else if (res.status >= 500) left.push(item);
      } catch {
        left.push(item);
      }
    }
    saveQueue(left);
    setQueue(left);
    setSyncing(false);
    if (sent > 0) {
      setNotice(`Sincronizados ${sent} reportes de infraestructura sin duplicados.`);
      void loadReports();
    }
  }, [loadReports]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void flushQueue();
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [flushQueue]);

  const captureGps = () => {
    if (!navigator.geolocation) {
      setNotice('Tu navegador no permite geolocalización automática.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(pos.coords.latitude.toFixed(5));
        setLng(pos.coords.longitude.toFixed(5));
        setNotice('Coordenadas GPS capturadas.');
      },
      () => setNotice('No se pudo obtener GPS; puedes escribir las coordenadas manualmente.')
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const idempotencyKey = `inf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      category,
      urgency,
      title: title.trim(),
      description: description.trim(),
      province,
      canton: canton.trim() || province,
      latitude: Number.parseFloat(lat),
      longitude: Number.parseFloat(lng),
      evidence_url: evidenceUrl.trim() || undefined,
      source_mode: isOnline ? 'online' : 'offline_sync',
      idempotency_key: idempotencyKey,
    };

    if (!isOnline) {
      const next = [...readQueue(), { idempotency_key: idempotencyKey, payload }];
      saveQueue(next);
      setQueue(next);
      setTitle('');
      setDescription('');
      setNotice('Sin señal: reporte guardado localmente y listo para sincronizar automáticamente.');
      return;
    }

    try {
      const res = await fetch('/api/v1/infrastructure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(payload),
      });
      const d = (await res.json()) as { report?: InfrastructureReport; error?: string };
      if (!res.ok) {
        setNotice(d.error || 'Verifica los campos del reporte.');
        return;
      }
      setTitle('');
      setDescription('');
      setEvidenceUrl('');
      setNotice(`Reporte ${d.report?.folio} registrado y publicado en el mapa operativo.`);
      void loadReports();
    } catch {
      const next = [...readQueue(), { idempotency_key: idempotencyKey, payload }];
      saveQueue(next);
      setQueue(next);
      setNotice('Sin respuesta del servidor: reporte guardado en cola local.');
    }
  };

  const handleAdvanceStatus = async (id: string, status: InfraStatus) => {
    const res = await fetch(`/api/v1/infrastructure/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        status,
        assigned_entity: status === 'en_evaluacion' ? 'Equipo técnico / GAD' : undefined,
      }),
    });
    if (res.ok) {
      setNotice(`Estado actualizado a ${status.replace(/_/g, ' ')}.`);
      void loadReports();
    } else {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      setNotice(d.error || 'No se pudo actualizar el estado.');
    }
  };

  return (
    <section aria-labelledby="infra-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[var(--accent-ink)]">
            Emergencias e infraestructura crítica
          </p>
          <h2 id="infra-heading" className="text-2xl font-bold text-[var(--ink-primary)]">
            Daños estructurales, vías, rescate y apoyo aéreo
          </h2>
        </div>
        <div className="flex items-center gap-3 text-xs text-[var(--ink-muted)]">
          {isOnline ? <Wifi className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" /> : <CloudOff className="w-4 h-4 text-amber-700" aria-hidden="true" />}
          <span>{queue.length} en cola local</span>
          {queue.length > 0 && (
            <button type="button" onClick={() => void flushQueue()} disabled={syncing} className="nb-btn px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              Sincronizar
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div role="status" aria-live="polite" className="surface-tinted px-4 py-3 text-sm">
          {notice}
        </div>
      )}

      <form onSubmit={handleSubmit} className="surface-panel p-6 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Categoría crítica</span>
            <select value={category} onChange={(e) => setCategory(e.target.value as InfraCategory)} className="nb-input w-full px-3 py-2 text-sm font-normal">
              {(Object.keys(INFRA_CATEGORY_LABELS) as InfraCategory[]).map((k) => (
                <option key={k} value={k}>{INFRA_CATEGORY_LABELS[k]}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Nivel de urgencia</span>
            <select value={urgency} onChange={(e) => setUrgency(e.target.value as InfraUrgency)} className="nb-input w-full px-3 py-2 text-sm font-normal">
              <option value="critica">Crítica (riesgo vital / aislamiento)</option>
              <option value="alta">Alta</option>
              <option value="media">Media</option>
              <option value="baja">Baja</option>
            </select>
          </label>
          <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Provincia</span>
            <select value={province} onChange={(e) => setProvince(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal">
              {ECUADOR_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Cantón / vía / km</span>
            <input value={canton} onChange={(e) => setCanton(e.target.value)} placeholder="Ej. Alóag–Santo Domingo km 42" className="nb-input w-full px-3 py-2 text-sm font-normal" />
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <label className="lg:col-span-2 block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Título breve del incidente *</span>
            <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ej. Puente colapsado impide paso de ambulancias" className="nb-input w-full px-3 py-2 text-sm font-normal" />
          </label>
          <div className="flex items-end gap-2">
            <label className="flex-1 block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Latitud</span>
              <input value={lat} onChange={(e) => setLat(e.target.value)} className="nb-input w-full px-2.5 py-2 text-xs font-mono" />
            </label>
            <label className="flex-1 block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Longitud</span>
              <input value={lng} onChange={(e) => setLng(e.target.value)} className="nb-input w-full px-2.5 py-2 text-xs font-mono" />
            </label>
            <button type="button" onClick={captureGps} aria-label="Usar mi ubicación GPS" className="nb-btn p-2.5 cursor-pointer shrink-0">
              <LocateFixed className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <label className="lg:col-span-2 block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Descripción operativa y recursos requeridos *</span>
            <textarea required rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Detalla afectación, personas aisladas, acceso posible para maquinaria pesada o helicóptero..." className="nb-input w-full px-3 py-2 text-sm font-normal" />
          </label>
          <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Enlace HTTPS de evidencia (opcional)</span>
            <input type="url" value={evidenceUrl} onChange={(e) => setEvidenceUrl(e.target.value)} placeholder="https://..." className="nb-input w-full px-3 py-2 text-xs font-normal" />
          </label>
        </div>

        <div className="flex justify-end">
          <button type="submit" className="nb-btn nb-btn-primary px-5 py-2.5 text-xs cursor-pointer">
            {isOnline ? 'Publicar reporte de emergencia' : 'Guardar reporte offline'}
          </button>
        </div>
      </form>

      {loading && reports.length === 0 ? (
        <ListSkeleton
          label="Cargando reportes de vías"
          rows={4}
          className="grid grid-cols-1 md:grid-cols-2 gap-4"
          rowClassName="surface-panel p-5 space-y-2.5"
        />
      ) : reports.length === 0 ? (
        <div className="surface-panel p-8 text-center text-sm text-[var(--ink-muted)]">
          No hay reportes activos de infraestructura. Todos los incidentes reportados aquí aparecen automáticamente como marcadores diferenciados en el mapa principal.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {reports.map((rep) => (
            <article key={rep.id} className="surface-panel p-5 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-mono text-xs text-[var(--ink-muted)]">
                    {rep.folio} · {INFRA_CATEGORY_LABELS[rep.category]}
                  </p>
                  <h3 className="text-sm font-semibold text-[var(--ink-primary)] mt-0.5">{rep.title}</h3>
                </div>
                <span className="text-xs font-semibold text-red-700 dark:text-red-400 shrink-0 uppercase">
                  {rep.urgency === 'critica' ? 'crítica' : rep.urgency}
                </span>
              </div>
              <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">{rep.description}</p>
              <p className="text-[11px] text-[var(--ink-muted)] font-mono">
                {rep.canton}, {rep.province} · {rep.latitude.toFixed(4)}, {rep.longitude.toFixed(4)} · Estado: {rep.status === 'en_evaluacion' ? 'en evaluación' : rep.status}
              </p>
              {canManage && rep.status !== 'cerrado' && (
                <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap gap-2">
                  {rep.status === 'reportado' && (
                    <button type="button" onClick={() => void handleAdvanceStatus(rep.id, 'en_evaluacion')} className="nb-btn px-2.5 py-1 text-xs cursor-pointer">
                      En evaluación
                    </button>
                  )}
                  <button type="button" onClick={() => void handleAdvanceStatus(rep.id, 'atendido')} className="nb-btn nb-btn-soft px-2.5 py-1 text-xs cursor-pointer">
                    Marcar atendido
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
