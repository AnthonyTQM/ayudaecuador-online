import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  GitBranch,
  Link2,
  Network,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { CuratorTokenBar } from './CuratorTokenBar';
import { curatorAuthHeaders } from '../lib/curatorSession';

type OntologyFlow = 'centros' | 'necesidades' | 'vias_alertas';
type OntologySeverity =
  | 'P1_vida_rescate'
  | 'P2_puentes_vias'
  | 'P3_agua_salud'
  | 'P4_refugio'
  | 'P5_insumos';
type OntologyExtraField = 'none' | 'new_address' | 'alternate_route' | 'note';
type OntologyRelation = 'conecta_a' | 'abastece_a' | 'afecta_a' | 'depende_de' | 'ubicado_en';

interface OntologyStateDef {
  id: string;
  label: string;
  tone: 'normal' | 'warning' | 'critical' | 'terminal';
  is_terminal?: boolean;
}

interface OntologyActionDef {
  id: string;
  label: string;
  to_state: string;
  required_field?: OntologyExtraField;
  required_field_placeholder?: string;
  requires_double_confirm?: boolean;
  impact_check?: boolean;
  priority_order?: number;
}

interface OntologyEntityTypeDef {
  id: string;
  label: string;
  flow: OntologyFlow;
  default_ttl_hours: number;
  default_severity: OntologySeverity;
  initial_state: string;
  is_builtin: boolean;
  description: string;
  lifecycle_state?: 'idea' | 'candidate' | 'published' | 'retired';
  states: OntologyStateDef[];
  actions: OntologyActionDef[];
  updated_at: string;
}

interface OntologyEdge {
  id: string;
  from_code: string;
  to_code: string;
  relation: OntologyRelation;
  source: 'curador' | 'auto_regla' | 'atlas' | 'ontology_mcp';
  verified_by_human: boolean;
  data_verification?: 'verified' | 'weak' | 'rejected' | 'unchecked';
  match_rate?: number | null;
  note: string | null;
  created_at: string;
}

interface ImpactPreviewItem {
  code: string;
  title: string;
  category: string;
  province: string;
  city: string;
  current_state: string;
  relation: OntologyRelation;
  depth: number;
}

interface ImpactPreviewResult {
  item_code: string;
  target_state: string;
  severity: OntologySeverity;
  requires_double_confirm: boolean;
  confirm_reason: string | null;
  affected_items: ImpactPreviewItem[];
  recommended_field: OntologyExtraField;
  recommended_placeholder: string | null;
}

interface ConnectorsStatus {
  auto_ontology_mcp: {
    configured: boolean;
    has_token: boolean;
    endpoint_preview: string | null;
    mode: string;
    allowed_tools: string[];
  };
  atlas: {
    configured: boolean;
    has_api_key: boolean;
    endpoint_preview: string | null;
    mode: string;
    fase2_excluded: boolean;
  };
}

interface LiteIntakeItem {
  id: string;
  code: string;
  title: string;
  category: string;
  province: string;
  operational_status: string;
}

type HubTab = 'types' | 'graph' | 'atlas' | 'connectors';

const FLOW_LABELS: Record<OntologyFlow, string> = {
  centros: 'Centros operativos',
  necesidades: 'Necesidades urgentes',
  vias_alertas: 'Vías y alertas',
};

const SEVERITY_LABELS: Record<OntologySeverity, string> = {
  P1_vida_rescate: 'P1 · Vida / rescate',
  P2_puentes_vias: 'P2 · Puentes / vías',
  P3_agua_salud: 'P3 · Agua / salud',
  P4_refugio: 'P4 · Refugio',
  P5_insumos: 'P5 · Insumos',
};

const RELATION_LABELS: Record<OntologyRelation, string> = {
  conecta_a: 'conecta a',
  abastece_a: 'abastece a',
  afecta_a: 'afecta a',
  depende_de: 'depende de',
  ubicado_en: 'ubicado en',
};

const EXTRA_FIELD_LABELS: Record<OntologyExtraField, string> = {
  none: 'Ninguno',
  new_address: 'Nueva dirección / sede',
  alternate_route: 'Ruta alterna / restricción',
  note: 'Nota / evidencia',
};

function slugifyId(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32);
}

interface DraftActionRow {
  label: string;
  to_state: string;
  required_field: OntologyExtraField;
  requires_double_confirm: boolean;
  impact_check: boolean;
}

export function OntologyAtlasHub({ actorRole }: { actorRole: string }) {
  const [sessionRole, setSessionRole] = useState('public');
  const isAdmin = ['super_admin', 'coordinator'].includes(actorRole) || ['super_admin', 'coordinator'].includes(sessionRole);
  const canCurate = ['super_admin', 'coordinator', 'official_media', 'field_reporter'].includes(actorRole)
    || ['super_admin', 'coordinator', 'official_media', 'field_reporter'].includes(sessionRole);

  const [tab, setTab] = useState<HubTab>('types');
  const [types, setTypes] = useState<OntologyEntityTypeDef[]>([]);
  const [candidateTypes, setCandidateTypes] = useState<OntologyEntityTypeDef[] | null>(null);
  const [edges, setEdges] = useState<OntologyEdge[]>([]);
  const [relations, setRelations] = useState<OntologyRelation[]>([
    'conecta_a',
    'abastece_a',
    'afecta_a',
    'depende_de',
    'ubicado_en',
  ]);
  const [connectors, setConnectors] = useState<ConnectorsStatus | null>(null);
  const [intakeItems, setIntakeItems] = useState<LiteIntakeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Create / edit custom type form
  const [typeId, setTypeId] = useState('');
  const [typeLabel, setTypeLabel] = useState('');
  const [typeFlow, setTypeFlow] = useState<OntologyFlow>('vias_alertas');
  const [typeTtl, setTypeTtl] = useState('6');
  const [typeSeverity, setTypeSeverity] = useState<OntologySeverity>('P2_puentes_vias');
  const [typeDesc, setTypeDesc] = useState('');
  const [statesText, setStatesText] = useState('operativo, danado, intransitable, en_evaluacion');
  const [draftActions, setDraftActions] = useState<DraftActionRow[]>([
    { label: 'Operativo', to_state: 'operativo', required_field: 'none', requires_double_confirm: false, impact_check: true },
    { label: 'Dañado', to_state: 'danado', required_field: 'note', requires_double_confirm: false, impact_check: true },
    { label: 'Intransitable', to_state: 'intransitable', required_field: 'alternate_route', requires_double_confirm: true, impact_check: true },
  ]);
  const [savingType, setSavingType] = useState(false);

  // Graph edge builder & impact preview
  const [edgeFrom, setEdgeFrom] = useState('');
  const [edgeTo, setEdgeTo] = useState('');
  const [edgeRelation, setEdgeRelation] = useState<OntologyRelation>('conecta_a');
  const [edgeNote, setEdgeNote] = useState('');
  const [previewItemId, setPreviewItemId] = useState('');
  const [previewTargetState, setPreviewTargetState] = useState('');
  const [previewResult, setPreviewResult] = useState<ImpactPreviewResult | null>(null);
  const [runningPreview, setRunningPreview] = useState(false);

  // External connectors (auto-ontology-mcp & Atlas)
  const [mcpTool, setMcpTool] = useState('search_terms');
  const [mcpQuery, setMcpQuery] = useState('via');
  const [mcpOutput, setMcpOutput] = useState<{
    source: string;
    note: string;
    result: unknown;
  } | null>(null);
  const [runningMcp, setRunningMcp] = useState(false);
  const [atlasOutput, setAtlasOutput] = useState<{
    ok: boolean;
    source: string;
    exported_nodes: number;
    exported_edges: number;
    note: string;
    upstream_status: number | null;
  } | null>(null);
  const [syncingAtlas, setSyncingAtlas] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [atlasType, setAtlasType] = useState('Centro');
  const [atlasObjects, setAtlasObjects] = useState<Array<{ code: string; title: string; province: string; city: string; status?: string }>>([]);
  const [atlasFilter, setAtlasFilter] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [schemaRes, intakeRes] = await Promise.all([
        fetch('/api/v1/ontology/schema'),
        fetch('/api/v1/intake', { headers: curatorAuthHeaders() }),
      ]);
      if (schemaRes.ok) {
        const s = await schemaRes.json();
        setTypes(s.types || []);
        setCandidateTypes(Array.isArray(s.candidate_types) ? s.candidate_types : null);
        setEdges(s.edges || []);
        if (Array.isArray(s.relations) && s.relations.length > 0) setRelations(s.relations);
        if (s.connectors) setConnectors(s.connectors);
      } else {
        setError('No se pudo cargar el esquema de ontología.');
      }
      if (intakeRes.ok) {
        const d = await intakeRes.json();
        const lite: LiteIntakeItem[] = (d.items || []).map((it: LiteIntakeItem) => ({
          id: it.id,
          code: it.code,
          title: it.title,
          category: it.category,
          province: it.province,
          operational_status: it.operational_status,
        }));
        setIntakeItems(lite);
        if (!edgeFrom && lite[0]) setEdgeFrom(lite[0].code);
        if (!edgeTo && lite[1]) setEdgeTo(lite[1].code);
        if (!previewItemId && lite[0]) setPreviewItemId(lite[0].id);
      }
    } catch {
      setError('Sin conexión con el servidor para consultar ontología.');
    } finally {
      setLoading(false);
    }
  }, [edgeFrom, edgeTo, previewItemId, sessionRole]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const parsedStatesPreview = useMemo(() => {
    return statesText
      .split(',')
      .map((raw) => raw.trim())
      .filter(Boolean)
      .map((label) => ({
        id: slugifyId(label),
        label: label.slice(0, 40),
      }))
      .filter((s) => s.id.length > 0);
  }, [statesText]);

  const previewItem = useMemo(
    () => intakeItems.find((i) => i.id === previewItemId) || null,
    [intakeItems, previewItemId]
  );
  const previewTypeDef = useMemo(
    () => types.find((t) => t.id === previewItem?.category) || types[0] || null,
    [types, previewItem]
  );

  useEffect(() => {
    if (previewTypeDef && previewTypeDef.states.length > 0) {
      const exists = previewTypeDef.states.some((s) => s.id === previewTargetState);
      if (!exists) setPreviewTargetState(previewTypeDef.states[previewTypeDef.states.length - 1].id);
    }
  }, [previewTypeDef, previewTargetState]);

  function loadTypeIntoForm(t: OntologyEntityTypeDef) {
    setTypeId(t.id);
    setTypeLabel(t.label);
    setTypeFlow(t.flow);
    setTypeTtl(String(t.default_ttl_hours));
    setTypeSeverity(t.default_severity);
    setTypeDesc(t.description);
    setStatesText(t.states.map((s) => s.id).join(', '));
    setDraftActions(
      t.actions.map((a) => ({
        label: a.label,
        to_state: a.to_state,
        required_field: a.required_field || 'none',
        requires_double_confirm: Boolean(a.requires_double_confirm),
        impact_check: Boolean(a.impact_check),
      }))
    );
    setFeedback(`Editando «${t.label}». Al guardar se actualizarán las acciones de la cola.`);
  }

  async function handleSaveType(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!isAdmin) {
      setError('Cambia tu rol superior a Coordinador o Super Admin para crear o editar tipos.');
      return;
    }
    const cleanId = slugifyId(typeId || typeLabel);
    if (!cleanId || parsedStatesPreview.length < 2) {
      setError('Define un nombre/id y al menos 2 estados separados por coma.');
      return;
    }

    const statesPayload = parsedStatesPreview.map((s, idx) => ({
      id: s.id,
      label: s.label.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
      tone:
        /cerrad|intransit|levantad|finaliz|sin_efecto|colaps/.test(s.id)
          ? 'terminal'
          : /crit|satur|escal|danad|emerg/.test(s.id)
            ? 'critical'
            : /parcial|evalua|pausa|casi|monit/.test(s.id)
              ? 'warning'
              : idx === 0
                ? 'normal'
                : 'warning',
      is_terminal: /levantad|finaliz|sin_efecto/.test(s.id),
    }));

    const actionsPayload = draftActions
      .filter((a) => a.label.trim() && slugifyId(a.to_state))
      .map((a, idx) => ({
        id: slugifyId(a.label) || `act_${idx}`,
        label: a.label.trim(),
        to_state: slugifyId(a.to_state),
        required_field: a.required_field,
        requires_double_confirm: a.requires_double_confirm,
        impact_check: a.impact_check,
      }));

    setSavingType(true);
    try {
      const res = await fetch('/api/v1/ontology/types', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          id: cleanId,
          label: typeLabel.trim() || cleanId,
          flow: typeFlow,
          default_ttl_hours: Number(typeTtl) || 24,
          default_severity: typeSeverity,
          initial_state: statesPayload[0].id,
          description: typeDesc.trim(),
          states: statesPayload,
          actions: actionsPayload,
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo guardar el tipo operativo.');
        return;
      }
      setTypes(d.types || []);
      setCandidateTypes(Array.isArray(d.candidate_types) ? d.candidate_types : null);
      setFeedback(`Tipo «${d.type?.label}» (${d.type?.id}) guardado como candidato. Publícalo para activarlo en la cola.`);
    } catch {
      setError('Error de red al guardar el tipo operativo.');
    } finally {
      setSavingType(false);
    }
  }

  async function handleAddEdge(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch('/api/v1/ontology/edges', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          from_code: edgeFrom,
          to_code: edgeTo,
          relation: edgeRelation,
          note: edgeNote.trim() || undefined,
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo crear el vínculo.');
        return;
      }
      setEdges(d.edges || []);
      setEdgeNote('');
      setFeedback(`Vínculo verificado guardado (${edgeFrom} ${RELATION_LABELS[edgeRelation]} ${edgeTo}).`);
    } catch {
      setError('Error de red al crear el vínculo.');
    }
  }

  async function handleVerifyEdge(edgeId: string) {
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/ontology/edges/${encodeURIComponent(edgeId)}/verify`, {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo confirmar la relación.');
        return;
      }
      setEdges(d.edges || []);
      setFeedback('Relación confirmada por curador.');
    } catch {
      setError('Error de red al confirmar la relación.');
    }
  }

  async function handleDeleteEdge(edgeId: string) {
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/ontology/edges/${encodeURIComponent(edgeId)}`, {
        method: 'DELETE',
        headers: curatorAuthHeaders(),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo quitar la relación.');
        return;
      }
      setEdges(d.edges || []);
      setFeedback('Relación eliminada del grafo de impacto.');
    } catch {
      setError('Error de red al eliminar la relación.');
    }
  }

  async function handleRunImpactPreview() {
    if (!previewItemId || !previewTargetState) return;
    setRunningPreview(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/ontology/impact-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_id: previewItemId, target_state: previewTargetState }),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo simular el impacto.');
        return;
      }
      setPreviewResult(d.impact_preview || null);
    } catch {
      setError('Error de red al simular impacto.');
    } finally {
      setRunningPreview(false);
    }
  }

  async function handleRunMcp(e: FormEvent) {
    e.preventDefault();
    setRunningMcp(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/ontology/mcp/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: mcpTool,
          arguments: mcpTool === 'get_term' || mcpTool === 'fetch' ? { term: mcpQuery } : { query: mcpQuery },
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'Error ejecutando consulta MCP.');
        return;
      }
      setMcpOutput({ source: d.source, note: d.note, result: d.result });
    } catch {
      setError('No se pudo contactar el proxy MCP.');
    } finally {
      setRunningMcp(false);
    }
  }

  async function handleSyncAtlas() {
    setSyncingAtlas(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch('/api/v1/ontology/atlas/sync', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      });
      const d = await res.json();
      if (!res.ok && !d.source) {
        setError(d.error || 'No se pudo sincronizar con Atlas.');
        return;
      }
      setAtlasOutput({
        ok: Boolean(d.ok),
        source: d.source || 'local_export',
        exported_nodes: d.exported_nodes ?? 0,
        exported_edges: d.exported_edges ?? 0,
        note: d.note || '',
        upstream_status: d.upstream_status ?? null,
      });
    } catch {
      setError('Error de red al sincronizar grafo con Atlas.');
    } finally {
      setSyncingAtlas(false);
    }
  }

  async function handlePublishCandidate() {
    setPublishing(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/ontology/versions/publish', {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudo publicar la versión candidata.');
        return;
      }
      setTypes(d.types || []);
      setCandidateTypes(null);
      setFeedback(d.idempotent ? 'La versión publicada ya coincidía; no se sobrescribió.' : `Versión ${d.version} publicada.`);
    } catch {
      setError('Error de red al publicar la ontología.');
    } finally {
      setPublishing(false);
    }
  }

  async function loadAtlasObjects() {
    setError(null);
    try {
      const params = new URLSearchParams();
      if (atlasFilter.trim()) params.set('q', atlasFilter.trim());
      params.set('limit', '200');
      const res = await fetch(`/api/v1/atlas/objects/${encodeURIComponent(atlasType)}?${params.toString()}`);
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || 'No se pudieron cargar objetos Atlas.');
        return;
      }
      setAtlasObjects(d.objects || []);
    } catch {
      setError('Sin conexión con el Atlas local.');
    }
  }

  return (
    <section className="space-y-6">
      <CuratorTokenBar onSessionChange={(session) => setSessionRole(session.authenticated ? session.role : 'public')} />
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between border-b border-[var(--border-hairline)] pb-4">
        <div className="space-y-1 max-w-3xl">
          <p className="text-sm font-medium text-[var(--accent)]">
            Máquinas de estado adaptativas · Grafo Fase 1 · Sin datos Fase 2
          </p>
          <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[var(--ink-primary)]">
            Ontología operativa y conectores Atlas / MCP
          </h2>
          <p className="text-sm text-[var(--ink-secondary)]">
            Define qué acciones y estados existen para cada tipo de registro en la cola de curación, vincula dependencias entre vías, alertas y centros, y conecta servidores externos opcionales.
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="min-h-[44px] px-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm font-medium text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--surface-subtle)] self-start"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Actualizar
        </button>
      </div>

      {/* Compact operational summary metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5">
          <p className="text-sm text-[var(--ink-muted)]">Tipos operativos</p>
          <p className="mt-1 text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">{types.length}</p>
          <p className="text-sm text-[var(--ink-secondary)]">
            {types.filter((t) => !t.is_builtin).length} personalizados
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5">
          <p className="text-sm text-[var(--ink-muted)]">Vínculos de impacto</p>
          <p className="mt-1 text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">{edges.length}</p>
          <p className="text-sm text-[var(--ink-secondary)]">
            {edges.filter((e) => e.verified_by_human).length} verificados por curador
          </p>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5">
          <p className="text-sm text-[var(--ink-muted)]">auto-ontology-mcp</p>
          <p className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
            {connectors?.auto_ontology_mcp.configured ? 'Conectado (externo)' : 'Respaldo local'}
          </p>
          <p className="text-sm text-[var(--ink-secondary)]">7 herramientas de lectura</p>
        </div>
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5">
          <p className="text-sm text-[var(--ink-muted)]">Atlas externo</p>
          <p className="mt-1 text-sm font-semibold text-[var(--ink-primary)]">
            {connectors?.atlas.configured ? 'Conectado (REST)' : 'Exportación local'}
          </p>
          <p className="text-sm text-[var(--ink-secondary)]">Fase 2 siempre excluida</p>
        </div>
      </div>

      {/* Tab selector */}
      <div role="tablist" aria-label="Secciones de ontología y Atlas" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
        {(
          [
            { id: 'types', label: 'Tipos y acciones', icon: GitBranch },
            { id: 'graph', label: 'Grafo de impacto', icon: Network },
            { id: 'atlas', label: 'Explorador Atlas', icon: Network },
            { id: 'connectors', label: 'Conectores (MCP / Atlas)', icon: Server },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`min-h-[44px] px-3.5 py-1.5 text-sm font-medium rounded-md inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                tab === t.id ? 'seg-btn-active' : 'seg-btn-idle'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {t.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-8 text-center text-sm text-[var(--ink-secondary)]">
          Cargando ontología operativa...
        </div>
      ) : tab === 'types' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Existing types list */}
          <div className="lg:col-span-7 space-y-3">
            {(candidateTypes && candidateTypes.length > 0 ? candidateTypes : types).map((t) => (
              <article
                key={t.id}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-baseline gap-2">
                      <h3 className="text-sm font-semibold text-[var(--ink-primary)]">{t.label}</h3>
                      <span className="font-mono text-sm text-[var(--ink-muted)]">{t.id}</span>
                      {!t.is_builtin && (
                        <span className="text-sm font-medium text-[var(--accent)]">Personalizado</span>
                      )}
                      {t.lifecycle_state === 'candidate' && (
                        <span className="text-sm font-medium text-[var(--ink-secondary)]">Candidato</span>
                      )}
                    </div>
                    <p className="text-sm text-[var(--ink-secondary)] mt-0.5">{t.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => loadTypeIntoForm(t)}
                    className="min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] text-sm font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    Cargar / editar
                  </button>
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--ink-muted)] tabular-nums">
                  <span>Flujo: {FLOW_LABELS[t.flow]}</span>
                  <span>Prioridad: {SEVERITY_LABELS[t.default_severity]}</span>
                  <span>TTL: {t.default_ttl_hours} h</span>
                </div>

                <div className="border-t border-[var(--border-hairline)] pt-2 space-y-1.5">
                  <p className="text-sm font-medium text-[var(--ink-muted)]">
                    Estados válidos: {t.states.map((s) => s.label).join(' · ')}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {t.actions.map((a) => (
                      <div
                        key={a.id}
                        className="rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5 text-sm text-[var(--ink-primary)] flex items-center justify-between gap-2"
                      >
                        <span className="font-medium truncate">
                          {a.label} <ArrowRight className="inline w-3 h-3 text-[var(--ink-muted)]" />{' '}
                          <span className="font-normal text-[var(--ink-secondary)]">{a.to_state}</span>
                        </span>
                        <span className="text-sm text-[var(--ink-muted)] whitespace-nowrap">
                          {a.requires_double_confirm ? 'Doble conf.' : a.impact_check ? 'Impacto' : 'Simple'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </article>
            ))}
          </div>

          {/* Dynamic custom type builder */}
          <form
            onSubmit={handleSaveType}
            className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 space-y-3 h-fit"
          >
            <div className="space-y-0.5">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                Crear o editar tipo operativo
              </h3>
              <p className="text-sm text-[var(--ink-secondary)]">
                Ejemplo: <span className="font-mono">puente</span>, <span className="font-mono">punto_agua</span> o <span className="font-mono">planta_luz</span>. Requiere rol Coordinador o Super Admin.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>Nombre visible</span>
                <input
                  value={typeLabel}
                  onChange={(e) => {
                    setTypeLabel(e.target.value);
                    if (!typeId) setTypeId(slugifyId(e.target.value));
                  }}
                  placeholder="Ej. Puente vehicular"
                  required
                  className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                />
              </label>
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>Identificador (slug)</span>
                <input
                  value={typeId}
                  onChange={(e) => setTypeId(slugifyId(e.target.value))}
                  placeholder="puente_vehicular"
                  required
                  className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm font-mono text-[var(--ink-primary)]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>Flujo</span>
                <select
                  value={typeFlow}
                  onChange={(e) => setTypeFlow(e.target.value as OntologyFlow)}
                  className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                >
                  <option value="centros">Centros</option>
                  <option value="necesidades">Necesidades</option>
                  <option value="vias_alertas">Vías y alertas</option>
                </select>
              </label>
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>Severidad</span>
                <select
                  value={typeSeverity}
                  onChange={(e) => setTypeSeverity(e.target.value as OntologySeverity)}
                  className="w-full min-h-[44px] px-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                >
                  {Object.entries(SEVERITY_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>TTL (horas)</span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={typeTtl}
                  onChange={(e) => setTypeTtl(e.target.value)}
                  className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm tabular-nums text-[var(--ink-primary)]"
                />
              </label>
            </div>

            <label className="block space-y-1 text-sm text-[var(--ink-secondary)]">
              <span>Descripción operativa</span>
              <input
                value={typeDesc}
                onChange={(e) => setTypeDesc(e.target.value)}
                placeholder="Cuándo usar este tipo en la cola de curación"
                className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
              />
            </label>

            <label className="block space-y-1 text-sm text-[var(--ink-secondary)]">
              <span>Estados válidos (separados por coma)</span>
              <input
                value={statesText}
                onChange={(e) => setStatesText(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm font-mono text-[var(--ink-primary)]"
              />
            </label>

            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-[var(--ink-primary)]">
                  Botones de acción adaptativos
                </span>
            <button
              type="button"
              onClick={() =>
                setDraftActions((prev) => [
                  ...prev,
                  {
                    label: '',
                    to_state: parsedStatesPreview[0]?.id || '',
                    required_field: 'none',
                    requires_double_confirm: false,
                    impact_check: false,
                  },
                ])
              }
              className="min-h-[44px] px-3 text-sm text-[var(--accent)] inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Acción
            </button>
              </div>

              {draftActions.map((row, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2.5 space-y-2"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={row.label}
                      onChange={(e) =>
                        setDraftActions((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r))
                        )
                      }
                      placeholder="Etiqueta botón"
                      className="min-h-[44px] px-2.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm text-[var(--ink-primary)]"
                    />
                    <input
                      value={row.to_state}
                      onChange={(e) =>
                        setDraftActions((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, to_state: slugifyId(e.target.value) } : r))
                        )
                      }
                      placeholder="estado_destino"
                      className="min-h-[44px] px-2.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm font-mono text-[var(--ink-primary)]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <select
                      value={row.required_field}
                      onChange={(e) =>
                        setDraftActions((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, required_field: e.target.value as OntologyExtraField } : r
                          )
                        )
                      }
                      className="min-h-[44px] px-2 rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm text-[var(--ink-primary)]"
                    >
                      {Object.entries(EXTRA_FIELD_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>Campo: {v}</option>
                      ))}
                    </select>
                    <div className="flex items-center gap-3">
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={row.impact_check}
                          onChange={(e) =>
                            setDraftActions((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, impact_check: e.target.checked } : r))
                            )
                          }
                        />
                        Impacto
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={row.requires_double_confirm}
                          onChange={(e) =>
                            setDraftActions((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, requires_double_confirm: e.target.checked } : r
                              )
                            )
                          }
                        />
                        Doble conf.
                      </label>
                      {draftActions.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setDraftActions((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label="Quitar acción"
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-rose-700 dark:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="submit"
              disabled={savingType || !isAdmin}
              className="w-full min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {savingType ? 'Guardando...' : isAdmin ? 'Guardar candidato' : 'Requiere Coordinador / Super Admin'}
            </button>
            <button
              type="button"
              onClick={handlePublishCandidate}
              disabled={publishing || !isAdmin}
              className="w-full min-h-[44px] px-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm font-semibold text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
            >
              {publishing ? 'Publicando...' : 'Publicar versión candidata'}
            </button>
          </form>
        </div>
      ) : tab === 'atlas' ? (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3">
            <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
              <span>Tipo de objeto</span>
              <select
                value={atlasType}
                onChange={(e) => setAtlasType(e.target.value)}
                className="min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm text-[var(--ink-primary)]"
              >
                {['Centro', 'Necesidad', 'Via', 'Alerta', 'Organizacion', 'Territorio'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </label>
            <label className="flex-1 space-y-1 text-sm text-[var(--ink-secondary)]">
              <span>Buscar</span>
              <input
                value={atlasFilter}
                onChange={(e) => setAtlasFilter(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-sm text-[var(--ink-primary)]"
              />
            </label>
            <button
              type="button"
              onClick={loadAtlasObjects}
              className="min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer self-end"
            >
              Cargar objetos aprobados
            </button>
          </div>
          <div className="hidden md:block overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)]">
            <table className="w-full text-sm">
              <thead className="bg-[var(--surface-subtle)] text-[var(--ink-secondary)]">
                <tr>
                  <th className="text-left font-medium px-4 py-3">Código</th>
                  <th className="text-left font-medium px-4 py-3">Título</th>
                  <th className="text-left font-medium px-4 py-3">Territorio</th>
                  <th className="text-left font-medium px-4 py-3">Estado</th>
                </tr>
              </thead>
              <tbody>
                {atlasObjects.map((obj) => (
                  <tr key={obj.code} className="border-t border-[var(--border-hairline)]">
                    <td className="px-4 py-3 font-mono">{obj.code}</td>
                    <td className="px-4 py-3">{obj.title}</td>
                    <td className="px-4 py-3">{obj.province} • {obj.city}</td>
                    <td className="px-4 py-3">{obj.status || 'Territorio'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="md:hidden space-y-2">
            {atlasObjects.map((obj) => (
              <article key={obj.code} className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
                <p className="text-sm font-semibold text-[var(--ink-primary)]">{obj.title}</p>
                <p className="text-sm text-[var(--ink-secondary)]">{obj.code} · {obj.province} • {obj.city}</p>
                <p className="text-sm text-[var(--ink-muted)]">{obj.status || 'Territorio publicado'}</p>
              </article>
            ))}
          </div>
        </div>
      ) : tab === 'graph' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
              Relaciones activas ({edges.length})
            </h3>
            {edges.length === 0 ? (
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-6 text-sm text-[var(--ink-secondary)]">
                Aún no hay relaciones en el grafo. Crea un vínculo manual a la derecha.
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] overflow-hidden">
                {edges.map((ed) => (
                  <div key={ed.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div className="space-y-0.5 min-w-0">
                      <p className="font-medium text-[var(--ink-primary)]">
                        <span className="font-mono">{ed.from_code}</span>{' '}
                        <span className="text-[var(--accent)] font-semibold">{RELATION_LABELS[ed.relation]}</span>{' '}
                        <span className="font-mono">{ed.to_code}</span>
                      </p>
                      <p className="text-sm text-[var(--ink-muted)]">
                        {ed.verified_by_human ? 'Confirmado por curador' : 'Sugerido por regla provincial'}
                        {ed.data_verification ? ` · Datos: ${ed.data_verification}${typeof ed.match_rate === 'number' ? ` (${Math.round(ed.match_rate * 100)}%)` : ''}` : ''}
                        {ed.note ? ` · ${ed.note}` : ''}
                      </p>
                    </div>
                    {canCurate && (
                      <div className="flex flex-wrap gap-2">
                        {!ed.verified_by_human && ed.data_verification !== 'rejected' && (
                          <button
                            type="button"
                            onClick={() => handleVerifyEdge(ed.id)}
                            className="min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] text-sm font-medium text-[var(--ink-primary)] cursor-pointer"
                          >
                            Confirmar
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteEdge(ed.id)}
                          aria-label={`Quitar relación ${ed.id}`}
                          className="min-h-[44px] px-3 rounded-lg border border-rose-500/30 text-rose-700 dark:text-rose-300 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Quitar
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 space-y-4">
            <form
              onSubmit={handleAddEdge}
              className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 space-y-3"
            >
              <h3 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-1.5">
                <Link2 className="w-4 h-4 text-[var(--accent)]" /> Vincular nodos
              </h3>
              <div className="space-y-2.5">
                <label className="block space-y-1 text-sm text-[var(--ink-secondary)]">
                  <span>Nodo origen</span>
                  <select
                    value={edgeFrom}
                    onChange={(e) => setEdgeFrom(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                  >
                    {intakeItems.map((it) => (
                      <option key={it.id} value={it.code}>
                        {it.code} · {it.title.slice(0, 48)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-sm text-[var(--ink-secondary)]">
                  <span>Relación</span>
                  <select
                    value={edgeRelation}
                    onChange={(e) => setEdgeRelation(e.target.value as OntologyRelation)}
                    className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                  >
                    {relations.map((rel) => (
                      <option key={rel} value={rel}>{RELATION_LABELS[rel]} ({rel})</option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1 text-sm text-[var(--ink-secondary)]">
                  <span>Nodo destino</span>
                  <select
                    value={edgeTo}
                    onChange={(e) => setEdgeTo(e.target.value)}
                    className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                  >
                    {intakeItems.map((it) => (
                      <option key={it.id} value={it.code}>
                        {it.code} · {it.title.slice(0, 48)}
                      </option>
                    ))}
                  </select>
                </label>
                <input
                  value={edgeNote}
                  onChange={(e) => setEdgeNote(e.target.value)}
                  placeholder="Nota operativa (ej. único acceso de camiones)"
                  className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                />
              </div>
              <button
                type="submit"
                disabled={!canCurate}
                className="w-full min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
              >
                {canCurate ? 'Guardar vínculo verificado' : 'Requiere rol de curación'}
              </button>
            </form>

            {/* Impact ripple simulator */}
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 space-y-3">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" /> Simulador de impacto
              </h3>
              <div className="space-y-2">
                <select
                  value={previewItemId}
                  onChange={(e) => {
                    setPreviewItemId(e.target.value);
                    setPreviewResult(null);
                  }}
                  className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                >
                  {intakeItems.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.code} ({it.category}) · {it.title.slice(0, 40)}
                    </option>
                  ))}
                </select>
                <select
                  value={previewTargetState}
                  onChange={(e) => setPreviewTargetState(e.target.value)}
                  className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                >
                  {(previewTypeDef?.states || []).map((st) => (
                    <option key={st.id} value={st.id}>Pasar a: {st.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleRunImpactPreview}
                  disabled={runningPreview}
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
                >
                  {runningPreview ? 'Calculando...' : 'Ver nodos afectados'}
                </button>
              </div>
              {previewResult && (
                <div className="rounded-lg bg-[var(--surface-subtle)] p-3 space-y-2 text-sm">
                  <p className="font-semibold text-[var(--ink-primary)]">
                    {previewResult.requires_double_confirm
                      ? 'Exige doble confirmación humana'
                      : 'Cambio de impacto moderado'}
                  </p>
                  {previewResult.confirm_reason && (
                    <p className="text-[var(--ink-secondary)]">{previewResult.confirm_reason}</p>
                  )}
                  {previewResult.affected_items.length === 0 ? (
                    <p className="text-[var(--ink-muted)]">Sin registros ligados afectados directamente.</p>
                  ) : (
                    <ul className="space-y-1">
                      {previewResult.affected_items.map((af) => (
                        <li key={af.code} className="text-[var(--ink-secondary)]">
                          <span className="font-mono text-[var(--ink-primary)]">{af.code}</span> · {af.title} ({RELATION_LABELS[af.relation]})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* auto-ontology-mcp connector */}
          <form
            onSubmit={handleRunMcp}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  Servidor auto-ontology-mcp
                </h3>
                <p className="text-sm text-[var(--ink-secondary)]">
                  {connectors?.auto_ontology_mcp.configured
                    ? `Conectado a ${connectors.auto_ontology_mcp.endpoint_preview}`
                    : 'Variable AUTO_ONTOLOGY_MCP_URL sin configurar: responde con respaldo local certificado.'}
                </p>
              </div>
              <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>Herramienta (lista blanca)</span>
                <select
                  value={mcpTool}
                  onChange={(e) => setMcpTool(e.target.value)}
                  className="w-full min-h-[44px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                >
                  {(connectors?.auto_ontology_mcp.allowed_tools || [
                    'check_readiness',
                    'search_terms',
                    'get_term',
                    'get_term_sql_attributes',
                    'describe_table',
                    'ask_question',
                    'fetch',
                  ]).map((tool) => (
                    <option key={tool} value={tool}>{tool}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm text-[var(--ink-secondary)]">
                <span>Término o consulta</span>
                <input
                  value={mcpQuery}
                  onChange={(e) => setMcpQuery(e.target.value)}
                  placeholder="Ej. via, albergue, necesidad"
                  className="w-full min-h-[44px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-sm text-[var(--ink-primary)]"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={runningMcp}
              className="min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
            >
              {runningMcp ? 'Consultando...' : 'Ejecutar consulta segura'}
            </button>

            {mcpOutput && (
              <div className="rounded-lg bg-[var(--surface-subtle)] p-3 space-y-1.5 text-sm">
                <p className="font-semibold text-[var(--ink-primary)]">
                  Origen: {mcpOutput.source === 'auto_ontology_mcp' ? 'Servidor externo MCP' : 'Respaldo local'}
                </p>
                <p className="text-[var(--ink-secondary)]">{mcpOutput.note}</p>
                <pre className="mt-2 max-h-56 overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-2.5 text-sm font-mono text-[var(--ink-primary)]">
                  {JSON.stringify(mcpOutput.result, null, 2)}
                </pre>
              </div>
            )}
          </form>

          {/* Atlas external connector */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 sm:p-5 space-y-3 h-fit">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
                  Conector Atlas externo
                </h3>
                <p className="text-sm text-[var(--ink-secondary)]">
                  {connectors?.atlas.configured
                    ? `Conectado a ${connectors.atlas.endpoint_preview}`
                    : 'Variable ATLAS_API_URL sin configurar: persiste el grafo Fase 1 en el Atlas local embebido.'}
                </p>
              </div>
              <Network className="w-4 h-4 text-[var(--accent)] shrink-0" />
            </div>

            <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
              La proyección hacia Atlas excluye siempre personas y mascotas desaparecidas (Fase 2), teléfonos personales y flyers. Solo proyecta nodos públicos, estados operativos y relaciones verificadas.
            </p>

            <button
              type="button"
              onClick={handleSyncAtlas}
              disabled={syncingAtlas || !canCurate}
              className="min-h-[44px] px-4 rounded-lg bg-[var(--accent)] text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
            >
              {syncingAtlas ? 'Sincronizando...' : canCurate ? 'Sincronizar grafo Fase 1' : 'Requiere rol de curación'}
            </button>

            {atlasOutput && (
              <div className="rounded-lg bg-[var(--surface-subtle)] p-3 space-y-1 text-sm">
                <p className="font-semibold text-[var(--ink-primary)]">
                  Origen: {atlasOutput.source === 'atlas_external' ? 'Atlas externo' : 'Exportación local validada'}
                  {atlasOutput.upstream_status ? ` (HTTP ${atlasOutput.upstream_status})` : ''}
                </p>
                <p className="text-[var(--ink-secondary)]">{atlasOutput.note}</p>
                <p className="text-[var(--ink-muted)] tabular-nums">
                  {atlasOutput.exported_nodes} nodos · {atlasOutput.exported_edges} relaciones proyectadas
                </p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
