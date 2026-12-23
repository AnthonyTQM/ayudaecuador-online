import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Ban,
  Bot,
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { curatorAuthHeaders } from '../lib/curatorSession';

type PaquidermusRole = 'reader' | 'contributor' | 'verifier' | 'admin';

interface PaquidermusApp {
  id: string;
  name: string;
  organization: string;
  namespace: string;
  role: PaquidermusRole;
  scopes: string[];
  token_prefix: string;
  status: 'active' | 'revoked';
  created_by_role: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  request_count: number;
  notes: string;
}

interface A2ARules {
  version: string;
  protocol: string;
  mandatory_invariants: string[];
  accepted_categories: string[];
  blocked_categories: string[];
  authentication: { header: string; required_scope: string; manage_tokens_ui: string };
}

interface A2AReport {
  id: string;
  folio: string;
  app_name: string;
  category: string;
  title: string;
  province: string;
  city: string;
  needs_verification: boolean;
  authenticated_by_token: boolean;
  content_sha256: string;
  source_uri: string;
  status: string;
  received_at: string;
}

const ROLE_LABELS: Record<PaquidermusRole, string> = {
  reader: 'Lector (solo lectura)',
  contributor: 'Colaborador (leer + reportar + A2A)',
  verifier: 'Verificador (leer + revisar fuentes)',
  admin: 'Administrador de espacio',
};

const ALL_SCOPES = [
  'read:centers',
  'read:lnd',
  'read:timeline',
  'write:reports',
  'write:extract',
  'a2a:research',
  'verify:sources',
];

export function PaquidermusAppManager({ actorRole }: { actorRole: string }) {
  const canManage = actorRole === 'super_admin' || actorRole === 'coordinator';

  const [apps, setApps] = useState<PaquidermusApp[]>([]);
  const [mcpUrl, setMcpUrl] = useState('https://index.ayudaecuador.online/mcp/ayudaecuador');
  const [defaultScopes, setDefaultScopes] = useState<Record<PaquidermusRole, string[]>>({
    reader: ['read:centers', 'read:lnd', 'read:timeline'],
    contributor: ['read:centers', 'read:lnd', 'read:timeline', 'write:reports', 'write:extract', 'a2a:research'],
    verifier: ['read:centers', 'read:lnd', 'read:timeline', 'write:reports', 'verify:sources', 'a2a:research'],
    admin: ALL_SCOPES,
  });

  const [rules, setRules] = useState<A2ARules | null>(null);
  const [reports, setReports] = useState<A2AReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Registration form
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [namespace, setNamespace] = useState('ayudaecuador');
  const [role, setRole] = useState<PaquidermusRole>('contributor');
  const [scopes, setScopes] = useState<string[]>(defaultScopes.contributor);
  const [expiryDays, setExpiryDays] = useState(90);
  const [notes, setNotes] = useState('');
  const [revealedToken, setRevealedToken] = useState<{ appName: string; token: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // A2A test report
  const [testTitle, setTestTitle] = useState('');
  const [testSummary, setTestSummary] = useState('');
  const [testSourceUri, setTestSourceUri] = useState('');
  const [testProvince, setTestProvince] = useState('Manabí');
  const [testCity, setTestCity] = useState('');
  const [testCategory, setTestCategory] = useState('acopio');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [appsRes, rulesRes, repRes] = await Promise.all([
        fetch('/api/v1/paquidermus/apps'),
        fetch('/api/v1/a2a/rules.json'),
        fetch('/api/v1/a2a/reports'),
      ]);
      if (appsRes.ok) {
        const d = await appsRes.json();
        setApps(d.apps || []);
        if (d.mcp_url) setMcpUrl(d.mcp_url);
        if (d.role_default_scopes) setDefaultScopes(d.role_default_scopes);
      }
      if (rulesRes.ok) setRules(await rulesRes.json());
      if (repRes.ok) {
        const d = await repRes.json();
        setReports(d.reports || []);
      }
    } catch {
      setError('No se pudo cargar el estado de Paquidermus y A2A.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function handleRoleChange(next: PaquidermusRole) {
    setRole(next);
    setScopes(defaultScopes[next] || ALL_SCOPES);
  }

  function toggleScope(scope: string) {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  }

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setFeedback('Copia manual requerida: el navegador bloqueó el portapapeles.');
    }
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    const res = await fetch('/api/v1/paquidermus/apps', {
      method: 'POST',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name,
        organization,
        namespace,
        role,
        scopes,
        expiry_days: expiryDays,
        notes,
      }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(d.error || 'No se pudo registrar la app.');
      return;
    }
    setRevealedToken({ appName: d.app.name, token: d.plaintext_token });
    setName('');
    setOrganization('');
    setNotes('');
    setFeedback('App registrada. Guarda el token mostrado abajo: no se volverá a exhibir.');
    await loadAll();
  }

  async function handleRotate(id: string) {
    setError(null);
    const res = await fetch(`/api/v1/paquidermus/apps/${id}/rotate`, {
      method: 'POST',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(d.error || 'No se pudo rotar el token.');
      return;
    }
    setRevealedToken({ appName: d.app.name, token: d.plaintext_token });
    setFeedback('Token rotado; el anterior quedó invalidado inmediatamente.');
    await loadAll();
  }

  async function handleRevoke(id: string) {
    setError(null);
    const res = await fetch(`/api/v1/paquidermus/apps/${id}/revoke`, {
      method: 'POST',
      headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(d.error || 'No se pudo revocar la app.');
      return;
    }
    setFeedback(`App "${d.app.name}" revocada.`);
    await loadAll();
  }

  async function handleSubmitA2A(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (revealedToken?.token) {
      headers.Authorization = `Bearer ${revealedToken.token}`;
    }
    const res = await fetch('/api/v1/a2a/reports', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        category: testCategory,
        title: testTitle,
        summary: testSummary,
        province: testProvince,
        city: testCity,
        source_uri: testSourceUri,
        published_at_utc5: new Date().toISOString(),
        confidence: 'media',
      }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(d.error || 'El envío A2A fue rechazado por las reglas de validación.');
      return;
    }
    setTestTitle('');
    setTestSummary('');
    setTestSourceUri('');
    setTestCity('');
    setFeedback(`Reporte ${d.report.folio} recibido en cuarentena A2A con SHA-256.`);
    await loadAll();
  }

  const mcpSnippet = revealedToken
    ? JSON.stringify(
        {
          mcpServers: {
            paquidermus: {
              url: mcpUrl,
              headers: { Authorization: `Bearer ${revealedToken.token}` },
            },
          },
        },
        null,
        2
      )
    : '';

  return (
    <section className="space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-4 space-y-1">
        <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
          Gestor de Apps Paquidermus y Protocolo A2A
        </h2>
        <p className="text-sm text-[var(--ink-secondary)] max-w-3xl">
          Registra aplicaciones, clientes de trabajo o agentes de investigación desde aquí sin usar consola. Los tokens se muestran una sola vez y en servidor solo se guarda su hash SHA-256.
        </p>
      </div>

      {!canManage && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-sm text-amber-800 dark:text-amber-200">
          Estás en modo <strong>{actorRole}</strong>. Para crear, rotar o revocar apps y tokens activa arriba una credencial de <strong>Coordinador</strong> o <strong>Super Admin</strong>.
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm text-emerald-800 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      {revealedToken && (
        <div className="rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--accent-ink)] inline-flex items-center gap-2">
              <KeyRound className="w-4 h-4" />
              Token emitido una sola vez para {revealedToken.appName}
            </h3>
            <button
              type="button"
              onClick={() => setRevealedToken(null)}
              className="text-xs font-medium text-[var(--accent-ink)] underline cursor-pointer"
            >
              Ya lo guardé, ocultar
            </button>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <code className="flex-1 rounded-lg bg-[var(--surface-canvas)] border border-[var(--border-hairline)] px-3 py-2 text-xs font-mono break-all text-[var(--ink-primary)]">
              {revealedToken.token}
            </code>
            <button
              type="button"
              onClick={() => copyText('tok', revealedToken.token)}
              className="min-h-[40px] px-4 rounded-lg bg-[var(--accent)] text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              {copiedId === 'tok' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === 'tok' ? 'Copiado' : 'Copiar token'}
            </button>
          </div>
          <details className="text-xs">
            <summary className="cursor-pointer font-medium text-[var(--accent-ink)] inline-flex items-center gap-1">
              <Terminal className="w-3.5 h-3.5" /> Ver configuración JSON MCP lista para pegar
            </summary>
            <div className="mt-2 relative">
              <pre className="rounded-lg bg-[var(--surface-canvas)] border border-[var(--border-hairline)] p-3 overflow-x-auto text-[11px] font-mono text-[var(--ink-primary)]">
                {mcpSnippet}
              </pre>
              <button
                type="button"
                onClick={() => copyText('mcp', mcpSnippet)}
                className="mt-2 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs font-medium text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer"
              >
                {copiedId === 'mcp' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                Copiar JSON
              </button>
            </div>
          </details>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Register Form */}
        <form
          onSubmit={handleRegister}
          className="xl:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-3.5 h-fit"
        >
          <h3 className="text-base font-semibold text-[var(--ink-primary)] inline-flex items-center gap-2">
            <Plus className="w-4 h-4 text-[var(--accent)]" />
            Registrar nueva App / Agente
          </h3>

          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--ink-secondary)]">Nombre de la App o Bot</label>
            <input
              required
              minLength={3}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej. Instatic Home Reader, Monitor Vial Manta..."
              className="w-full min-h-[42px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--ink-secondary)]">Organización</label>
              <input
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="Ej. GAD / ONG / Medio"
                className="w-full min-h-[42px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--ink-secondary)]">Espacio (namespace)</label>
              <input
                value={namespace}
                onChange={(e) => setNamespace(e.target.value)}
                placeholder="ayudaecuador"
                className="w-full min-h-[42px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm font-mono text-[var(--ink-primary)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--ink-secondary)]">Rol</label>
              <select
                value={role}
                onChange={(e) => handleRoleChange(e.target.value as PaquidermusRole)}
                className="w-full min-h-[42px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
              >
                {Object.entries(ROLE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--ink-secondary)]">Vigencia (días)</label>
              <input
                type="number"
                min={7}
                max={365}
                value={expiryDays}
                onChange={(e) => setExpiryDays(Number(e.target.value))}
                className="w-full min-h-[42px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm tabular-nums text-[var(--ink-primary)]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[var(--ink-secondary)]">Permisos (scopes)</span>
            <div className="grid grid-cols-2 gap-1.5">
              {ALL_SCOPES.map((s) => (
                <label
                  key={s}
                  className="flex items-center gap-2 text-xs font-mono text-[var(--ink-primary)] cursor-pointer py-1"
                >
                  <input
                    type="checkbox"
                    checked={scopes.includes(s)}
                    onChange={() => toggleScope(s)}
                    className="accent-[var(--accent)]"
                  />
                  {s}
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-[var(--ink-secondary)]">Notas (opcional)</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Propósito del espacio o servidor donde corre"
              className="w-full min-h-[42px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
          </div>

          <button
            type="submit"
            disabled={!canManage}
            className="w-full min-h-[44px] rounded-lg bg-[var(--accent)] text-white text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            Registrar app y generar token
          </button>
        </form>

        {/* Apps List */}
        <div className="xl:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Apps registradas ({apps.length})
            </h3>
            <button
              type="button"
              onClick={loadAll}
              className="text-xs font-medium text-[var(--accent)] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Actualizar
            </button>
          </div>

          {loading ? (
            <p className="text-sm text-[var(--ink-secondary)] py-6 text-center">Cargando apps...</p>
          ) : apps.length === 0 ? (
            <p className="text-sm text-[var(--ink-secondary)] py-8 text-center border border-dashed border-[var(--border-hairline)] rounded-lg">
              Aún no hay apps registradas. Crea la primera para emitir un token `pq_aec_live_...` con rol y espacio propio.
            </p>
          ) : (
            <div className="space-y-3">
              {apps.map((app) => (
                <div
                  key={app.id}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[var(--ink-primary)]">{app.name}</p>
                      <p className="text-xs text-[var(--ink-secondary)]">
                        {app.organization} · espacio <code className="font-mono">{app.namespace}</code> · rol <strong>{app.role}</strong>
                      </p>
                    </div>
                    <span
                      className={`text-xs font-semibold ${
                        app.status === 'active'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {app.status === 'active' ? 'Activa' : 'Revocada'}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[var(--ink-muted)] tabular-nums">
                    <span>Prefijo: {app.token_prefix}</span>
                    <span>Peticiones: {app.request_count}</span>
                    <span>Expira: {app.expires_at.slice(0, 10)}</span>
                    <span>Último uso: {app.last_used_at ? app.last_used_at.slice(0, 16).replace('T', ' ') : 'Sin uso'}</span>
                  </div>

                  <p className="text-[11px] font-mono text-[var(--ink-secondary)]">
                    Scopes: {app.scopes.join(', ')}
                  </p>

                  {canManage && app.status === 'active' && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleRotate(app.id)}
                        className="min-h-[36px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs font-medium text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--surface-subtle)]"
                      >
                        <RefreshCw className="w-3.5 h-3.5" /> Rotar token
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRevoke(app.id)}
                        className="min-h-[36px] px-3 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs font-medium text-rose-700 dark:text-rose-300 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" /> Revocar
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* A2A Rules & Verifiable Quarantine Console */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 pt-2">
        <div className="xl:col-span-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-[var(--ink-primary)] inline-flex items-center gap-2">
              <Bot className="w-4 h-4 text-[var(--accent)]" />
              Reglas para agentes A2A en tiempo real
            </h3>
            <div className="flex gap-3 text-xs">
              <a href="/.well-known/agent.json" target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">
                agent.json
              </a>
              <a href="/api/v1/a2a/rules.json" target="_blank" rel="noreferrer" className="text-[var(--accent)] hover:underline">
                rules.json
              </a>
            </div>
          </div>

          <ul className="space-y-2 text-sm text-[var(--ink-secondary)]">
            {(rules?.mandatory_invariants || []).map((inv, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                <span>{inv}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="xl:col-span-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-4">
          <h3 className="text-base font-semibold text-[var(--ink-primary)]">
            Probar envío verificable A2A (cuarentena humana)
          </h3>
          <form onSubmit={handleSubmitA2A} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={testCategory}
                onChange={(e) => setTestCategory(e.target.value)}
                className="min-h-[40px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
              >
                <option value="acopio">Acopio</option>
                <option value="albergue">Albergue</option>
                <option value="necesidad">Necesidad</option>
                <option value="alerta">Alerta</option>
                <option value="via">Vía</option>
                <option value="organizacion">Organización</option>
              </select>
              <input
                value={testProvince}
                onChange={(e) => setTestProvince(e.target.value)}
                placeholder="Provincia"
                className="min-h-[40px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
              />
              <input
                value={testCity}
                onChange={(e) => setTestCity(e.target.value)}
                placeholder="Ciudad (vacío = verificar)"
                className="min-h-[40px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
              />
            </div>
            <input
              required
              value={testTitle}
              onChange={(e) => setTestTitle(e.target.value)}
              placeholder="Título del hallazgo verificable"
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
            <textarea
              required
              rows={2}
              value={testSummary}
              onChange={(e) => setTestSummary(e.target.value)}
              placeholder="Resumen fiel a la fuente (las cuentas bancarias o cédulas se omiten automáticamente)"
              className="w-full p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
            <input
              required
              type="url"
              value={testSourceUri}
              onChange={(e) => setTestSourceUri(e.target.value)}
              placeholder="https://fuente-oficial-o-publicacion.example/..."
              className="w-full min-h-[40px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
            />
            <button
              type="submit"
              className="min-h-[42px] px-4 rounded-lg bg-[var(--surface-elevated)] border border-[var(--border-hairline)] text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              Enviar a cuarentena A2A
            </button>
          </form>

          {reports.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
              <p className="text-xs font-medium text-[var(--ink-muted)]">
                Últimos reportes recibidos ({reports.length})
              </p>
              {reports.slice(0, 5).map((r) => (
                <div key={r.id} className="text-xs rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2.5 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-[var(--ink-primary)]">{r.folio} · {r.title}</strong>
                    <span className="font-mono text-[10px] text-[var(--ink-muted)]">{r.status}</span>
                  </div>
                  <p className="text-[var(--ink-secondary)]">
                    {r.province} / {r.city} · SHA-256: <code className="font-mono">{r.content_sha256.slice(0, 16)}…</code> · {r.authenticated_by_token ? 'Firmado con token' : 'Sin token'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
