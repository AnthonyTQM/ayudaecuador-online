import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  Layers,
  PackageCheck,
  Radio,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { curatorAuthHeaders } from '../lib/curatorSession';

type FedTab = 'topology' | 'deltas' | 'triage' | 'edge' | 'custody';

interface RbacRow {
  role: string;
  label: string;
  can_approve_identity: boolean;
  can_release_cargo: boolean;
  can_revoke: boolean;
  can_report_field: boolean;
  phase2_access: string;
  notes: string;
}

interface FailureModeRow {
  scenario: string;
  layer: string;
  detection: string;
  behavior: string;
}

interface SubnodeRow {
  node_id: string;
  label: string;
  layer: string;
  province: string;
  max_entry_processes: number;
  ram_budget_mb: number;
  connectivity_mode: string;
  revoked: boolean;
}

interface ResolutionRow {
  event_id: string;
  idempotency_key: string;
  entity_key: string;
  origin_layer: string;
  outcome: string;
  prev_effective_state: string | null;
  new_effective_state: string;
  reason: string;
  resolved_at: string;
}

interface CustodyLot {
  lot_id: string;
  qr_code_slug: string;
  cargo_summary: string;
  origin_center: string;
  destination_center: string;
  severity: string;
  current_status: string;
  receipts: Array<{
    seq: number;
    status: string;
    prev_hash: string;
    receipt_hash: string;
    actor_role: string;
    location_label: string;
    recorded_at_ec: string;
  }>;
}

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const BLUEPRINTS = [
  { name: 'schema_mariadb.sql', label: 'MariaDB 10.6 DDL (cPanel)' },
  { name: 'DeltaSyncController.php', label: 'Laravel / PHP 8.4 DeltaSyncController' },
  { name: 'env.subnode.example', label: '.env Subnodo cPanel (30 EP)' },
  { name: '11-arquitectura-federada-coe.md', label: 'Doc LEAN Arquitectura COE/OCHA' },
];

export function FederatedOpsHub({ actorRole }: { actorRole: TacticalRoleId }) {
  const [tab, setTab] = useState<FedTab>('topology');
  const [rbac, setRbac] = useState<RbacRow[]>([]);
  const [failureModes, setFailureModes] = useState<FailureModeRow[]>([]);
  const [subnodes, setSubnodes] = useState<SubnodeRow[]>([]);
  const [slaTable, setSlaTable] = useState<Record<string, { rank: number; label: string; sla_minutes: number; ttl_hours: number; dispatch_rule: string }>>({});
  const [resolutions, setResolutions] = useState<ResolutionRow[]>([]);
  const [lots, setLots] = useState<CustodyLot[]>([]);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Delta sync tester
  const [deltaLayer, setDeltaLayer] = useState<'cpanel_subnode' | 'python_bridge' | 'edge_radio' | 'main'>('python_bridge');
  const [deltaEntityType, setDeltaEntityType] = useState<'custody_lot' | 'identity' | 'center' | 'incident'>('custody_lot');
  const [deltaEntityId, setDeltaEntityId] = useState('LOT-TEST-01');
  const [deltaNextState, setDeltaNextState] = useState('delivered_verified');
  const [deltaIdemp, setDeltaIdemp] = useState('evt-demo-001');
  const [deltaHumanSigned, setDeltaHumanSigned] = useState(false);

  // Triage tester
  const [triageText, setTriageText] = useState('Puente colapsado en vía principal, camiones sin paso hacia hospital');
  const [triageResult, setTriageResult] = useState<{
    severity: string;
    label: string;
    sla_minutes: number;
    ttl_hours: number;
    dispatch_rule: string;
    matched_terms: string[];
  } | null>(null);

  // Radio / SMS / LoRa codec
  const [radioPrio, setRadioPrio] = useState('2');
  const [radioType, setRadioType] = useState('via');
  const [radioProv, setRadioProv] = useState('MN');
  const [radioNode, setRadioNode] = useState('manta1');
  const [radioSummary, setRadioSummary] = useState('Via San Vicente cerrada deslave paso alterno norte');
  const [encodedFrame, setEncodedFrame] = useState<{
    frame: string;
    bytes: number;
    fits_sms_160: boolean;
    fits_lora_220: boolean;
    seq: string;
    expires_at_ec: string;
  } | null>(null);
  const [decodeInput, setDecodeInput] = useState('');
  const [decodeResult, setDecodeResult] = useState<{
    valid: boolean;
    status: string;
    ack_frame: string;
    reason: string;
  } | null>(null);
  const [packProvince, setPackProvince] = useState('Manabí');
  const [packInfo, setPackInfo] = useState<{ count: number; payload_bytes: number; sha256: string } | null>(null);

  // Custody QR & blueprints
  const [cargoSummary, setCargoSummary] = useState('40 bidones de agua potable y kit de higiene');
  const [originCenter, setOriginCenter] = useState('Acopio Quito Cumandá');
  const [destCenter, setDestCenter] = useState('Centro operativo Manta');
  const [lastQrSvg, setLastQrSvg] = useState<string>('');
  const [selectedBlueprint, setSelectedBlueprint] = useState<string>('schema_mariadb.sql');
  const [blueprintText, setBlueprintText] = useState<string>('');

  const refresh = useCallback(async () => {
    try {
      const [topoRes, stateRes] = await Promise.all([
        fetch('/api/v1/federated/topology'),
        fetch('/api/v1/federated/state'),
      ]);
      if (topoRes.ok) {
        const t = await topoRes.json();
        setRbac(t.rbac_matrix || []);
        setFailureModes(t.failure_modes || []);
        setSlaTable(t.severity_sla_table || {});
        setSubnodes(t.subnodes || []);
      }
      if (stateRes.ok) {
        const s = await stateRes.json();
        setResolutions(s.resolution_log || []);
        setLots(s.custody_lots || []);
      }
    } catch {
      // keep previous state if offline
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const loadBlueprint = useCallback(async (name: string) => {
    setSelectedBlueprint(name);
    try {
      const res = await fetch(`/api/v1/federated/blueprints/${encodeURIComponent(name)}`);
      if (res.ok) setBlueprintText(await res.text());
    } catch {
      setNotice({ kind: 'err', text: 'No se pudo cargar el blueprint seleccionado.' });
    }
  }, []);

  const handleSyncDelta = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/federated/deltas/sync', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          events: [
            {
              event_id: `ev_${Date.now().toString(36)}`,
              idempotency_key: deltaIdemp.trim() || `evt-${Date.now()}`,
              origin_node_id: deltaLayer === 'python_bridge' ? 'bridge-a2a-01' : deltaLayer === 'cpanel_subnode' ? 'cpanel-manabi-01' : 'main-ec-01',
              origin_layer: deltaLayer,
              hlc: { wall_ms: Date.now(), logical: 1, node_id: deltaLayer },
              entity_type: deltaEntityType,
              entity_id: deltaEntityId,
              prev_state: 'in_transit',
              next_state: deltaNextState,
              actor_did: `did:key:role-${actorRole}`,
              actor_role: actorRole,
              human_signed: deltaHumanSigned,
              reason: 'Prueba operativa de contrato delta HLC',
              payload_hash: 'sha256-contrato',
            },
          ],
        }),
      });
      const data = await res.json();
      const outcome = data.results?.[0];
      setNotice({
        kind: outcome?.outcome === 'applied' ? 'ok' : 'err',
        text: `${outcome?.outcome || 'procesado'}: ${outcome?.reason || ''}`,
      });
      await refresh();
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleClassify = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/federated/triage/classify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: triageText }),
      });
      if (res.ok) setTriageResult(await res.json());
    } finally {
      setBusy(false);
    }
  };

  const handleEncode = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/federated/edge/encode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          priority: Number(radioPrio),
          type: radioType,
          province_code: radioProv,
          node_short: radioNode,
          ttl_minutes: 120,
          summary: radioSummary,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setEncodedFrame(data);
        setDecodeInput(data.frame);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDecode = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/v1/federated/edge/decode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frame: decodeInput }),
      });
      if (res.ok) setDecodeResult(await res.json());
    } finally {
      setBusy(false);
    }
  };

  const handleFetchPack = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/federated/edge-pack/${encodeURIComponent(packProvince)}`);
      const data = await res.json();
      if (res.ok) {
        setPackInfo({ count: data.count, payload_bytes: data.payload_bytes, sha256: data.sha256 });
        setNotice({ kind: 'ok', text: `Paquete offline ${data.province_filter}: ${data.count} centros (${data.payload_bytes} bytes).` });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLot = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/v1/federated/custody/create', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          cargo_summary: cargoSummary,
          origin_center: originCenter,
          destination_center: destCenter,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo abrir custodia.');
      setLastQrSvg(data.qr_svg);
      setNotice({ kind: 'ok', text: `Lote ${data.lot.lot_id} abierto con QR único y recibo génesis SHA-256.` });
      await refresh();
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceLot = async (lotId: string, nextStatus: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/v1/federated/custody/${encodeURIComponent(lotId)}/transition`, {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          next_status: nextStatus,
          location_label: nextStatus === 'delivered_verified' ? destCenter : originCenter,
          note: `Verificación física: ${nextStatus}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Transición rechazada.');
      setNotice({ kind: 'ok', text: `Lote ${lotId} → ${nextStatus} encadenado con firma HMAC.` });
      await refresh();
    } catch (err) {
      setNotice({ kind: 'err', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const nextForStatus = (st: string): string | null => {
    if (st === 'created') return 'packed';
    if (st === 'packed') return 'in_transit';
    if (st === 'in_transit') return 'arrived_center';
    if (st === 'arrived_center') return 'delivered_verified';
    return null;
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[var(--border-hairline)] pb-5 max-w-3xl space-y-2">
        <p className="text-xs font-medium text-[var(--accent)]">
          Estándares COE / OCHA · Conectividad degradada · Antifraude por diseño
        </p>
        <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ink-primary)]">
          Arquitectura federada (5 capas)
        </h2>
        <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
          Priorización por capa entre autoridad MAIN, subnodos semi-offline Laravel/PHP en cPanel (2 GB RAM / 30 Entry Processes), bridge Python A2A con cuarentena de autoridad humana, tramas compactas SMS/LoRa y custodia física por QR único.
        </p>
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

      <div role="tablist" aria-label="Capas de arquitectura federada" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
        {(
          [
            { id: 'topology', label: 'Topología y fallos', icon: Layers },
            { id: 'deltas', label: 'Sync delta HLC', icon: Activity },
            { id: 'triage', label: 'Triage P1–P5', icon: ShieldCheck },
            { id: 'edge', label: 'Radio / SMS / LoRa', icon: Radio },
            { id: 'custody', label: 'Custodia QR y blueprints', icon: PackageCheck },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => {
                setTab(item.id);
                if (item.id === 'custody' && !blueprintText) loadBlueprint('schema_mariadb.sql');
              }}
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

      {/* TAB 1: TOPOLOGY, SUBNODES, RBAC & FAILURE MODES */}
      {tab === 'topology' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {subnodes.map((n) => (
              <div key={n.node_id} className="surface-panel p-4 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink-primary)] text-sm">{n.label}</span>
                  <span className="font-mono text-[var(--accent-ink)]">{n.connectivity_mode}</span>
                </div>
                <div className="text-[var(--ink-muted)] font-mono tabular-nums">
                  {n.node_id} · {n.province} · Máx. {n.max_entry_processes} EP · {n.ram_budget_mb} MB RAM
                </div>
              </div>
            ))}
          </div>

          <div className="surface-panel p-5 space-y-3 overflow-x-auto">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Matriz RBAC de autoridad (6 roles)
            </h3>
            <table className="w-full text-left text-xs border-collapse min-w-[680px]">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[var(--ink-muted)]">
                  <th className="py-2 pr-3 font-medium">Rol</th>
                  <th className="py-2 pr-3 font-medium">Identidad</th>
                  <th className="py-2 pr-3 font-medium">Libera carga</th>
                  <th className="py-2 pr-3 font-medium">Revoca CRL</th>
                  <th className="py-2 pr-3 font-medium">Fase 2</th>
                  <th className="py-2 font-medium">Alcance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {rbac.map((r) => (
                  <tr key={r.role}>
                    <td className="py-2.5 pr-3 font-semibold text-[var(--ink-primary)]">{r.label}</td>
                    <td className="py-2.5 pr-3">{r.can_approve_identity ? 'Sí' : 'No'}</td>
                    <td className="py-2.5 pr-3">{r.can_release_cargo ? 'Sí' : 'No'}</td>
                    <td className="py-2.5 pr-3">{r.can_revoke ? 'Sí' : 'No'}</td>
                    <td className="py-2.5 pr-3 text-[var(--ink-secondary)]">{r.phase2_access}</td>
                    <td className="py-2.5 text-[var(--ink-muted)]">{r.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="surface-panel p-5 space-y-3 overflow-x-auto">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Modos de fallo y degradación elegante
            </h3>
            <table className="w-full text-left text-xs border-collapse min-w-[680px]">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[var(--ink-muted)]">
                  <th className="py-2 pr-3 font-medium">Escenario</th>
                  <th className="py-2 pr-3 font-medium">Capa</th>
                  <th className="py-2 pr-3 font-medium">Detección</th>
                  <th className="py-2 font-medium">Comportamiento exacto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {failureModes.map((f) => (
                  <tr key={f.scenario}>
                    <td className="py-2.5 pr-3 font-semibold text-[var(--ink-primary)]">{f.scenario}</td>
                    <td className="py-2.5 pr-3 text-[var(--ink-secondary)]">{f.layer}</td>
                    <td className="py-2.5 pr-3 text-[var(--ink-muted)]">{f.detection}</td>
                    <td className="py-2.5 text-[var(--ink-secondary)] leading-relaxed">{f.behavior}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: DELTA SYNC & CONFLICT RESOLVER */}
      {tab === 'deltas' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 surface-panel p-5 space-y-4 text-xs">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Probar contrato de sincronización delta
            </h3>
            <label className="block space-y-1">
              <span className="font-medium text-[var(--ink-secondary)]">Capa emisora</span>
              <select
                value={deltaLayer}
                onChange={(e) => setDeltaLayer(e.target.value as typeof deltaLayer)}
                className="nb-input w-full px-3 py-2 text-sm"
              >
                <option value="python_bridge">python_bridge (sin firma humana → cuarentena)</option>
                <option value="cpanel_subnode">cpanel_subnode (Laravel/PHP 8.4)</option>
                <option value="edge_radio">edge_radio (PWA / SMS / LoRa)</option>
                <option value="main">main (autoridad central)</option>
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-[var(--ink-secondary)]">Entidad</span>
                <select
                  value={deltaEntityType}
                  onChange={(e) => setDeltaEntityType(e.target.value as typeof deltaEntityType)}
                  className="nb-input w-full px-3 py-2 text-sm"
                >
                  <option value="custody_lot">custody_lot</option>
                  <option value="identity">identity</option>
                  <option value="center">center</option>
                  <option value="incident">incident</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-[var(--ink-secondary)]">ID</span>
                <input
                  value={deltaEntityId}
                  onChange={(e) => setDeltaEntityId(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-mono"
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="font-medium text-[var(--ink-secondary)]">Estado destino</span>
                <input
                  value={deltaNextState}
                  onChange={(e) => setDeltaNextState(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-[var(--ink-secondary)]">idempotency_key</span>
                <input
                  value={deltaIdemp}
                  onChange={(e) => setDeltaIdemp(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-mono"
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-[var(--ink-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={deltaHumanSigned}
                onChange={(e) => setDeltaHumanSigned(e.target.checked)}
              />
              <span>Incluye firma humana/autoridad verificada</span>
            </label>
            <button
              type="button"
              onClick={handleSyncDelta}
              disabled={busy}
              className="nb-btn nb-btn-primary w-full px-4 py-2 text-sm cursor-pointer"
            >
              Enviar lote delta al nodo MAIN
            </button>
          </div>

          <div className="lg:col-span-7 surface-panel p-5 space-y-3">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Registro inmutable de resolución de conflictos ({resolutions.length})
            </h3>
            {resolutions.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">
                Aún no se han procesado deltas en esta sesión. Prueba enviar un delta del bridge Python hacia una entrega crítica o repetir la misma idempotency_key.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)] text-xs">
                {resolutions.slice(0, 12).map((r, i) => (
                  <li key={`${r.idempotency_key}-${i}`} className="py-2.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[var(--ink-primary)]">
                        {r.entity_key} · {r.outcome}
                      </span>
                      <span className="text-[var(--ink-muted)] font-mono tabular-nums">{r.origin_layer}</span>
                    </div>
                    <div className="text-[var(--ink-secondary)]">{r.reason}</div>
                    <div className="text-[var(--ink-muted)] font-mono">
                      key={r.idempotency_key} · {r.prev_effective_state || '∅'} → {r.new_effective_state}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: TRIAGE P1-P5 */}
      {tab === 'triage' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 surface-panel p-5 space-y-4">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Clasificador determinista (sin costo de IA)
            </h3>
            <textarea
              rows={4}
              value={triageText}
              onChange={(e) => setTriageText(e.target.value)}
              className="nb-input w-full px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={handleClassify}
              disabled={busy}
              className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer"
            >
              Calcular severidad y SLA
            </button>
            {triageResult && (
              <div className="rounded-lg border border-[var(--accent)] bg-[var(--accent-soft)] p-4 text-xs text-[var(--accent-ink)] space-y-1">
                <div className="text-sm font-semibold">{triageResult.label}</div>
                <div className="tabular-nums font-mono">
                  SLA respuesta: {triageResult.sla_minutes} min · TTL frescura: {triageResult.ttl_hours} h
                </div>
                <div>{triageResult.dispatch_rule}</div>
              </div>
            )}
          </div>

          <div className="lg:col-span-7 surface-panel p-5 space-y-3">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Escala COE / OCHA y tiempos máximos de vida
            </h3>
            <ul className="divide-y divide-[var(--border-hairline)] text-xs">
              {Object.entries(slaTable).map(([k, v]) => (
                <li key={k} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[var(--ink-primary)]">{v.label}</div>
                    <div className="text-[var(--ink-muted)]">{v.dispatch_rule}</div>
                  </div>
                  <div className="font-mono tabular-nums text-[var(--ink-secondary)] shrink-0">
                    SLA {v.sla_minutes}m · TTL {v.ttl_hours}h
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* TAB 4: EDGE EXTREMO RADIO / SMS / LORA */}
      {tab === 'edge' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="surface-panel p-5 space-y-4 text-xs">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Codificador compacto AE1 (SMS ≤160 B / LoRa ≤220 B)
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <label className="space-y-1">
                <span>Prio</span>
                <select value={radioPrio} onChange={(e) => setRadioPrio(e.target.value)} className="nb-input w-full px-2 py-1.5">
                  {[1, 2, 3, 4, 5].map((p) => (
                    <option key={p} value={p}>P{p}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span>Tipo</span>
                <select value={radioType} onChange={(e) => setRadioType(e.target.value)} className="nb-input w-full px-2 py-1.5">
                  <option value="rescate">rescate</option>
                  <option value="via">via</option>
                  <option value="agua">agua</option>
                  <option value="refugio">refugio</option>
                  <option value="insumos">insumos</option>
                </select>
              </label>
              <label className="space-y-1">
                <span>Prov.</span>
                <input value={radioProv} onChange={(e) => setRadioProv(e.target.value)} className="nb-input w-full px-2 py-1.5 font-mono uppercase" maxLength={2} />
              </label>
              <label className="space-y-1">
                <span>Nodo</span>
                <input value={radioNode} onChange={(e) => setRadioNode(e.target.value)} className="nb-input w-full px-2 py-1.5 font-mono" maxLength={6} />
              </label>
            </div>
            <input
              value={radioSummary}
              onChange={(e) => setRadioSummary(e.target.value)}
              maxLength={60}
              className="nb-input w-full px-3 py-2 text-sm"
            />
            <button type="button" onClick={handleEncode} disabled={busy} className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer">
              Codificar trama firmada
            </button>
            {encodedFrame && (
              <div className="space-y-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 font-mono">
                <div className="break-all text-[var(--ink-primary)]">{encodedFrame.frame}</div>
                <div className="text-[var(--ink-muted)] tabular-nums">
                  {encodedFrame.bytes} bytes · SMS: {encodedFrame.fits_sms_160 ? 'Sí' : 'No'} · LoRa: {encodedFrame.fits_lora_220 ? 'Sí' : 'No'}
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2">
              <div className="font-semibold text-[var(--ink-primary)]">Índice offline recortado por provincia</div>
              <div className="flex gap-2">
                <input value={packProvince} onChange={(e) => setPackProvince(e.target.value)} className="nb-input flex-1 px-3 py-1.5 text-sm" />
                <button type="button" onClick={handleFetchPack} disabled={busy} className="nb-btn px-3 py-1.5 text-xs cursor-pointer">
                  Calcular pack
                </button>
              </div>
              {packInfo && (
                <div className="font-mono text-[var(--ink-muted)] tabular-nums">
                  {packInfo.count} centros · {packInfo.payload_bytes} B · SHA-256 {packInfo.sha256.slice(0, 16)}…
                </div>
              )}
            </div>
          </div>

          <div className="surface-panel p-5 space-y-4 text-xs">
            <h3 className="text-base font-semibold text-[var(--ink-primary)]">
              Receptor / validador de tramas y emisor ACK
            </h3>
            <textarea
              rows={4}
              value={decodeInput}
              onChange={(e) => setDecodeInput(e.target.value)}
              placeholder="AE1|2|V|MN|manta1|..."
              className="nb-input w-full px-3 py-2 font-mono text-xs"
            />
            <button type="button" onClick={handleDecode} disabled={busy || !decodeInput.trim()} className="nb-btn nb-btn-primary px-4 py-2 text-sm cursor-pointer">
              Validar trama y emitir ACK
            </button>
            {decodeResult && (
              <div
                className={`rounded-lg border p-3 space-y-1.5 ${
                  decodeResult.valid
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-ink)]'
                    : 'border-red-300 bg-red-50/70 text-red-900 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200'
                }`}
              >
                <div className="font-semibold">Estado: {decodeResult.status}</div>
                <div>{decodeResult.reason}</div>
                <div className="font-mono pt-1">Respuesta ACK: {decodeResult.ack_frame}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: CUSTODY QR & COPYABLE BLUEPRINTS */}
      {tab === 'custody' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 surface-panel p-5 space-y-3 text-xs">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Abrir lote con QR único de custodia
              </h3>
              <input value={cargoSummary} onChange={(e) => setCargoSummary(e.target.value)} className="nb-input w-full px-3 py-2 text-sm" placeholder="Resumen de carga" />
              <input value={originCenter} onChange={(e) => setOriginCenter(e.target.value)} className="nb-input w-full px-3 py-2 text-sm" placeholder="Centro origen" />
              <input value={destCenter} onChange={(e) => setDestCenter(e.target.value)} className="nb-input w-full px-3 py-2 text-sm" placeholder="Centro destino" />
              <button type="button" onClick={handleCreateLot} disabled={busy} className="nb-btn nb-btn-primary w-full px-4 py-2 text-sm cursor-pointer">
                Emitir QR y recibo génesis
              </button>
              {lastQrSvg && (
                <div className="flex justify-center pt-2">
                  <img
                    src={svgToDataUrl(lastQrSvg)}
                    alt="Código QR de custodia de lote"
                    className="w-40 h-40 rounded-lg border border-[var(--border-hairline)] bg-[#fffdf9] p-1"
                  />
                </div>
              )}
            </div>

            <div className="lg:col-span-7 surface-panel p-5 space-y-3">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                Cadenas de custodia activas ({lots.length})
              </h3>
              {lots.length === 0 ? (
                <p className="text-xs text-[var(--ink-muted)]">
                  Abre un lote para iniciar la cadena de hashes SHA-256 + HMAC (sin teléfonos ni datos personales).
                </p>
              ) : (
                <div className="space-y-4">
                  {lots.map((lot) => {
                    const next = nextForStatus(lot.current_status);
                    return (
                      <div key={lot.lot_id} className="border border-[var(--border-hairline)] rounded-lg p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-[var(--ink-primary)]">
                            {lot.lot_id} · {lot.current_status}
                          </span>
                          {next && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleAdvanceLot(lot.lot_id, next)}
                              className="nb-btn nb-btn-soft px-3 py-1 text-xs cursor-pointer"
                            >
                              Avanzar → {next}
                            </button>
                          )}
                        </div>
                        <div className="text-[var(--ink-secondary)]">{lot.cargo_summary}</div>
                        <div className="text-[var(--ink-muted)] font-mono tabular-nums">
                          {lot.receipts.length} recibos · último hash {lot.receipts[lot.receipts.length - 1]?.receipt_hash.slice(0, 16)}…
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="surface-panel p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[var(--ink-primary)] flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-[var(--accent)]" />
                Entregables copiables para cPanel Laravel / MariaDB 10.6
              </h3>
              <div className="flex flex-wrap gap-2">
                {BLUEPRINTS.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    onClick={() => loadBlueprint(b.name)}
                    className={`px-3 py-1.5 text-xs rounded-md border cursor-pointer ${
                      selectedBlueprint === b.name
                        ? 'border-[var(--accent)] bg-[var(--accent-soft-strong)] text-[var(--accent-ink)]'
                        : 'border-[var(--border-hairline)] text-[var(--ink-secondary)]'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>
            <pre className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-4 text-xs font-mono overflow-x-auto max-h-[340px]">
              {blueprintText || 'Selecciona un blueprint para inspeccionar y copiar.'}
            </pre>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!blueprintText}
                onClick={async () => {
                  await navigator.clipboard.writeText(blueprintText);
                  setNotice({ kind: 'ok', text: `${selectedBlueprint} copiado al portapapeles.` });
                }}
                className="nb-btn px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                Copiar archivo
              </button>
              <a
                href={`/api/v1/federated/blueprints/${encodeURIComponent(selectedBlueprint)}`}
                download={selectedBlueprint}
                className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Descargar
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
