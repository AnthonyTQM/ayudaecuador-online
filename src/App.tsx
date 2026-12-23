import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Phone,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { NavigationDrawer } from '@/components/cilo/b-drawer-12';
import AccessibilityDrawer from './components/AccessibilityDrawer';
import { ActivityTimelineHub } from './components/ActivityTimelineHub';
import ApiMcpHub, { type ApiSubTab } from './components/ApiMcpHub';
import CitizenHome from './components/home/CitizenHome';
import CommunityDocsPage from './components/CommunityDocsPage';
import CommunityRoadmapHub from './components/CommunityRoadmapHub';
import ConfigurableWidgetDeck, { type WidgetId } from './components/ConfigurableWidgetDeck';
import ConnectorInspectorModal from './components/ConnectorInspectorModal';
import DonorPortalSection from './components/DonorPortalSection';
import FactCheckDesk from './components/FactCheckDesk';
import { FederatedOpsHub } from './components/FederatedOpsHub';
import GovernanceHub from './components/GovernanceHub';
import InfrastructureReportsPanel, { type InfrastructureReport } from './components/InfrastructureReportsPanel';
import LndReportBuilder from './components/LndReportBuilder';
import LndSemanticExplorer from './components/LndSemanticExplorer';
import LopdpPrivacyModal from './components/LopdpPrivacyModal';
import { OntologyAtlasHub } from './components/OntologyAtlasHub';
import { PaquidermusAppManager } from './components/PaquidermusAppManager';
import { OfflineBanner, PWAInstallButton } from './components/PWAInstallButton';
import DataSaverToggle from './components/DataSaverToggle';
import { CuratorTokenBar } from './components/CuratorTokenBar';
import QuickHelpCompass from './components/QuickHelpCompass';
import { QuickIntakeHub } from './components/QuickIntakeHub';
import ReunificationPhase2Deck from './components/ReunificationPhase2Deck';
import RoleWorkflowGuide from './components/RoleWorkflowGuide';
import MobileTabBar from './components/shell/MobileTabBar';
import NavList from './components/shell/NavList';
import type { WorkspaceView } from './components/shell/navigation';
import SiteDeckPreview from './components/SiteDeckPreview';
import SourceRepositoryHub from './components/SourceRepositoryHub';
import { StackLicensesEnvHub } from './components/StackLicensesEnvHub';
import TacticalCommandModal from './components/TacticalCommandModal';
import TacticalNewsPanel from './components/TacticalNewsPanel';
import { UcantoMeshHub } from './components/UcantoMeshHub';
import VolunteersHub from './components/VolunteersHub';
import { useUiPreferences } from './context/UiPreferencesContext';
import { hasCuratorSessionHint, readCuratorSession } from './lib/curatorSession';
import { OFFICIAL_ASAMBLEA_CENTERS } from './data/officialAsambleaCenters';
import { OFFICIAL_MTDH_CENTERS } from './data/officialMtdhCenters';
import {
  TACTICAL_ROLES,
  type IntegrationConnectorSpec,
  type TacticalRoleId,
} from './data/tacticalCatalog';
import {
  INITIAL_INTELLIGENCE_REPORTS,
  INITIAL_PENDING_REQUESTS,
  sortCentersByHierarchy,
  type EmergencyTypeId,
  type PreviewCenter,
} from './types/sitedeck';

type InfraSubTab = 'roads' | 'news' | 'governance';
type VerificationSubTab = 'sources' | 'desk';
type ReportsSubTab = 'explorer' | 'builder';
type StackSubTab = 'stack_env' | 'docs' | 'roadmap';

const VIEW_TITLES: Record<WorkspaceView, string> = {
  home: 'Inicio',
  overview: 'Panel de gestión',
  intake: 'Reportar',
  timeline: 'Línea de tiempo',
  centers: 'Centros y mapa',
  infra: 'Vías y alertas',
  donate: 'Donar',
  volunteers: 'Voluntarios',
  verification: 'Verificar información',
  paquidermus: 'Paquidermus y A2A',
  mesh: 'Offline, UCAN y QR',
  federated: 'Arquitectura federada COE/OCHA',
  ontology: 'Ontología y conectores Atlas / MCP',
  reunification: 'Personas y mascotas',
  reports: 'Informes LANDDY .lnd',
  stack: 'Stack, ENV y Docs LEAN',
  api: 'API pública y conectores MCP',
};

/** Views with staff actions the server only accepts with a credential. Intake and ontology bring their own bar. */
const CREDENTIAL_VIEWS: ReadonlySet<WorkspaceView> = new Set([
  'centers',
  'infra',
  'donate',
  'volunteers',
  'verification',
  'paquidermus',
  'mesh',
  'federated',
  'reunification',
]);

export default function App() {
  const { setDrawerOpen } = useUiPreferences();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const viewTitleRef = useRef<HTMLHeadingElement>(null);
  const [widgetsEditing, setWidgetsEditing] = useState(false);
  const [highlightedWidgetId, setHighlightedWidgetId] = useState<WidgetId | null>(null);

  const [activeView, setActiveView] = useState<WorkspaceView>('home');
  const [infraSubTab, setInfraSubTab] = useState<InfraSubTab>('roads');
  const [verificationSubTab, setVerificationSubTab] = useState<VerificationSubTab>('sources');
  const [highlightedSourceCode, setHighlightedSourceCode] = useState<string | null>(null);
  const [reportsSubTab, setReportsSubTab] = useState<ReportsSubTab>('explorer');
  const [stackSubTab, setStackSubTab] = useState<StackSubTab>('stack_env');
  const [donorPresetProvince, setDonorPresetProvince] = useState<string>('');
  const [donorPresetEmergency, setDonorPresetEmergency] = useState<EmergencyTypeId | ''>('');
  const [volunteerInitialTab, setVolunteerInitialTab] = useState<'register' | 'log' | 'directory' | 'worker'>('register');
  const [apiSubTab, setApiSubTab] = useState<ApiSubTab>('endpoints');
  const [activeRole, setActiveRole] = useState<TacticalRoleId>('public');
  const [credentialRevision, setCredentialRevision] = useState(0);
  const credentialWasActive = useRef(false);
  const handleCredentialChange = useCallback((session: { authenticated: boolean; role: string }) => {
    if (session.authenticated) {
      credentialWasActive.current = true;
      setActiveRole(session.role === 'field_reporter' ? 'reporter' : (session.role as TacticalRoleId));
      setCredentialRevision((value) => value + 1);
      return;
    }
    // Al cerrar una sesión real se vuelve a la vista pública para no dejar datos internos en pantalla.
    // Si solo se eligió un rol para abrir la barra de credencial, la barra debe seguir visible.
    if (credentialWasActive.current) {
      credentialWasActive.current = false;
      setActiveRole('public');
      setCredentialRevision((value) => value + 1);
    }
  }, []);
  // A staff session outlives the tab. Show it on load so nobody uses the app with it open unknowingly.
  useEffect(() => {
    if (!hasCuratorSessionHint()) return;
    const controller = new AbortController();
    void readCuratorSession(controller.signal).then(handleCredentialChange);
    return () => controller.abort();
  }, [handleCredentialChange]);
  const [selectedProvince, setSelectedProvince] = useState<string>('');

  // Only real verified official public centers (zero fabricated sample data).
  const [centers, setCenters] = useState<PreviewCenter[]>(() =>
    sortCentersByHierarchy([
      ...OFFICIAL_MTDH_CENTERS,
      ...OFFICIAL_ASAMBLEA_CENTERS,
    ])
  );
  const [infraReports, setInfraReports] = useState<InfrastructureReport[]>([]);
  const [externalFocusRequest, setExternalFocusRequest] = useState<{
    slug: string;
    openDrawer: boolean;
    nonce: number;
  } | null>(null);

  const [commandOpen, setCommandOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [inspectedConnector, setInspectedConnector] = useState<IntegrationConnectorSpec | null>(null);
  const [counts, setCounts] = useState({
    pendingCenters: INITIAL_PENDING_REQUESTS.length,
    pendingReports: INITIAL_INTELLIGENCE_REPORTS.filter((r) => r.status === 'pending_review').length,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const goTo = useCallback((view: WorkspaceView) => {
    setActiveView(view);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0 });
    // Quien usa lector de pantalla o teclado empieza en la vista nueva, no en el botón anterior.
    viewTitleRef.current?.focus({ preventScroll: true });
  }, []);

  const jumpToWidget = useCallback((widgetId: WidgetId) => {
    setActiveView('overview');
    setMobileMenuOpen(false);
    setHighlightedWidgetId(widgetId);
    window.setTimeout(() => {
      const el = document.getElementById(`widget-${widgetId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 90);
    window.setTimeout(() => {
      setHighlightedWidgetId((curr) => (curr === widgetId ? null : curr));
    }, 2400);
  }, []);

  // Deep-link hash routing for QR scans and A2A links
  useEffect(() => {
    const applyHashRoute = () => {
      const hash = window.location.hash || '';
      if (hash.startsWith('#centro-')) {
        const slug = decodeURIComponent(hash.slice('#centro-'.length));
        if (slug) {
          setActiveView('centers');
          setExternalFocusRequest({ slug, openDrawer: true, nonce: Date.now() });
        }
      } else if (hash.startsWith('#lote-')) {
        setActiveView('donate');
      } else if (hash.startsWith('#fuente-')) {
        const code = decodeURIComponent(hash.slice('#fuente-'.length));
        if (code) {
          setActiveView('verification');
          setVerificationSubTab('sources');
          setHighlightedSourceCode(code);
        }
      } else if (hash === '#paquidermus') {
        setActiveView('paquidermus');
      } else if (hash === '#mesh' || hash === '#ucan') {
        setActiveView('mesh');
      } else if (hash === '#federado' || hash === '#federated') {
        setActiveView('federated');
      } else if (hash === '#ontologia' || hash === '#ontology') {
        setActiveView('ontology');
      } else if (hash === '#timeline') {
        setActiveView('timeline');
      } else if (hash === '#stack') {
        setActiveView('stack');
      }
    };
    applyHashRoute();
    window.addEventListener('hashchange', applyHashRoute);
    return () => window.removeEventListener('hashchange', applyHashRoute);
  }, []);

  const metrics = useMemo(() => {
    const activeCenters = centers.filter((c) => c.operational_status === 'activo').length;
    const criticalNeeds = centers.reduce(
      (sum, c) => sum + c.needs.filter((n) => n.urgency === 'critica').length,
      0
    );
    const provincesCovered = new Set(centers.map((c) => c.province)).size;
    return { activeCenters, criticalNeeds, provincesCovered };
  }, [centers]);

  const handleFocusCenter = useCallback((center: PreviewCenter, openDrawer: boolean) => {
    setActiveView('centers');
    setExternalFocusRequest({ slug: center.slug, openDrawer, nonce: Date.now() });
  }, []);

  const handleCountsChange = useCallback(
    (next: { centers: PreviewCenter[]; pendingCenters: number; pendingReports: number }) => {
      setCenters(next.centers);
      setCounts({ pendingCenters: next.pendingCenters, pendingReports: next.pendingReports });
    },
    []
  );

  const handleNavigateLegacySection = useCallback(
    (
      section:
        | 'sitedeck'
        | 'reunification'
        | 'ai'
        | 'integrations'
        | 'playbook'
        | 'folders'
        | 'schema'
        | 'routes'
        | 'plan'
    ) => {
      if (section === 'sitedeck') {
        goTo('centers');
      } else if (section === 'reunification') {
        goTo('reunification');
      } else if (section === 'ai') {
        setApiSubTab('ai');
        goTo('api');
      } else if (section === 'integrations') {
        setApiSubTab('connectors');
        goTo('api');
      } else if (section === 'playbook') {
        setApiSubTab('mcp');
        goTo('api');
      } else {
        setApiSubTab('endpoints');
        goTo('api');
      }
    },
    [goTo]
  );

  const renderSidebarContent = (compact: boolean) => (
    <div className="flex flex-col h-full bg-[var(--surface-panel)] border-r border-[var(--border-hairline)]">
      <div className="h-14 px-3.5 flex items-center justify-between border-b border-[var(--border-hairline)] shrink-0">
        {!compact && (
          <button
            type="button"
            onClick={() => goTo('home')}
            className="flex flex-col text-left cursor-pointer min-w-0"
          >
            <span className="text-sm font-bold tracking-tight text-[var(--ink-primary)] truncate">
              ayudaecuador.online
            </span>
            <span className="text-[11px] text-[var(--ink-muted)] truncate">
              Red ciudadana de ayuda
            </span>
          </button>
        )}
        {compact && (
          <button
            type="button"
            onClick={() => goTo('home')}
            aria-label="Ir al inicio"
            className="mx-auto p-1.5 rounded-lg text-[var(--accent)] hover:bg-[var(--surface-subtle)] cursor-pointer"
          >
            <Activity className="w-5 h-5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setSidebarCollapsed((c) => !c)}
          aria-label={compact ? 'Expandir barra lateral' : 'Contraer barra lateral'}
          className="hidden lg:inline-flex p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer shrink-0"
        >
          {compact ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>
      </div>

      <nav aria-label="Navegación principal" className="flex-1 overflow-y-auto px-2.5 py-4">
        <NavList activeView={activeView} compact={compact} onSelect={goTo} />
      </nav>

      {!compact && (
        <div className="p-3 border-t border-[var(--border-hairline)] space-y-2 text-[11px] text-[var(--ink-muted)]">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <a
              href="/api/v1/public/offline-pack.lnd"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--accent)] hover:underline"
            >
              .lnd offline
            </a>
            <a
              href="/api/v1/timeline"
              target="_blank"
              rel="noreferrer"
              className="text-[var(--accent)] hover:underline"
            >
              timeline JSON
            </a>
            <button
              type="button"
              onClick={() => setPrivacyOpen(true)}
              className="text-[var(--accent)] hover:underline cursor-pointer"
            >
              LOPDP
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-dvh flex bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-[var(--surface-elevated)] focus:px-4 focus:py-3 focus:text-sm focus:font-semibold"
      >
        Saltar al contenido
      </a>

      {/* Desktop AdventureLog-inspired left sidebar */}
      <aside
        className={`hidden lg:block sticky top-0 h-dvh shrink-0 transition-all duration-200 ${
          sidebarCollapsed ? 'w-16' : 'w-60'
        }`}
      >
        {renderSidebarContent(sidebarCollapsed)}
      </aside>

      <NavigationDrawer
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        title="Menú"
        closeLabel="Cerrar menú"
        showTrigger={false}
      >
        {(currentLink) => (
          <NavList activeView={activeView} activeRef={currentLink} onSelect={goTo} />
        )}
      </NavigationDrawer>

      {/* Right workspace column */}
      <div className="flex-1 min-w-0 flex flex-col pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-0">
        {/* Compact utility top bar */}
        <header className="sticky top-0 z-30 h-14 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)]/95 backdrop-blur px-3 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1
              ref={viewTitleRef}
              tabIndex={-1}
              className="text-base font-semibold tracking-tight text-[var(--ink-primary)] truncate outline-none"
            >
              {VIEW_TITLES[activeView]}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <a
              href="tel:911"
              className="min-h-10 px-3 rounded-lg bg-[var(--alert-red-soft)] text-sm font-semibold text-[var(--alert-red)] inline-flex items-center gap-1.5 whitespace-nowrap hover:underline"
            >
              <Phone className="w-4 h-4" aria-hidden="true" />
              <span className="sm:hidden" aria-hidden="true">911</span>
              <span className="sr-only sm:not-sr-only">Llamar al 911</span>
            </a>
            <div className="hidden xl:block">
              <PWAInstallButton />
            </div>
            <DataSaverToggle compact />
            <label className="hidden sm:flex items-center gap-1.5 text-xs text-[var(--ink-muted)]">
              <span className="sr-only">Rol activo</span>
              <select
                value={activeRole}
                onChange={(e) => setActiveRole(e.target.value as TacticalRoleId)}
                aria-label="Seleccionar vista por rol"
                className="min-h-[36px] px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-primary)]"
              >
                {TACTICAL_ROLES.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Personalizar pantalla, colores y accesibilidad"
              className="min-h-10 min-w-10 justify-center px-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] text-xs font-medium text-[var(--ink-primary)] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[var(--surface-subtle)] whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden md:inline">Pantalla</span>
            </button>
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Buscar centros, provincias y secciones"
              className="nb-btn nb-btn-primary min-h-10 min-w-10 justify-center px-3 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Buscar</span>
            </button>
          </div>
        </header>

        <OfflineBanner />

        <main id="contenido" className="flex-1 w-full max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 cq-shell">
          {activeRole !== 'public' && CREDENTIAL_VIEWS.has(activeView) && (
            <div className="mb-6">
              <CuratorTokenBar onSessionChange={handleCredentialChange} />
            </div>
          )}

          {activeView === 'home' && (
            <div className="space-y-12 sm:space-y-14">
              <CitizenHome
                centers={centers}
                province={selectedProvince}
                onProvinceChange={setSelectedProvince}
                onDonate={() => {
                  setDonorPresetProvince(selectedProvince);
                  goTo('donate');
                }}
                onReport={() => goTo('intake')}
                onVolunteer={() => {
                  setVolunteerInitialTab('register');
                  goTo('volunteers');
                }}
                onOpenCenters={() => goTo('centers')}
                onOpenInfra={(tab) => {
                  setInfraSubTab(tab);
                  goTo('infra');
                }}
                onFocusCenter={(slug) => {
                  setExternalFocusRequest({ slug, openDrawer: true, nonce: Date.now() });
                  goTo('centers');
                }}
              />

              <QuickHelpCompass
                key={selectedProvince}
                centers={centers}
                initialProvince={selectedProvince}
                onSelectProvinceFilter={setSelectedProvince}
                onGoDonate={(prov) => {
                  if (prov) setDonorPresetProvince(prov);
                  goTo('donate');
                }}
                onGoVolunteer={(prov, openWorkerTab) => {
                  if (prov) setSelectedProvince(prov);
                  setVolunteerInitialTab(openWorkerTab ? 'worker' : 'register');
                  goTo('volunteers');
                }}
                onGoVerify={() => {
                  setVerificationSubTab('sources');
                  goTo('verification');
                }}
                onGoInfra={() => {
                  setInfraSubTab('roads');
                  goTo('infra');
                }}
                onFocusCenter={(slug) => {
                  setActiveView('centers');
                  setExternalFocusRequest({ slug, openDrawer: true, nonce: Date.now() });
                }}
              />
            </div>
          )}

          {activeView === 'overview' && (
            <div className="space-y-8">
              <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-[var(--border-hairline)] pb-6">
                <div className="max-w-2xl space-y-2.5">
                  <p className="text-xs font-medium text-[var(--accent)]">
                    Red ciudadana complementaria al ECU 911
                  </p>
                  <h2 className="fluid-display font-bold tracking-tight text-[var(--ink-primary)]">
                    Coordina ayuda verificada y datos abiertos en Ecuador
                  </h2>
                  <p className="text-sm sm:text-base text-[var(--ink-secondary)] leading-relaxed">
                    Consulta centros de acopio, vías cerradas y voluntarios. Los contactos operativos publicados por entidades verificadas son públicos y no piden registro.
                  </p>
                  <div className="flex flex-wrap items-center gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={() => goTo('intake')}
                      className="min-h-[42px] px-4 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                    >
                      Reportar en 1 minuto
                    </button>
                    <button
                      type="button"
                      onClick={() => goTo('timeline')}
                      className="min-h-[42px] px-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer whitespace-nowrap"
                    >
                      Línea de tiempo (50)
                    </button>
                    <button
                      type="button"
                      onClick={() => goTo('paquidermus')}
                      className="min-h-[42px] px-3.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] cursor-pointer whitespace-nowrap"
                    >
                      Apps y tokens Paquidermus
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-6 shrink-0">
                  <div>
                    <p className="text-2xl font-bold text-[var(--ink-primary)] tabular-nums">{metrics.activeCenters}</p>
                    <p className="text-xs text-[var(--ink-muted)]">Entidades activas</p>
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-[var(--ink-primary)] tabular-nums">{metrics.criticalNeeds}</p>
                    <p className="text-xs text-[var(--ink-muted)]">Urgencias críticas</p>
                  </div>
                  <div>
                    <p className="text-2xl font-bold text-[var(--ink-primary)] tabular-nums">{metrics.provincesCovered}</p>
                    <p className="text-xs text-[var(--ink-muted)]">Provincias</p>
                  </div>
                </div>
              </section>

              {/* Jump-to-widget strip */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[var(--ink-muted)] font-medium mr-1">Ir directo a:</span>
                {(
                  [
                    { id: 'metrics', label: 'Resumen' },
                    { id: 'urgent_needs', label: 'Urgencias' },
                    { id: 'ontology_overview', label: 'Ontología e IA' },
                    { id: 'architecture_preview', label: 'Arquitectura' },
                    { id: 'sync_status', label: 'Offline / .lnd' },
                  ] as Array<{ id: WidgetId; label: string }>
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => jumpToWidget(item.id)}
                    className="min-h-[36px] px-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--accent)] hover:border-[var(--accent)]/60 cursor-pointer transition-colors"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* 4 Separated Operational Flows */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => goTo('centers')}
                  className="text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 hover:bg-[var(--surface-subtle)] cursor-pointer space-y-1"
                >
                  <p className="text-xs font-semibold text-[var(--accent)]">1. Centros operativos</p>
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">Acopios y albergues</p>
                  <p className="text-xs text-[var(--ink-secondary)]">74 oficiales verificados + cola curada. TTL 48 h.</p>
                </button>
                <button
                  type="button"
                  onClick={() => goTo('intake')}
                  className="text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 hover:bg-[var(--surface-subtle)] cursor-pointer space-y-1"
                >
                  <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">2. Necesidades urgentes</p>
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">Qué falta en territorio</p>
                  <p className="text-xs text-[var(--ink-secondary)]">Reporte sin cédula ni RUC. TTL 12 h.</p>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInfraSubTab('roads');
                    goTo('infra');
                  }}
                  className="text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 hover:bg-[var(--surface-subtle)] cursor-pointer space-y-1"
                >
                  <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">3. Alertas y vías</p>
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">Cierres, ríos e INAMHI</p>
                  <p className="text-xs text-[var(--ink-secondary)]">5 alertas activas y 7 vías. TTL 6 h.</p>
                </button>
                <button
                  type="button"
                  onClick={() => goTo('reunification')}
                  className="text-left rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 hover:bg-[var(--surface-subtle)] cursor-pointer space-y-1"
                >
                  <p className="text-xs font-semibold text-[var(--ink-muted)]">4. Flujo protegido</p>
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">Personas (Fase 2)</p>
                  <p className="text-xs text-[var(--ink-secondary)]">Aislado de RSS, .lnd y APIs públicas.</p>
                </button>
              </div>

              <RoleWorkflowGuide
                activeRole={activeRole}
                onSelectRole={setActiveRole}
                onNavigate={(target) => {
                  if (target === 'directory') goTo('centers');
                  else if (target === 'infra') {
                    setInfraSubTab('roads');
                    goTo('infra');
                  } else if (target === 'governance') {
                    setInfraSubTab('governance');
                    goTo('infra');
                  } else if (target === 'news') {
                    setInfraSubTab('news');
                    goTo('infra');
                  } else if (target === 'donate') goTo('donate');
                  else if (target === 'volunteers') goTo('volunteers');
                  else if (target === 'verification') goTo('verification');
                  else if (target === 'reunification') goTo('reunification');
                  else if (target === 'reports') goTo('reports');
                  else goTo('stack');
                }}
              />

              <ConfigurableWidgetDeck
                centers={centers}
                editing={widgetsEditing}
                highlightedWidgetId={highlightedWidgetId}
                onToggleEditing={() => setWidgetsEditing((prev) => !prev)}
                onNavigateTab={(target) => {
                  if (target === 'donate') goTo('donate');
                  else if (target === 'volunteers') goTo('volunteers');
                  else if (target === 'news') {
                    setInfraSubTab('news');
                    goTo('infra');
                  } else if (target === 'reports') {
                    setReportsSubTab('explorer');
                    goTo('reports');
                  } else if (target === 'verification') goTo('verification');
                  else if (target === 'reunification') goTo('reunification');
                  else if (target === 'ontology') goTo('ontology');
                  else goTo('stack');
                }}
                onNavigateView={(view) => goTo(view as WorkspaceView)}
                onFocusCenter={(slug) => {
                  setActiveView('centers');
                  setExternalFocusRequest({ slug, openDrawer: true, nonce: Date.now() });
                }}
              />
            </div>
          )}

          {activeView === 'intake' && (
            <QuickIntakeHub
              actorRole={activeRole}
              onGoPhase2={() => goTo('reunification')}
              onOpenOntology={() => goTo('ontology')}
            />
          )}

          {activeView === 'timeline' && <ActivityTimelineHub />}

          {activeView === 'centers' && (
            <SiteDeckPreview
              quotaExceeded={false}
              onOpenPrivacy={() => setPrivacyOpen(true)}
              selectedProvince={selectedProvince}
              onSelectProvince={setSelectedProvince}
              activeRole={activeRole}
              infrastructureReports={infraReports}
              externalFocusRequest={externalFocusRequest}
              onCountsChange={handleCountsChange}
            />
          )}

          {activeView === 'infra' && (
            <div className="space-y-6">
              <div role="tablist" aria-label="Vías, alertas y gobernanza" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
                {(
                  [
                    { id: 'roads', label: 'Vías e infraestructura' },
                    { id: 'news', label: 'Alertas y noticias' },
                    { id: 'governance', label: 'Gobernanza y entidades' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={infraSubTab === t.id}
                    onClick={() => setInfraSubTab(t.id)}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      infraSubTab === t.id ? 'seg-btn-active' : 'seg-btn-idle'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {infraSubTab === 'roads' && (
                <InfrastructureReportsPanel
                  activeRole={activeRole}
                  onReportsUpdated={setInfraReports}
                />
              )}
              {infraSubTab === 'news' && (
                <TacticalNewsPanel
                  activeRole={activeRole}
                  onDonateForEmergency={(prov, emType) => {
                    setDonorPresetProvince(prov);
                    setDonorPresetEmergency(emType);
                    goTo('donate');
                  }}
                  onOpenReports={() => goTo('reports')}
                  onOpenVerification={() => goTo('verification')}
                />
              )}
              {infraSubTab === 'governance' && <GovernanceHub activeRole={activeRole} />}
            </div>
          )}

          {activeView === 'donate' && (
            <DonorPortalSection
              centers={centers}
              activeRole={activeRole}
              credentialRevision={credentialRevision}
              initialProvince={donorPresetProvince}
              initialEmergencyType={donorPresetEmergency}
              onFocusCenter={(slug) => {
                setActiveView('centers');
                setExternalFocusRequest({ slug, openDrawer: true, nonce: Date.now() });
              }}
            />
          )}

          {activeView === 'volunteers' && (
            <VolunteersHub
              activeRole={activeRole}
              centers={centers}
              initialSubTab={volunteerInitialTab}
            />
          )}

          {activeView === 'verification' && (
            <div className="space-y-6">
              <div role="tablist" aria-label="Herramientas de verificación" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
                <button
                  type="button"
                  role="tab"
                  aria-selected={verificationSubTab === 'sources'}
                  onClick={() => setVerificationSubTab('sources')}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                    verificationSubTab === 'sources' ? 'seg-btn-active' : 'seg-btn-idle'
                  }`}
                >
                  Repositorio de fuentes y cuarentena
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={verificationSubTab === 'desk'}
                  onClick={() => setVerificationSubTab('desk')}
                  className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                    verificationSubTab === 'desk' ? 'seg-btn-active' : 'seg-btn-idle'
                  }`}
                >
                  Mesa de fact-check y emergencias
                </button>
              </div>
              {verificationSubTab === 'sources' ? (
                <SourceRepositoryHub
                  activeRole={activeRole}
                  highlightedCode={highlightedSourceCode}
                  onClearHighlight={() => setHighlightedSourceCode(null)}
                />
              ) : (
                <FactCheckDesk activeRole={activeRole} onSelectRole={setActiveRole} />
              )}
            </div>
          )}

          {activeView === 'paquidermus' && <PaquidermusAppManager actorRole={activeRole} />}

          {activeView === 'mesh' && <UcantoMeshHub actorRole={activeRole} />}

          {activeView === 'federated' && <FederatedOpsHub actorRole={activeRole} />}

          {activeView === 'ontology' && <OntologyAtlasHub actorRole={activeRole} />}

          {activeView === 'reunification' && (
            <div className="space-y-6">
              <div className="border-b border-[var(--border-hairline)] pb-5 max-w-2xl space-y-2">
                <p className="text-xs font-medium text-[var(--accent)]">
                  Privacidad protegida, fuera de las listas y APIs públicas
                </p>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ink-primary)]">
                  Personas y mascotas (Fase 2)
                </h2>
                <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                  Los 3 casos protegidos del corte El Niño 2026 no se publican en línea de tiempo, CSV, RSS ni paquetes .lnd. Toda coincidencia requiere verificación humana de identidad.
                </p>
              </div>
              <ReunificationPhase2Deck activeRole={activeRole} />
            </div>
          )}

          {activeView === 'reports' && (
            <div className="space-y-6">
              <div role="tablist" aria-label="Herramientas de informes y datos" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
                {(
                  [
                    { id: 'explorer', label: 'Buscador y visor .lnd' },
                    { id: 'builder', label: 'Constructor a la medida' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={reportsSubTab === tab.id}
                    onClick={() => setReportsSubTab(tab.id)}
                    className={`px-4 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      reportsSubTab === tab.id ? 'seg-btn-active' : 'seg-btn-idle'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              {reportsSubTab === 'explorer' ? (
                <LndSemanticExplorer />
              ) : (
                <LndReportBuilder centers={centers} onOpenVerification={() => goTo('verification')} />
              )}
            </div>
          )}

          {activeView === 'stack' && (
            <div className="space-y-6">
              <div role="tablist" aria-label="Stack y documentación" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
                {(
                  [
                    { id: 'stack_env', label: 'Stack, ENV, Easypanel y LEAN' },
                    { id: 'docs', label: 'Invitación y colaboradores' },
                    { id: 'roadmap', label: 'Roadmap comunitario' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={stackSubTab === t.id}
                    onClick={() => setStackSubTab(t.id)}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      stackSubTab === t.id ? 'seg-btn-active' : 'seg-btn-idle'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {stackSubTab === 'stack_env' && (
                <StackLicensesEnvHub onNavigateView={(view) => goTo(view as WorkspaceView)} />
              )}
              {stackSubTab === 'docs' && (
                <CommunityDocsPage
                  onOpenApiTab={() => goTo('api')}
                  onJumpToView={(view) => {
                    if (view === 'help') goTo('home');
                    else if (view === 'verification') goTo('verification');
                    else if (view === 'reunification') goTo('reunification');
                    else if (view === 'reports') goTo('reports');
                    else goTo('stack');
                  }}
                  onOpenPrivacy={() => setPrivacyOpen(true)}
                />
              )}
              {stackSubTab === 'roadmap' && <CommunityRoadmapHub />}
            </div>
          )}

          {activeView === 'api' && (
            <ApiMcpHub
              activeRole={activeRole}
              onSelectRole={setActiveRole}
              onInspectConnector={(c) => setInspectedConnector(c)}
              onJumpToReports={() => goTo('reports')}
              onJumpToHelp={() => goTo('home')}
              initialTab={apiSubTab}
            />
          )}
        </main>

        <footer className="border-t border-[var(--border-hairline)] bg-[var(--surface-panel)] mt-8">
          <div className="max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[var(--ink-muted)]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium text-[var(--ink-primary)]">ayudaecuador.online</span>
              <span aria-hidden="true">·</span>
              <a href="https://entusideas.com" target="_blank" rel="noreferrer" className="hover:underline">
                entusideas.com
              </a>
              <span aria-hidden="true">·</span>
              <a href="https://github.com/the-shop/mitnc" target="_blank" rel="noreferrer" className="hover:underline">
                MITNC-1.0
              </a>
              <span aria-hidden="true">·</span>
              <a href="tel:911" className="hover:underline">Emergencias: ECU 911</a>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <a href="/.well-known/agent.json" target="_blank" rel="noreferrer" className="hover:underline">
                agent.json
              </a>
              <a href="/api/v1/public/centers.lnd" target="_blank" rel="noreferrer" className="hover:underline">
                centers.lnd
              </a>
              <a href="/api/v1/public/offline-pack.lnd" target="_blank" rel="noreferrer" className="hover:underline">
                offline-pack.lnd
              </a>
              <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer" className="hover:underline">
                OpenAPI
              </a>
              <button
                type="button"
                onClick={() => setPrivacyOpen(true)}
                className="hover:underline cursor-pointer"
              >
                Privacidad LOPDP
              </button>
              <span className="tabular-nums">
                {counts.pendingCenters + counts.pendingReports} pendientes
              </span>
            </div>
          </div>
        </footer>
      </div>

      <MobileTabBar
        activeView={activeView}
        menuOpen={mobileMenuOpen}
        onSelect={goTo}
        onOpenMenu={() => setMobileMenuOpen(true)}
      />

      <TacticalCommandModal
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        centers={centers}
        activeRole={activeRole}
        onSelectRole={setActiveRole}
        onFocusCenter={handleFocusCenter}
        onSelectProvince={(prov) => {
          setSelectedProvince(prov);
          goTo('centers');
        }}
        onNavigateSection={handleNavigateLegacySection}
        onInspectConnector={(c) => setInspectedConnector(c)}
        onOpenPrivacy={() => setPrivacyOpen(true)}
      />

      <ConnectorInspectorModal
        connector={inspectedConnector}
        onClose={() => setInspectedConnector(null)}
      />

      <LopdpPrivacyModal
        open={privacyOpen}
        onClose={() => setPrivacyOpen(false)}
      />

      <AccessibilityDrawer
        onOpenWidgetEditor={() => {
          goTo('overview');
          setWidgetsEditing(true);
        }}
      />
    </div>
  );
}
