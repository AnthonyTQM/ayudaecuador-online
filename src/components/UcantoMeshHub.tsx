import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Link2,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { curatorAuthHeaders } from '../lib/curatorSession';

type MeshTab = 'issue' | 'verify' | 'mesh' | 'redir';

type UcanAbility =
  | 'identity/verify'
  | 'package/track'
  | 'pet/validate'
  | 'person/verify_phase2'
  | 'access/curate'
  | 'access/read'
  | 'mesh/sync';

interface NodeInfo {
  did: string;
  algorithm: string;
  format: string;
  key_persistence: 'env_derived' | 'ephemeral_memory';
  active_revocations: number;
  issued_count: number;
}

interface IssuedSummary {
  nnc: string;
  iss: string;
  aud: string;
  att: Array<{ with: string; can: string }>;
  domain_kind: string;
  exp: number;
  issued_at: string;
  token_sha256: string;
  token_bytes: number;
  phase2_isolated: boolean;
  label: string;
}

interface RevocationEntry {
  nnc: string;
  revoked_at: string;
  reason: string;
  actor_role: string;
}

interface VerifyResult {
  valid: boolean;
  error: string | null;
  is_revoked: boolean;
  is_expired: boolean;
  chain_depth: number;
  phase2_isolated: boolean;
  token_sha256: string;
  token_bytes: number;
  resolved_capabilities: Array<{ with: string; can: string }>;
  verified_chain_dids: string[];
  expires_at_ec: string | null;
  payload: {
    iss: string;
    aud: string;
    nnc: string;
    fct?: Record<string, string | number | boolean>;
  } | null;
}

interface RedirStatus {
  configured: boolean;
  auth_mode: string;
  mode: 'external_api' | 'local_fallback';
  api_url: string;
  branded_domain: string | null;
  fase2_blocked: boolean;
  dns_cname_target: string;
}

const DOMAIN_PRESETS: Array<{
  id: UcanAbility;
  label: string;
  resourceExample: string;
  note: string;
  phase2?: boolean;
}> = [
  {
    id: 'package/track',
    label: 'Paquete / lote de donación',
    resourceExample: 'ayudaec:lot:MANTA-AGUA-01',
    note: 'Trazabilidad verificable por QR sin exponer datos de donantes.',
  },
  {
    id: 'identity/verify',
    label: 'Identidad (voluntario / centro)',
    resourceExample: 'ayudaec:identity:coord-manabi',
    note: 'Acredita roles de campo offline usando firma Ed25519.',
  },
  {
    id: 'pet/validate',
    label: 'Mascota (aislado Fase 2)',
    resourceExample: 'ayudaec:pet:CASE-M01',
    note: 'Validación opaca offline; excluido de redir.page y feeds públicos.',
    phase2: true,
  },
  {
    id: 'person/verify_phase2',
    label: 'Persona protegida (Fase 2)',
    resourceExample: 'ayudaec:person:CASE-P01',
    note: 'Sin nombres, fotos ni teléfonos. Nunca sale a enlaces externos.',
    phase2: true,
  },
  {
    id: 'access/curate',
    label: 'Permiso de curación',
    resourceExample: 'ayudaec:queue:*',
    note: 'Delega autorización temporal y atenuable a curadores.',
  },
  {
    id: 'access/read',
    label: 'Permiso de lectura',
    resourceExample: 'ayudaec:centers:*',
    note: 'Acceso de solo lectura para nodos de apoyo o socios.',
  },
  {
    id: 'mesh/sync',
    label: 'Sincronización Mesh',
    resourceExample: 'ayudaec:mesh:field-node',
    note: 'Autoriza intercambio de paquetes firmados entre nodos locales.',
  },
];

const LOCAL_CRL_CACHE_KEY = 'ayudaec_ucan_crl_cache_v1';

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function shortDid(did: string): string {
  if (!did || did.length <= 24) return did;
  return `${did.slice(0, 14)}…${did.slice(-8)}`;
}

export function UcantoMeshHub({ actorRole }: { actorRole: TacticalRoleId }) {
  const [tab, setTab] = useState<MeshTab>('issue');
  const [node, setNode] = useState<NodeInfo | null>(null);
  const [recentIssued, setRecentIssued] = useState<IssuedSummary[]>([]);
  const [revocations, setRevocations] = useState<RevocationEntry[]>([]);
  const [redirStatus, setRedirStatus] = useState<RedirStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Issue & delegate state
  const [ability, setAbility] = useState<UcanAbility>('package/track');
  const [resourceWith, setResourceWith] = useState('ayudaec:lot:MANTA-01');
  const [ttlHours, setTtlHours] = useState('48');
  const [label, setLabel] = useState('');
  const [audienceDid, setAudienceDid] = useState('');
  const [parentToken, setParentToken] = useState('');
  const [issuerSeed, setIssuerSeed] = useState('');
  const [issuedToken, setIssuedToken] = useState('');
  const [issuedMeta, setIssuedMeta] = useState<{ bytes: number; sha256: string; nnc: string } | null>(null);
  const [newPrincipal, setNewPrincipal] = useState<{
    did: string;
    private_seed_b64url_once: string;
    label: string;
  } | null>(null);

  // Verify & revoke state
  const [verifyInput, setVerifyInput] = useState('');
  const [verifyReqCan, setVerifyReqCan] = useState<string>('');
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [revokeReason, setRevokeReason] = useState('Credencial reemplazada o lote entregado');

  // Mesh bundle state
  const [bundleJson, setBundleJson] = useState('');
  const [importJson, setImportJson] = useState('');

  // redir.page state
  const [domainInput, setDomainInput] = useState('qr.ayudaecuador.online');
  const [domainResult, setDomainResult] = useState<{
    message: string;
    dns_instructions: { type: string; host: string; value: string; note: string };
  } | null>(null);
  const [linkKind, setLinkKind] = useState<'center' | 'donation_lot' | 'source_verification'>('center');
  const [linkTargetKey, setLinkTargetKey] = useState('manta-centro');
  const [linkLabel, setLinkLabel] = useState('Centro de acopio Manta');
  const [linkSlug, setLinkSlug] = useState('manta-acopio');
  const [linkPath, setLinkPath] = useState('/#centro-manta-centro');
  const [createdLink, setCreatedLink] = useState<{
    display_url: string;
    internal_url: string;
    source: string;
    qr_svg: string;
    message: string;
  } | null>(null);

  const selectedPreset = useMemo(
    () => DOMAIN_PRESETS.find((p) => p.id === ability) || DOMAIN_PRESETS[0],
    [ability]
  );

  const loadStatus = useCallback(async () => {
    try {
      const [nodeRes, redirRes] = await Promise.all([
        fetch('/api/v1/ucan/node'),
        fetch('/api/v1/redir/status'),
      ]);
      if (nodeRes.ok) {
        const data = await nodeRes.json();
        setNode(data.node);
        setRecentIssued(data.recent_issued || []);
        const revs: RevocationEntry[] = data.revocations || [];
        setRevocations(revs);
        try {
          localStorage.setItem(LOCAL_CRL_CACHE_KEY, JSON.stringify(revs));
        } catch {
          // ignore storage quota errors
        }
      }
      if (redirRes.ok) {
        setRedirStatus(await redirRes.json());
      }
    } catch {
      // Offline mode: hydrate cached CRL from device storage
      try {
        const cached = localStorage.getItem(LOCAL_CRL_CACHE_KEY);
        if (cached) setRevocations(JSON.parse(cached) as RevocationEntry[]);
      } catch {
        // ignore parse errors
      }
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const copyText = useCallback(async (text: string, msg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice({ kind: 'ok', text: msg });
    } catch {
      setNotice({ kind: 'err', text: 'No se pudo copiar automáticamente; selecciona y copia manualmente.' });
    }
  }, []);

  const handleGeneratePrincipal = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/ucan/principal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Dispositivo móvil de campo' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo crear la identidad.');
      setNewPrincipal(data);
      setAudienceDid(data.did);
      setNotice({
        kind: 'ok',
        text: 'Identidad Ed25519 generada. Guarda la semilla solo en el dispositivo; el servidor no la almacena.',
      });
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleIssue = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/ucan/issue', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          ability_can: ability,
          resource_with: resourceWith,
          ttl_hours: Number(ttlHours) || 24,
          label: label.trim() || undefined,
          audience_did: audienceDid.trim() || undefined,
          parent_token: parentToken.trim() || undefined,
          issuer_private_seed_b64url: issuerSeed.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo emitir el token.');
      setIssuedToken(data.token);
      setIssuedMeta({
        bytes: data.summary.token_bytes,
        sha256: data.summary.token_sha256,
        nnc: data.summary.nnc,
      });
      setVerifyInput(data.token);
      setNotice({
        kind: 'ok',
        text: `Token ucan1 emitido (${data.summary.token_bytes} bytes). Listo para QR o envío offline.`,
      });
      await loadStatus();
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/ucan/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: verifyInput,
          required_can: verifyReqCan || undefined,
        }),
      });
      const data = (await res.json()) as VerifyResult;
      setVerifyResult(data);
    } catch {
      // Offline fallback: check cached CRL only if network is unreachable
      setNotice({
        kind: 'err',
        text: 'Sin conexión al servidor. Verifica conectividad para validar firma criptográfica completa.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (target: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/ucan/revoke', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ target, reason: revokeReason }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo revocar.');
      setNotice({ kind: 'ok', text: `Token ${data.entry.nnc} añadido a la lista CRL offline.` });
      await loadStatus();
      if (verifyInput.trim()) await handleVerify();
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleExportBundle = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/ucan/mesh-bundle');
      const data = await res.json();
      if (!res.ok) throw new Error('No se pudo exportar el paquete mesh.');
      setBundleJson(JSON.stringify(data, null, 2));
      setNotice({
        kind: 'ok',
        text: `Paquete firmado generado (${data.revocations.length} revocaciones, ${data.summaries.length} resúmenes).`,
      });
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBundle = () => {
    if (!bundleJson) return;
    const blob = new Blob([bundleJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ayudaec-mesh-bundle-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBundle = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const parsed = JSON.parse(importJson);
      const res = await fetch('/api/v1/ucan/mesh-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Paquete mesh rechazado.');
      setNotice({
        kind: 'ok',
        text: `Sincronización válida: +${data.added_revocations} revocaciones, +${data.added_summaries} resúmenes (${data.already_known} ya conocidos).`,
      });
      await loadStatus();
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleBrandedDomain = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/redir/branded-domain', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ domain: domainInput }),
      });
      const data = await res.json();
      if (!res.ok && !data.dns_instructions) {
        throw new Error(data.error || 'No se pudo procesar el dominio.');
      }
      setDomainResult({
        message: data.message,
        dns_instructions: data.dns_instructions,
      });
      setNotice({ kind: data.ok ? 'ok' : 'err', text: data.message });
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCustomLink = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/redir/custom-link', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          kind: linkKind,
          target_key: linkTargetKey,
          label: linkLabel,
          canonical_path: linkPath,
          custom_slug: linkSlug,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo crear el enlace.');
      setCreatedLink(data);
      setNotice({ kind: 'ok', text: data.message });
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleKindChange = (next: 'center' | 'donation_lot' | 'source_verification') => {
    setLinkKind(next);
    if (next === 'center') {
      setLinkPath(`/#centro-${linkTargetKey || 'manta-centro'}`);
    } else if (next === 'donation_lot') {
      setLinkPath(`/#lote-${linkTargetKey || 'agua-01'}`);
    } else {
      setLinkPath(`/#fuente-${linkTargetKey || 'SRC-01'}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium text-[var(--accent)]">
            Ahorro de tokens · Offline / Mesh · Criptografía Ed25519
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ink-primary)]">
            Offline, UCAN y QR (redir.page)
          </h2>
          <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
            Valida identidades, paquetes, mascotas, permisos de acceso y casos protegidos de Fase 2 con tokens compactos ucan1 verificables sin servidor central ni paquetes pesados. Los enlaces cortos externos con dominio propio en redir.page quedan restringidos exclusivamente a Fase 1.
          </p>
        </div>

        {node && (
          <div className="surface-panel px-4 py-3 text-xs space-y-1 shrink-0 min-w-[260px]">
            <div className="flex items-center justify-between gap-4 text-[var(--ink-muted)]">
              <span>Nodo Ed25519</span>
              <span className="font-mono text-[var(--ink-primary)] tabular-nums">
                {node.issued_count} emitidos · {node.active_revocations} rev.
              </span>
            </div>
            <div className="font-mono text-[var(--ink-secondary)] truncate" title={node.did}>
              {shortDid(node.did)}
            </div>
            <div className="text-[var(--ink-muted)]">
              Clave: {node.key_persistence === 'env_derived' ? 'derivada de .env' : 'efímera en memoria'}
            </div>
          </div>
        )}
      </div>

      {notice && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm flex items-start gap-2.5 ${
            notice.kind === 'ok'
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
              : 'border-red-300 bg-red-50/70 text-red-900 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200'
          }`}
        >
          {notice.kind === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      <div
        role="tablist"
        aria-label="Herramientas offline, UCAN y redir.page"
        className="seg-bar flex flex-wrap items-center gap-1 w-fit"
      >
        {(
          [
            { id: 'issue', label: 'Emitir y delegar', icon: KeyRound },
            { id: 'verify', label: 'Verificar / revocar', icon: ShieldCheck },
            { id: 'mesh', label: 'Sync Mesh', icon: WifiOff },
            { id: 'redir', label: 'Dominio y QR (redir.page)', icon: QrCode },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`px-3.5 py-2 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                tab === item.id ? 'seg-btn-active' : 'seg-btn-idle'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ISSUE & DELEGATE */}
      {tab === 'issue' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 surface-panel p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Emitir capacidad compacta ucan1
              </h3>
              <button
                type="button"
                onClick={handleGeneratePrincipal}
                disabled={busy}
                className="nb-btn px-3 py-1.5 text-xs cursor-pointer"
              >
                Generar did:key de campo
              </button>
            </div>

            {newPrincipal && (
              <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 text-xs space-y-1.5">
                <div className="font-semibold text-[var(--ink-primary)]">
                  Nueva identidad de dispositivo (se muestra una sola vez)
                </div>
                <div className="font-mono break-all text-[var(--ink-secondary)]">
                  DID: {newPrincipal.did}
                </div>
                <div className="font-mono break-all text-[var(--ink-muted)]">
                  Semilla privada (base64url): {newPrincipal.private_seed_b64url_once}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Tipo de validación</span>
                <select
                  value={ability}
                  onChange={(e) => {
                    const next = e.target.value as UcanAbility;
                    setAbility(next);
                    const preset = DOMAIN_PRESETS.find((p) => p.id === next);
                    if (preset) setResourceWith(preset.resourceExample);
                  }}
                  className="nb-input w-full px-3 py-2 text-sm"
                >
                  {DOMAIN_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Vigencia (horas)</span>
                <input
                  type="number"
                  min={0.25}
                  max={2160}
                  step={1}
                  value={ttlHours}
                  onChange={(e) => setTtlHours(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm tabular-nums"
                />
              </label>
            </div>

            <p className="text-xs text-[var(--ink-muted)]">
              {selectedPreset.note}
              {selectedPreset.phase2 ? ' Protegido: no usar en enlaces públicos.' : ''}
            </p>

            <label className="block space-y-1.5 text-xs">
              <span className="font-medium text-[var(--ink-secondary)]">
                Recurso opaco (with, sin cédula, nombre ni teléfono)
              </span>
              <input
                type="text"
                value={resourceWith}
                onChange={(e) => setResourceWith(e.target.value)}
                placeholder="ayudaec:lot:MANTA-01"
                className="nb-input w-full px-3 py-2 text-sm font-mono"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Etiqueta corta (opcional)</span>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Entrega agua San Vicente"
                  className="nb-input w-full px-3 py-2 text-sm"
                />
              </label>
              <label className="block space-y-1.5 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">
                  Audiencia did:key (opcional)
                </span>
                <input
                  type="text"
                  value={audienceDid}
                  onChange={(e) => setAudienceDid(e.target.value)}
                  placeholder="Por defecto: este nodo"
                  className="nb-input w-full px-3 py-2 text-xs font-mono"
                />
              </label>
            </div>

            <details className="rounded-lg border border-[var(--border-hairline)] p-3 text-xs">
              <summary className="cursor-pointer font-medium text-[var(--ink-secondary)]">
                Delegación atenuada desde token padre (opcional)
              </summary>
              <div className="mt-3 space-y-3">
                <textarea
                  rows={2}
                  value={parentToken}
                  onChange={(e) => setParentToken(e.target.value)}
                  placeholder="Pega un token ucan1. padre para delegar un subconjunto de permisos"
                  className="nb-input w-full px-3 py-2 font-mono text-xs"
                />
                <input
                  type="password"
                  value={issuerSeed}
                  onChange={(e) => setIssuerSeed(e.target.value)}
                  placeholder="Semilla privada base64url del delegado (solo si no es el nodo raíz)"
                  className="nb-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>
            </details>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs text-[var(--ink-muted)]">
                Rol actual: <strong className="text-[var(--ink-primary)]">{actorRole}</strong>
              </span>
              <button
                type="button"
                onClick={handleIssue}
                disabled={busy}
                className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer"
              >
                Emitir token ucan1
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 surface-panel p-5 space-y-4">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Token y QR offline
            </h3>
            {issuedToken && issuedMeta ? (
              <div className="space-y-4">
                <div className="flex justify-center bg-[#fffdf9] border border-[var(--border-hairline)] rounded-lg p-3">
                  <img
                    src={`/api/v1/ucan/qr.svg?token=${encodeURIComponent(issuedToken)}`}
                    alt="Código QR del token ucan1 verificable offline"
                    className="w-52 h-52 object-contain"
                  />
                </div>
                <div className="text-xs text-[var(--ink-muted)] space-y-1 tabular-nums font-mono">
                  <div>Nonce: {issuedMeta.nnc} · {issuedMeta.bytes} bytes</div>
                  <div className="break-all">SHA-256: {issuedMeta.sha256.slice(0, 32)}…</div>
                </div>
                <textarea
                  readOnly
                  rows={4}
                  value={issuedToken}
                  className="nb-input w-full px-3 py-2 text-xs font-mono"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => copyText(issuedToken, 'Token ucan1 copiado.')}
                    className="nb-btn px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copiar token
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('verify')}
                    className="nb-btn nb-btn-soft px-3 py-1.5 text-xs cursor-pointer"
                  >
                    Ir a verificar
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-sm text-[var(--ink-muted)] leading-relaxed">
                Emite un token para generar al instante su versión compacta ucan1 y el código QR SVG listo para imprimir, compartir por radio/chat o escanear sin conexión.
              </p>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: VERIFY & REVOKE */}
      {tab === 'verify' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 surface-panel p-5 space-y-4">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Verificador criptográfico ucan1
            </h3>
            <textarea
              rows={4}
              value={verifyInput}
              onChange={(e) => setVerifyInput(e.target.value)}
              placeholder="Pega aquí un token ucan1.<payload>.<firma>..."
              className="nb-input w-full px-3 py-2 text-xs font-mono"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs space-y-1">
                <span className="text-[var(--ink-secondary)] font-medium">
                  Exigir capacidad (opcional)
                </span>
                <select
                  value={verifyReqCan}
                  onChange={(e) => setVerifyReqCan(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-xs"
                >
                  <option value="">Cualquiera válida</option>
                  {DOMAIN_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-end">
                <button
                  type="button"
                  onClick={handleVerify}
                  disabled={busy || !verifyInput.trim()}
                  className="nb-btn nb-btn-primary w-full px-4 py-2 text-sm cursor-pointer"
                >
                  Verificar firma y cadena
                </button>
              </div>
            </div>

            {verifyResult && (
              <div
                className={`rounded-lg border p-4 space-y-2 text-xs ${
                  verifyResult.valid
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-red-300 bg-red-50/70 text-red-900 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200'
                }`}
              >
                <div className="text-sm font-semibold">
                  {verifyResult.valid
                    ? 'Válido — firma Ed25519 y atenuación comprobadas'
                    : `Rechazado — ${verifyResult.error}`}
                </div>
                <div className="font-mono space-y-1 tabular-nums">
                  <div>
                    Profundidad: {verifyResult.chain_depth} · Tamaño: {verifyResult.token_bytes} B
                  </div>
                  {verifyResult.expires_at_ec && (
                    <div>Expira (UTC-5): {verifyResult.expires_at_ec}</div>
                  )}
                  {verifyResult.resolved_capabilities.map((c, idx) => (
                    <div key={`${c.with}-${idx}`}>
                      Capacidad: {c.can} sobre {c.with}
                    </div>
                  ))}
                  {verifyResult.phase2_isolated && (
                    <div className="font-sans font-semibold pt-1">
                      Caso protegido Fase 2: prohibido publicar en redir.page o feeds abiertos.
                    </div>
                  )}
                </div>
                {verifyResult.payload?.nnc && (
                  <div className="pt-2 flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={revokeReason}
                      onChange={(e) => setRevokeReason(e.target.value)}
                      placeholder="Motivo de revocación"
                      className="nb-input flex-1 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => handleRevoke(verifyResult.payload!.nnc)}
                      disabled={busy}
                      className="nb-btn px-3 py-1.5 text-xs cursor-pointer"
                    >
                      Revocar nonce
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 surface-panel p-5 space-y-3">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Lista de revocación offline (CRL)
            </h3>
            {revocations.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">
                Sin tokens revocados. Esta lista también se guarda localmente para consulta sin señal.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)] text-xs">
                {revocations.map((r) => (
                  <li key={r.nnc} className="py-2.5 space-y-0.5">
                    <div className="font-mono font-semibold text-[var(--ink-primary)]">{r.nnc}</div>
                    <div className="text-[var(--ink-secondary)]">{r.reason}</div>
                    <div className="text-[var(--ink-muted)] tabular-nums">
                      {r.actor_role} · {r.revoked_at.slice(0, 19).replace('T', ' ')} UTC
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: MESH SYNC */}
      {tab === 'mesh' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="surface-panel p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Exportar paquete mesh firmado
              </h3>
              <button
                type="button"
                onClick={handleExportBundle}
                disabled={busy}
                className="nb-btn nb-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Generar bundle
              </button>
            </div>
            <p className="text-xs text-[var(--ink-muted)]">
              Incluye hash SHA-256 y firma Ed25519 del nodo para intercambiar revocaciones y resúmenes por LAN, Wi-Fi Direct o archivos offline. Las etiquetas de Fase 2 se anonimizan antes de exportar.
            </p>
            <textarea
              readOnly
              rows={9}
              value={bundleJson}
              placeholder="Pulsa «Generar bundle» para crear un paquete ayudaec-mesh-bundle/v1."
              className="nb-input w-full px-3 py-2 text-xs font-mono"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!bundleJson}
                onClick={() => copyText(bundleJson, 'Paquete mesh copiado.')}
                className="nb-btn px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                Copiar JSON
              </button>
              <button
                type="button"
                disabled={!bundleJson}
                onClick={handleDownloadBundle}
                className="nb-btn px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Descargar .json
              </button>
            </div>
          </div>

          <div className="surface-panel p-5 space-y-4">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Importar y fusionar de otro nodo
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Verifica primero la firma Ed25519 del remitente y luego fusiona sin duplicados.
            </p>
            <textarea
              rows={9}
              value={importJson}
              onChange={(e) => setImportJson(e.target.value)}
              placeholder='Pega aquí un paquete {"format":"ayudaec-mesh-bundle/v1",...}'
              className="nb-input w-full px-3 py-2 text-xs font-mono"
            />
            <button
              type="button"
              disabled={busy || !importJson.trim()}
              onClick={handleImportBundle}
              className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer"
            >
              Validar firma e importar
            </button>

            {recentIssued.length > 0 && (
              <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2">
                <div className="text-xs font-semibold text-[var(--ink-secondary)]">
                  Últimos registros en este nodo ({recentIssued.length})
                </div>
                <ul className="space-y-1 text-xs text-[var(--ink-muted)] font-mono">
                  {recentIssued.slice(0, 5).map((s) => (
                    <li key={s.nnc} className="flex items-center justify-between gap-2">
                      <span className="truncate">{s.nnc} · {s.att[0]?.can}</span>
                      <span className="tabular-nums shrink-0">{s.token_bytes} B</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: REDIR.PAGE BRANDED DOMAIN & CUSTOM QR */}
      {tab === 'redir' && (
        <div className="space-y-6">
          <div className="surface-panel p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[var(--ink-primary)]">
                Estado de redir.page:{' '}
                {redirStatus?.mode === 'external_api'
                  ? 'API externa activa'
                  : 'Respaldo local offline (/r/ + QR SVG)'}
              </div>
              <p className="text-xs text-[var(--ink-muted)]">
                Dominio de marca:{' '}
                <strong className="text-[var(--ink-primary)]">
                  {redirStatus?.branded_domain || 'sin configurar (REDIR_BRANDED_DOMAIN)'}
                </strong>{' '}
                · Bloqueo estricto de Fase 2 activo.
              </p>
            </div>
            <div className="text-xs font-mono text-[var(--ink-secondary)]">
              CNAME → {redirStatus?.dns_cname_target || 'cname.redir.page'}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 surface-panel p-5 space-y-4">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Configurar dominio de marca
              </h3>
              <p className="text-xs text-[var(--ink-muted)] leading-relaxed">
                Apunta tu subdominio (ej. <code className="font-mono">qr.ayudaecuador.online</code>) mediante CNAME para imprimir enlaces cortos confiables. Solo para centros, lotes y fuentes públicas de Fase 1.
              </p>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Subdominio</span>
                <input
                  type="text"
                  value={domainInput}
                  onChange={(e) => setDomainInput(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-mono"
                />
              </label>
              <button
                type="button"
                onClick={handleBrandedDomain}
                disabled={busy}
                className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer"
              >
                Validar / registrar dominio
              </button>

              {domainResult && (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 text-xs space-y-1.5">
                  <div className="font-semibold text-[var(--ink-primary)]">Instrucción DNS</div>
                  <div className="font-mono text-[var(--ink-secondary)]">
                    {domainResult.dns_instructions.type} · Host: {domainResult.dns_instructions.host} →{' '}
                    {domainResult.dns_instructions.value}
                  </div>
                  <div className="text-[var(--ink-muted)]">{domainResult.dns_instructions.note}</div>
                </div>
              )}
            </div>

            <div className="lg:col-span-7 surface-panel p-5 space-y-4">
              <h3 className="text-base font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[var(--accent)]" />
                Enlace personalizable y QR (solo Fase 1)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="font-medium text-[var(--ink-secondary)]">Tipo público</span>
                  <select
                    value={linkKind}
                    onChange={(e) =>
                      handleKindChange(e.target.value as 'center' | 'donation_lot' | 'source_verification')
                    }
                    className="nb-input w-full px-3 py-2 text-sm"
                  >
                    <option value="center">Centro verificado (#centro-)</option>
                    <option value="donation_lot">Lote de donación (#lote-)</option>
                    <option value="source_verification">Verificación de fuente (#fuente-)</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-[var(--ink-secondary)]">Alias corto deseado</span>
                  <input
                    type="text"
                    value={linkSlug}
                    onChange={(e) => setLinkSlug(e.target.value)}
                    className="nb-input w-full px-3 py-2 text-sm font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-[var(--ink-secondary)]">Clave objetivo</span>
                  <input
                    type="text"
                    value={linkTargetKey}
                    onChange={(e) => setLinkTargetKey(e.target.value)}
                    className="nb-input w-full px-3 py-2 text-sm font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-[var(--ink-secondary)]">Ruta canónica</span>
                  <input
                    type="text"
                    value={linkPath}
                    onChange={(e) => setLinkPath(e.target.value)}
                    className="nb-input w-full px-3 py-2 text-sm font-mono"
                  />
                </label>
              </div>
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">Etiqueta visible</span>
                <input
                  type="text"
                  value={linkLabel}
                  onChange={(e) => setLinkLabel(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-[var(--ink-muted)]">
                  Personas desaparecidas y mascotas (Fase 2) se bloquean automáticamente.
                </span>
                <button
                  type="button"
                  onClick={handleCreateCustomLink}
                  disabled={busy}
                  className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer"
                >
                  Generar enlace y QR
                </button>
              </div>

              {createdLink && (
                <div className="pt-3 border-t border-[var(--border-hairline)] flex flex-col sm:flex-row gap-4 items-start">
                  <img
                    src={svgToDataUrl(createdLink.qr_svg)}
                    alt="Código QR del enlace corto Fase 1"
                    className="w-40 h-40 border border-[var(--border-hairline)] rounded-lg bg-[#fffdf9] p-1 shrink-0"
                  />
                  <div className="space-y-2 text-xs min-w-0 flex-1">
                    <div className="font-semibold text-[var(--ink-primary)]">
                      {createdLink.source === 'external_redir_page'
                        ? 'Enlace externo (redir.page) + respaldo local'
                        : 'Enlace local offline (/r/)'}
                    </div>
                    <div className="font-mono break-all text-[var(--accent-ink)]">
                      {createdLink.display_url}
                    </div>
                    <div className="font-mono break-all text-[var(--ink-muted)]">
                      Respaldo: {createdLink.internal_url}
                    </div>
                    <button
                      type="button"
                      onClick={() => copyText(createdLink.display_url, 'Enlace corto copiado.')}
                      className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copiar enlace
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
