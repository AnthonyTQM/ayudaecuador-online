import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  FileCheck2,
  History,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { ECUADOR_PROVINCES } from '../types/sitedeck';
import { curatorAuthHeaders } from '../lib/curatorSession';

type GovTab = 'apply' | 'review' | 'audit';
type EntityStatus = 'pendiente' | 'en_revision' | 'verificado' | 'rechazado' | 'suspendido';
type GovSector = 'publico' | 'privado' | 'ong' | 'ciudadano';

interface EntityDoc {
  doc_type: 'ruc' | 'nombramiento' | 'acta_constitucion' | 'carta_aval' | 'cedula_gestor' | 'otro';
  file_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
}

interface EntityApp {
  id: string;
  code: string;
  name: string;
  sector: GovSector;
  ruc_masked: string;
  province: string;
  canton: string;
  address_line: string;
  representative_display: string;
  documents: EntityDoc[];
  status: EntityStatus;
  assigned_manager_code: string | null;
  assigned_manager_label: string | null;
  review_note: string | null;
  reviewed_by_role: string | null;
  created_at: string;
}

interface AuditEntry {
  seq: number;
  id: string;
  timestamp: string;
  actor_role: string;
  actor_label: string;
  ip_masked: string;
  user_agent: string;
  action: string;
  target_type: string;
  target_id: string;
  note: string;
  entry_hash: string;
}

const STATUS_LABELS: Record<EntityStatus, string> = {
  pendiente: 'Pendiente',
  en_revision: 'En revisión',
  verificado: 'Verificado',
  rechazado: 'Rechazado',
  suspendido: 'Suspendido',
};

const SECTOR_LABELS: Record<GovSector, string> = {
  publico: 'Público / GAD',
  privado: 'Privado / Empresa',
  ong: 'Fundación / ONG',
  ciudadano: 'Voluntarios / Parroquia',
};

const ADMIN_ROLES = new Set<TacticalRoleId>(['super_admin', 'coordinator', 'official_media']);

async function hashFileSha256(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export default function GovernanceHub({ activeRole }: { activeRole: TacticalRoleId }) {
  const [tab, setTab] = useState<GovTab>('apply');
  const [entities, setEntities] = useState<EntityApp[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [chainValid, setChainValid] = useState<{ valid: boolean; total: number; head_hash: string } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [managerDrafts, setManagerDrafts] = useState<Record<string, string>>({});

  // Registration form
  const [name, setName] = useState('');
  const [sector, setSector] = useState<GovSector>('ong');
  const [rucOrId, setRucOrId] = useState('');
  const [province, setProvince] = useState('Pichincha');
  const [canton, setCanton] = useState('');
  const [address, setAddress] = useState('');
  const [repName, setRepName] = useState('');
  const [privateContact, setPrivateContact] = useState('');
  const [docs, setDocs] = useState<EntityDoc[]>([]);
  const [docType, setDocType] = useState<EntityDoc['doc_type']>('ruc');
  const [submitting, setSubmitting] = useState(false);

  const isAdmin = ADMIN_ROLES.has(activeRole);

  const loadAll = useCallback(async () => {
    try {
      const [entRes, audRes] = await Promise.all([
        fetch('/api/v1/governance/entities'),
        fetch('/api/v1/audit?limit=60'),
      ]);
      if (entRes.ok) {
        const d = (await entRes.json()) as { entities?: EntityApp[] };
        setEntities(d.entities || []);
      }
      if (audRes.ok) {
        const d = (await audRes.json()) as {
          chain?: { valid: boolean; total: number; head_hash: string };
          entries?: AuditEntry[];
        };
        if (d.chain) setChainValid(d.chain);
        setAuditEntries(d.entries || []);
      }
    } catch {
      // Offline gracefully
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleFilePick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const sha256 = await hashFileSha256(file);
      setDocs((prev) => [
        ...prev.slice(0, 5),
        {
          doc_type: docType,
          file_name: file.name,
          mime_type: file.type || 'application/octet-stream',
          size_bytes: file.size,
          sha256,
        },
      ]);
      setNotice({ ok: true, text: `Respaldo "${file.name}" sellado con huella SHA-256 (sin subir datos sensibles en abierto).` });
    } catch {
      setNotice({ ok: false, text: 'No se pudo calcular la huella del archivo.' });
    }
    e.target.value = '';
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const key = `ent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await fetch('/api/v1/governance/entities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({
          name,
          sector,
          ruc_or_id: rucOrId,
          province,
          canton: canton || province,
          address_line: address,
          representative_name: repName,
          private_contact: privateContact,
          documents: docs,
        }),
      });
      const d = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: d.error || 'No se pudo registrar la entidad.' });
      } else {
        setNotice({ ok: true, text: d.message || 'Solicitud enviada en estado Pendiente.' });
        setName('');
        setRucOrId('');
        setCanton('');
        setAddress('');
        setRepName('');
        setPrivateContact('');
        setDocs([]);
        void loadAll();
      }
    } catch {
      setNotice({ ok: false, text: 'Sin conexión para enviar la solicitud en este momento.' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (id: string, nextStatus: EntityStatus) => {
    const res = await fetch(`/api/v1/governance/entities/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        status: nextStatus,
        note: `Revisión operativa -> ${STATUS_LABELS[nextStatus]}.`,
      }),
    });
    const d = (await res.json()) as { error?: string };
    if (!res.ok) {
      setNotice({ ok: false, text: d.error || 'No autorizado para cambiar este estado.' });
      return;
    }
    setNotice({ ok: true, text: `Estado actualizado a ${STATUS_LABELS[nextStatus]} y registrado en auditoría.` });
    void loadAll();
  };

  const handleAssignManager = async (id: string) => {
    const label = (managerDrafts[id] || '').trim();
    if (label.length < 3) {
      setNotice({ ok: false, text: 'Escribe el nombre o alias del Gestor de Centro.' });
      return;
    }
    const res = await fetch(`/api/v1/governance/entities/${encodeURIComponent(id)}/assign-manager`, {
      method: 'POST',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ manager_label: label }),
    });
    const d = (await res.json()) as { error?: string };
    if (!res.ok) {
      setNotice({ ok: false, text: d.error || 'Solo entidades verificadas admiten Gestor de Centro.' });
      return;
    }
    setManagerDrafts((prev) => ({ ...prev, [id]: '' }));
    setNotice({ ok: true, text: 'Gestor de Centro asignado y auditado correctamente.' });
    void loadAll();
  };

  return (
    <section aria-labelledby="governance-heading" className="space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="max-w-2xl space-y-1.5">
          <p className="text-xs font-medium text-[var(--accent-ink)]">
            Gobernanza y control antifraude
          </p>
          <h2 id="governance-heading" className="text-2xl font-bold tracking-tight text-[var(--ink-primary)]">
            Registro y verificación de entidades y gestores
          </h2>
          <p className="text-sm text-[var(--ink-muted)] leading-relaxed">
            Ninguna organización puede operar como centro o recibir lotes sin respaldo documental y aprobación previa. Todos los contactos institucionales permanecen cifrados.
          </p>
        </div>

        <div role="tablist" aria-label="Flujos de gobernanza" className="seg-bar flex flex-wrap gap-1 w-fit shrink-0">
          {([
            { id: 'apply', label: 'Registrar entidad', icon: FileCheck2 },
            { id: 'review', label: `Aprobación (${entities.length})`, icon: UserCheck },
            { id: 'audit', label: `Auditoría (${auditEntries.length})`, icon: History },
          ] as const).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                  tab === t.id ? 'seg-btn-active' : 'seg-btn-idle'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-lg border px-4 py-3 text-sm ${
            notice.ok
              ? 'surface-tinted'
              : 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {tab === 'apply' && (
        <form onSubmit={handleSubmit} className="surface-panel p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Nombre de la entidad o punto *</span>
              <input required value={name} onChange={(e) => setName(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal" placeholder="Fundación, municipio, parroquia..." />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Sector</span>
              <select value={sector} onChange={(e) => setSector(e.target.value as GovSector)} className="nb-input w-full px-3 py-2 text-sm font-normal">
                {(Object.keys(SECTOR_LABELS) as GovSector[]).map((s) => (
                  <option key={s} value={s}>{SECTOR_LABELS[s]}</option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>RUC o cédula (se guarda enmascarado/hash) *</span>
              <input required value={rucOrId} onChange={(e) => setRucOrId(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal font-mono" placeholder="1790000000001" />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Provincia *</span>
              <select value={province} onChange={(e) => setProvince(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal">
                {ECUADOR_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Cantón / sector</span>
              <input value={canton} onChange={(e) => setCanton(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal" placeholder="Ej. Manta, Quito" />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Representante responsable *</span>
              <input required value={repName} onChange={(e) => setRepName(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal" placeholder="Nombre y apellido" />
            </label>
            <label className="sm:col-span-2 block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Ubicación del centro de acopio *</span>
              <input required value={address} onChange={(e) => setAddress(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal" placeholder="Avenida, referencia, horario de atención" />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Contacto institucional privado (cifrado) *</span>
              <input required value={privateContact} onChange={(e) => setPrivateContact(e.target.value)} className="nb-input w-full px-3 py-2 text-sm font-normal" placeholder="No se expone públicamente" />
            </label>
          </div>

          <fieldset className="space-y-3 border-t border-[var(--border-hairline)] pt-4">
            <legend className="text-xs font-semibold text-[var(--ink-primary)]">
              Respaldo documental (se genera huella SHA-256 local en tu equipo)
            </legend>
            <div className="flex flex-wrap items-center gap-3">
              <select value={docType} onChange={(e) => setDocType(e.target.value as EntityDoc['doc_type'])} className="nb-input px-3 py-2 text-xs">
                <option value="ruc">RUC institucional</option>
                <option value="acta_constitucion">Acta de constitución / MIES</option>
                <option value="nombramiento">Nombramiento</option>
                <option value="carta_aval">Carta aval GAD / parroquia</option>
                <option value="cedula_gestor">Identidad del gestor</option>
              </select>
              <label className="nb-btn nb-btn-soft px-3.5 py-2 text-xs cursor-pointer">
                <span>Adjuntar documento (PDF / imagen)</span>
                <input type="file" accept=".pdf,image/*" onChange={handleFilePick} className="sr-only" />
              </label>
            </div>
            {docs.length > 0 && (
              <ul className="space-y-1.5 text-xs">
                {docs.map((d, i) => (
                  <li key={`${d.sha256}-${i}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--surface-subtle)]">
                    <span className="font-medium text-[var(--ink-primary)]">{d.file_name} ({d.doc_type})</span>
                    <span className="font-mono text-[var(--ink-muted)]">sha256: {d.sha256.slice(0, 14)}…</span>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <div className="flex justify-end">
            <button type="submit" disabled={submitting} className="nb-btn nb-btn-primary px-5 py-2.5 text-xs cursor-pointer disabled:opacity-50">
              {submitting ? 'Enviando...' : 'Enviar solicitud para verificación'}
            </button>
          </div>
        </form>
      )}

      {tab === 'review' && (
        <div className="space-y-4">
          {!isAdmin && (
            <div className="surface-tinted p-4 text-xs">
              Vista de solo lectura. Elige tu rol y activa una credencial de <strong>Coordinador</strong>, <strong>Super admin</strong> o <strong>Medio acreditado</strong> para aprobar entidades o asignar un Gestor de Centro.
            </div>
          )}

          {entities.length === 0 ? (
            <div className="surface-panel p-8 text-center text-sm text-[var(--ink-muted)]">
              Aún no hay nuevas solicitudes de entidades registradas.
            </div>
          ) : (
            entities.map((ent) => (
              <article key={ent.id} className="surface-panel p-5 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs text-[var(--ink-muted)]">
                      {ent.code} · {SECTOR_LABELS[ent.sector]} · ID {ent.ruc_masked}
                    </p>
                    <h3 className="text-base font-semibold text-[var(--ink-primary)]">{ent.name}</h3>
                    <p className="text-xs text-[var(--ink-muted)]">
                      {ent.address_line} · {ent.canton}, {ent.province} · Rep: {ent.representative_display}
                    </p>
                  </div>
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--accent-ink)] shrink-0">
                    {STATUS_LABELS[ent.status]}
                  </span>
                </div>

                {ent.documents.length > 0 && (
                  <p className="text-xs text-[var(--ink-muted)]">
                    Documentos sellados: {ent.documents.map((d) => `${d.file_name} (${d.sha256.slice(0, 8)})`).join(' · ')}
                  </p>
                )}

                {ent.assigned_manager_code && (
                  <p className="text-xs font-medium text-[var(--accent-ink)]">
                    Gestor asignado: {ent.assigned_manager_label} ({ent.assigned_manager_code})
                  </p>
                )}

                {isAdmin && (
                  <div className="pt-3 border-t border-[var(--border-hairline)] flex flex-wrap items-center gap-2">
                    {ent.status === 'pendiente' && (
                      <button type="button" onClick={() => void handleStatusChange(ent.id, 'en_revision')} className="nb-btn px-3 py-1.5 text-xs cursor-pointer">
                        Pasar a revisión
                      </button>
                    )}
                    {(ent.status === 'pendiente' || ent.status === 'en_revision' || ent.status === 'suspendido') && (
                      <button type="button" onClick={() => void handleStatusChange(ent.id, 'verificado')} className="nb-btn nb-btn-primary px-3 py-1.5 text-xs cursor-pointer">
                        Aprobar (Verificado)
                      </button>
                    )}
                    {ent.status !== 'rechazado' && ent.status !== 'verificado' && (
                      <button type="button" onClick={() => void handleStatusChange(ent.id, 'rechazado')} className="nb-btn px-3 py-1.5 text-xs text-red-700 dark:text-red-400 cursor-pointer">
                        Rechazar
                      </button>
                    )}
                    {ent.status === 'verificado' && (
                      <>
                        <button type="button" onClick={() => void handleStatusChange(ent.id, 'suspendido')} className="nb-btn px-3 py-1.5 text-xs text-amber-800 dark:text-amber-300 cursor-pointer">
                          Suspender
                        </button>
                        <div className="flex items-center gap-1.5 ml-auto">
                          <input
                            value={managerDrafts[ent.id] || ''}
                            onChange={(e) => setManagerDrafts((prev) => ({ ...prev, [ent.id]: e.target.value }))}
                            placeholder="Nombre del gestor"
                            className="nb-input px-2.5 py-1.5 text-xs"
                          />
                          <button type="button" onClick={() => void handleAssignManager(ent.id)} className="nb-btn nb-btn-soft px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap">
                            Asignar gestor
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </article>
            ))
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="space-y-4">
          {chainValid && (
            <div className="surface-tinted p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 font-medium">
                {chainValid.valid ? <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}
                {chainValid.valid
                  ? `Cadena de auditoría íntegra (${chainValid.total} registros encadenados con SHA-256)`
                  : 'Alerta: se detectó inconsistencia en la cadena de hashes.'}
              </span>
              <span className="font-mono opacity-80">head: {chainValid.head_hash.slice(0, 14)}</span>
            </div>
          )}

          {auditEntries.length === 0 ? (
            <div className="surface-panel p-8 text-center text-sm text-[var(--ink-muted)]">
              El registro de auditoría está limpio. Cada alta, aprobación, mensaje, reporte o escaneo QR aparecerá aquí con marca de tiempo, rol e IP enmascarada.
            </div>
          ) : (
            <div className="surface-panel divide-y divide-[var(--border-hairline)] overflow-x-auto">
              {auditEntries.map((entry) => (
                <div key={entry.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-mono text-[var(--ink-muted)]">
                      {entry.id} · {entry.action} · {entry.target_id}
                    </p>
                    <p className="text-[var(--ink-primary)] font-medium">{entry.note}</p>
                    <p className="text-[var(--ink-muted)]">
                      {entry.actor_label} ({entry.actor_role}) · IP {entry.ip_masked}
                    </p>
                  </div>
                  <div className="text-left sm:text-right shrink-0 font-mono text-[var(--ink-muted)] space-y-0.5">
                    <div>{new Date(entry.timestamp).toLocaleString('es-EC', { dateStyle: 'short', timeStyle: 'short' })}</div>
                    <div>h:{entry.entry_hash.slice(0, 10)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
