import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  CloudOff,
  Cpu,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Users,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { ECUADOR_PROVINCES, type PreviewCenter } from '../types/sitedeck';
import WorkerClientHub from './WorkerClientHub';
import ListSkeleton from './shell/ListSkeleton';
import { curatorAuthHeaders } from '../lib/curatorSession';

type VolunteerSubTab = 'log' | 'register' | 'directory' | 'worker';

type VolunteerSkill =
  | 'logistica'
  | 'primeros_auxilios'
  | 'rescate'
  | 'transporte'
  | 'soporte_ti'
  | 'comunicacion'
  | 'verificacion'
  | 'veterinaria'
  | 'salud_mental'
  | 'cocina_albergue';

type VolunteerAvailability = 'inmediata' | 'fines_de_semana' | 'turnos_nocturnos' | 'remoto';

type ActivityCategory =
  | 'entrega_insumos'
  | 'registro_centro'
  | 'apoyo_medico'
  | 'rescate_apoyo'
  | 'verificacion_campo'
  | 'soporte_tecnico'
  | 'traslado'
  | 'tarea_equipo_voluntario'
  | 'otro';

interface PublicVolunteerProfile {
  id: string;
  code: string;
  display_name: string;
  province: string;
  canton: string;
  skills: VolunteerSkill[];
  availability: VolunteerAvailability;
  organization: string;
  registered_at: string;
  verified_hours: number;
  activities_count: number;
}

interface VolunteerActivityRecord {
  id: string;
  folio: string;
  chain_index?: number;
  volunteer_code: string;
  volunteer_display_name: string;
  worker_kind?: string;
  province: string;
  center_slug: string | null;
  category: ActivityCategory;
  summary: string;
  hours: number;
  status: 'pendiente_verificacion' | 'verificado' | 'rechazado';
  evidence_sha256: string | null;
  receipt_hash?: string;
  possible_duplicate_of_folio?: string | null;
  source_mode: 'online' | 'offline_sync';
  client_created_at: string;
  synced_at: string;
  verified_by_role: string | null;
  verified_note: string | null;
}

interface VolunteerSummary {
  total_volunteers: number;
  total_activities: number;
  verified_hours: number;
  provinces_covered: number;
}

interface QueuedVolunteerAction {
  idempotency_key: string;
  kind: 'register' | 'activity';
  created_at: string;
  payload: Record<string, unknown>;
  label: string;
}

const OFFLINE_QUEUE_KEY = 'ayudaec_offline_volunteer_queue';
const LAST_CODE_KEY = 'ayudaec_my_volunteer_code';
const VERIFIER_ROLES = new Set<TacticalRoleId>([
  'coordinator',
  'center_admin',
  'super_admin',
  'official_media',
]);

const SKILL_OPTIONS: Array<{ id: VolunteerSkill; label: string }> = [
  { id: 'logistica', label: 'Logística y acopio' },
  { id: 'primeros_auxilios', label: 'Primeros auxilios' },
  { id: 'rescate', label: 'Rescate y campo' },
  { id: 'transporte', label: 'Transporte / 4x4' },
  { id: 'soporte_ti', label: 'Soporte técnico / datos' },
  { id: 'comunicacion', label: 'Radio / comunicación' },
  { id: 'verificacion', label: 'Verificación de fuentes' },
  { id: 'veterinaria', label: 'Atención veterinaria' },
  { id: 'salud_mental', label: 'Acompañamiento psicosocial' },
  { id: 'cocina_albergue', label: 'Cocina y albergues' },
];

const AVAILABILITY_LABELS: Record<VolunteerAvailability, string> = {
  inmediata: 'Disponibilidad inmediata',
  fines_de_semana: 'Fines de semana',
  turnos_nocturnos: 'Turnos nocturnos',
  remoto: 'Apoyo remoto / datos',
};

const ACTIVITY_OPTIONS: Array<{ id: ActivityCategory; label: string }> = [
  { id: 'entrega_insumos', label: 'Entrega de insumos' },
  { id: 'registro_centro', label: 'Actualización de centro' },
  { id: 'apoyo_medico', label: 'Apoyo médico / triaje' },
  { id: 'rescate_apoyo', label: 'Apoyo a brigada de rescate' },
  { id: 'verificacion_campo', label: 'Verificación en terreno' },
  { id: 'soporte_tecnico', label: 'Soporte TI / mapas / RSS' },
  { id: 'tarea_equipo_voluntario', label: 'Aporte con PC o móvil' },
  { id: 'traslado', label: 'Traslado de carga' },
  { id: 'otro', label: 'Otra actividad' },
];

const ACTIVITY_LABEL_MAP = Object.fromEntries(
  ACTIVITY_OPTIONS.map((a) => [a.id, a.label])
) as Record<ActivityCategory, string>;

const SKILL_LABEL_MAP = Object.fromEntries(
  SKILL_OPTIONS.map((s) => [s.id, s.label])
) as Record<VolunteerSkill, string>;

function makeIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

function readQueue(): QueuedVolunteerAction[] {
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQueue(items: QueuedVolunteerAction[]): void {
  try {
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function readSavedCode(): string {
  try {
    return window.localStorage.getItem(LAST_CODE_KEY) || '';
  } catch {
    return '';
  }
}

function persistSavedCode(code: string): void {
  try {
    window.localStorage.setItem(LAST_CODE_KEY, code);
  } catch {
    // Ignore storage quota errors cleanly
  }
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('es-EC', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

interface VolunteersHubProps {
  activeRole: TacticalRoleId;
  centers: PreviewCenter[];
  initialSubTab?: VolunteerSubTab;
}

export default function VolunteersHub({
  activeRole,
  centers,
  initialSubTab = 'register',
}: VolunteersHubProps) {
  const [subTab, setSubTab] = useState<VolunteerSubTab>(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [queue, setQueue] = useState<QueuedVolunteerAction[]>(() =>
    typeof window === 'undefined' ? [] : readQueue()
  );
  const [volunteers, setVolunteers] = useState<PublicVolunteerProfile[]>([]);
  const [activities, setActivities] = useState<VolunteerActivityRecord[]>([]);
  const [summary, setSummary] = useState<VolunteerSummary>({
    total_volunteers: 0,
    total_activities: 0,
    verified_hours: 0,
    provinces_covered: 0,
  });
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'info' | 'error'; text: string } | null>(null);
  const [filterProvince, setFilterProvince] = useState('');
  const [filterSkill, setFilterSkill] = useState('');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);

  // Registration form
  const [fullName, setFullName] = useState('');
  const [regProvince, setRegProvince] = useState('Pichincha');
  const [regCanton, setRegCanton] = useState('');
  const [regOrg, setRegOrg] = useState('');
  const [regAvailability, setRegAvailability] = useState<VolunteerAvailability>('inmediata');
  const [regContact, setRegContact] = useState('');
  const [regSkills, setRegSkills] = useState<VolunteerSkill[]>(['logistica']);
  const [submittingReg, setSubmittingReg] = useState(false);

  // Activity log form
  const [actCode, setActCode] = useState<string>(() =>
    typeof window === 'undefined' ? '' : readSavedCode()
  );
  const [actName, setActName] = useState('');
  const [actProvince, setActProvince] = useState('Pichincha');
  const [actCenterSlug, setActCenterSlug] = useState('');
  const [actCategory, setActCategory] = useState<ActivityCategory>('entrega_insumos');
  const [actHours, setActHours] = useState('2');
  const [actSummary, setActSummary] = useState('');
  const [actHash, setActHash] = useState('');
  const [submittingAct, setSubmittingAct] = useState(false);

  const canVerify = VERIFIER_ROLES.has(activeRole);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const volParams = new URLSearchParams();
      if (filterProvince) volParams.set('province', filterProvince);
      if (filterSkill) volParams.set('skill', filterSkill);

      const actParams = new URLSearchParams();
      if (filterProvince) actParams.set('province', filterProvince);

      const [volRes, actRes] = await Promise.all([
        fetch(`/api/v1/volunteers?${volParams.toString()}`),
        fetch(`/api/v1/volunteers/activities?${actParams.toString()}`),
      ]);

      if (volRes.ok) {
        const volData = (await volRes.json()) as {
          volunteers?: PublicVolunteerProfile[];
          summary?: VolunteerSummary;
        };
        setVolunteers(Array.isArray(volData.volunteers) ? volData.volunteers : []);
        if (volData.summary) setSummary(volData.summary);
      }
      if (actRes.ok) {
        const actData = (await actRes.json()) as {
          activities?: VolunteerActivityRecord[];
          summary?: VolunteerSummary;
        };
        setActivities(Array.isArray(actData.activities) ? actData.activities : []);
        if (actData.summary) setSummary(actData.summary);
      }
    } catch {
      setNotice({
        kind: 'info',
        text: 'Sin conexión con el servidor. Puedes registrar tu participación y actividades localmente: se sincronizarán al volver a estar en línea.',
      });
    } finally {
      setLoading(false);
    }
  }, [filterProvince, filterSkill]);

  const flushQueue = useCallback(
    async (silentIfEmpty = false) => {
      const pending = readQueue();
      if (pending.length === 0) {
        if (!silentIfEmpty) {
          setNotice({ kind: 'info', text: 'No hay registros pendientes por sincronizar.' });
        }
        return;
      }

      setSyncing(true);
      const remaining: QueuedVolunteerAction[] = [];
      let syncedCount = 0;

      for (const item of pending) {
        const endpoint =
          item.kind === 'register' ? '/api/v1/volunteers' : '/api/v1/volunteers/activities';
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Idempotency-Key': item.idempotency_key,
            },
            body: JSON.stringify(item.payload),
          });
          if (res.ok) {
            syncedCount += 1;
            if (item.kind === 'register') {
              const data = (await res.json()) as { volunteer?: PublicVolunteerProfile };
              if (data.volunteer?.code) {
                setActCode(data.volunteer.code);
                persistSavedCode(data.volunteer.code);
              }
            }
          } else if (res.status >= 500) {
            remaining.push(item);
          } else {
            // Permanent validation error: drop and notify
            setNotice({
              kind: 'error',
              text: `Un registro en cola (${item.label}) fue rechazado por validación del servidor.`,
            });
          }
        } catch {
          remaining.push(item);
        }
      }

      saveQueue(remaining);
      setQueue(remaining);
      setSyncing(false);

      if (syncedCount > 0) {
        setNotice({
          kind: 'ok',
          text:
            remaining.length === 0
              ? `Sincronización completa: ${syncedCount} ${syncedCount === 1 ? 'registro enviado' : 'registros enviados'} sin duplicados.`
              : `Se enviaron ${syncedCount} registros; quedan ${remaining.length} en cola esperando conexión.`,
        });
        void loadData();
      } else if (remaining.length > 0 && !silentIfEmpty) {
        setNotice({
          kind: 'info',
          text: `Aún no hay respuesta del servidor. Tus ${remaining.length} registros siguen seguros en este navegador.`,
        });
      }
    },
    [loadData]
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void flushQueue(true);
    };
    const onOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [flushQueue]);

  const toggleSkill = (skill: VolunteerSkill) => {
    setRegSkills((prev) =>
      prev.includes(skill) ? prev.filter((s) => s !== skill) : [...prev, skill]
    );
  };

  const enqueueOffline = (item: QueuedVolunteerAction) => {
    const next = [...readQueue(), item];
    saveQueue(next);
    setQueue(next);
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);

    if (fullName.trim().length < 3) {
      setNotice({ kind: 'error', text: 'Ingresa tu nombre y apellido o alias (mínimo 3 caracteres).' });
      return;
    }
    if (regContact.trim().length < 5) {
      setNotice({
        kind: 'error',
        text: 'Indica un contacto privado (correo o teléfono) para coordinación. No se publica en abierto.',
      });
      return;
    }

    const idempotencyKey = makeIdempotencyKey('vol');
    const createdAt = new Date().toISOString();
    const payload = {
      full_name: fullName.trim(),
      province: regProvince,
      canton: regCanton.trim() || regProvince,
      organization: regOrg.trim() || 'Independiente',
      availability: regAvailability,
      skills: regSkills.length > 0 ? regSkills : ['logistica'],
      private_contact: regContact.trim(),
      idempotency_key: idempotencyKey,
      offline_created_at: createdAt,
    };

    setSubmittingReg(true);
    try {
      if (!isOnline) {
        enqueueOffline({
          idempotency_key: idempotencyKey,
          kind: 'register',
          created_at: createdAt,
          payload,
          label: `Alta voluntario (${fullName.trim()})`,
        });
        setFullName('');
        setRegContact('');
        setRegCanton('');
        setNotice({
          kind: 'info',
          text: 'Guardado sin conexión en este navegador. Se enviará automáticamente cuando vuelva internet.',
        });
        return;
      }

      const res = await fetch('/api/v1/volunteers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        volunteer?: PublicVolunteerProfile;
        message?: string;
        error?: string;
      };

      if (!res.ok) {
        setNotice({ kind: 'error', text: data.error || 'No se pudo completar el registro.' });
        return;
      }

      if (data.volunteer?.code) {
        setActCode(data.volunteer.code);
        persistSavedCode(data.volunteer.code);
      }
      setFullName('');
      setRegContact('');
      setRegCanton('');
      setNotice({
        kind: 'ok',
        text: data.volunteer
          ? `Registro confirmado. Tu código público es ${data.volunteer.code}. Guárdalo para registrar tus actividades en campo.`
          : data.message || 'Registro confirmado.',
      });
      void loadData();
    } catch {
      enqueueOffline({
        idempotency_key: idempotencyKey,
        kind: 'register',
        created_at: createdAt,
        payload,
        label: `Alta voluntario (${fullName.trim()})`,
      });
      setNotice({
        kind: 'info',
        text: 'El servidor no respondió. Guardamos tu registro en la cola local para sincronizarlo luego sin duplicados.',
      });
    } finally {
      setSubmittingReg(false);
    }
  };

  const handleLogActivity = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);

    if (actCode.trim().length < 3) {
      setNotice({
        kind: 'error',
        text: 'Ingresa tu código de voluntario (ej. VOL-EC-2026-XXXX) o alias.',
      });
      return;
    }
    if (actSummary.trim().length < 10) {
      setNotice({
        kind: 'error',
        text: 'Describe brevemente la actividad realizada (mínimo 10 caracteres).',
      });
      return;
    }

    const idempotencyKey = makeIdempotencyKey('act');
    const createdAt = new Date().toISOString();
    const parsedHours = Number.parseFloat(actHours);
    const payload = {
      volunteer_code: actCode.trim().toUpperCase(),
      volunteer_display_name: actName.trim() || undefined,
      province: actProvince,
      center_slug: actCenterSlug || null,
      category: actCategory,
      hours: Number.isFinite(parsedHours) ? parsedHours : 1,
      summary: actSummary.trim(),
      evidence_sha256: actHash.trim() || null,
      source_mode: isOnline ? 'online' : 'offline_sync',
      idempotency_key: idempotencyKey,
      client_created_at: createdAt,
    };

    setSubmittingAct(true);
    try {
      if (!isOnline) {
        enqueueOffline({
          idempotency_key: idempotencyKey,
          kind: 'activity',
          created_at: createdAt,
          payload: { ...payload, source_mode: 'offline_sync' },
          label: `Bitácora (${ACTIVITY_LABEL_MAP[actCategory]})`,
        });
        setActSummary('');
        setActHash('');
        setNotice({
          kind: 'info',
          text: 'Actividad guardada localmente sin conexión. Se enviará con su clave idempotente al recuperar internet.',
        });
        return;
      }

      const res = await fetch('/api/v1/volunteers/activities', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        activity?: VolunteerActivityRecord;
        message?: string;
        error?: string;
      };

      if (!res.ok) {
        setNotice({ kind: 'error', text: data.error || 'No se pudo registrar la actividad.' });
        return;
      }

      setActSummary('');
      setActHash('');
      persistSavedCode(actCode.trim().toUpperCase());
      setNotice({
        kind: 'ok',
        text: data.activity
          ? `Actividad registrada con folio ${data.activity.folio}. Queda pendiente de validación por un coordinador.`
          : data.message || 'Actividad registrada.',
      });
      void loadData();
    } catch {
      enqueueOffline({
        idempotency_key: idempotencyKey,
        kind: 'activity',
        created_at: createdAt,
        payload: { ...payload, source_mode: 'offline_sync' },
        label: `Bitácora (${ACTIVITY_LABEL_MAP[actCategory]})`,
      });
      setNotice({
        kind: 'info',
        text: 'Sin respuesta del servidor. La actividad quedó en tu cola local para sincronizar al recuperar señal.',
      });
    } finally {
      setSubmittingAct(false);
    }
  };

  const handleVerifyActivity = async (id: string, status: 'verificado' | 'rechazado') => {
    setVerifyingId(id);
    try {
      const res = await fetch(`/api/v1/volunteers/activities/${encodeURIComponent(id)}/verify`, {
        method: 'PATCH',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          status,
          note:
            status === 'verificado'
              ? 'Validado en revisión operativa.'
              : 'Rechazado por falta de detalle verificable.',
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setNotice({ kind: 'error', text: data.error || 'No tienes permiso para validar horas.' });
        return;
      }
      setNotice({
        kind: 'ok',
        text:
          status === 'verificado'
            ? 'Actividad marcada como verificada. Las horas se sumaron al resumen.'
            : 'Actividad marcada como rechazada.',
      });
      void loadData();
    } catch {
      setNotice({ kind: 'error', text: 'Error de red al validar la actividad.' });
    } finally {
      setVerifyingId(null);
    }
  };

  const filteredCenters = useMemo(() => {
    return centers.filter((c) => !actProvince || c.province === actProvince);
  }, [centers, actProvince]);

  return (
    <section aria-labelledby="volunteers-heading" className="space-y-6">
      {/* Header & Online/Offline sync strip */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
            Funciona con y sin conexión
          </p>
          <h2 id="volunteers-heading" className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Red de voluntarios y bitácora de campo
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Regístrate para apoyar donde más se necesita y documenta turnos o entregas incluso sin señal. Tu contacto permanece privado: solo se muestra tu primer nombre, inicial y código público.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-6 shrink-0">
          <dl className="flex items-center gap-6 text-left">
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Voluntarios</dt>
              <dd className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.total_volunteers}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Horas validadas</dt>
              <dd className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {summary.verified_hours}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">En cola local</dt>
              <dd className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {queue.length}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Connection status & manual sync bar */}
      <div
        role="status"
        aria-live="polite"
        className="surface-panel p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3 text-sm">
          {isOnline ? (
            <Wifi className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
          ) : (
            <CloudOff className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" aria-hidden="true" />
          )}
          <span className="text-slate-700 dark:text-slate-300">
            {isOnline
              ? queue.length > 0
                ? `En línea · ${queue.length} ${queue.length === 1 ? 'registro guardado localmente pendiente' : 'registros guardados localmente pendientes'} de subir.`
                : 'En línea · Los formularios también funcionan sin señal y se guardan en cola idempotente.'
              : `Sin conexión · Tus registros se guardan en este navegador (${queue.length} en cola) para sincronizar al volver la señal.`}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void flushQueue(false)}
            disabled={syncing || queue.length === 0}
            className="nb-btn px-3.5 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Sincronizar ahora ({queue.length})
          </button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-lg border px-4 py-3 text-sm ${
            notice.kind === 'ok'
              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
              : notice.kind === 'error'
                ? 'border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                : 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/70 text-slate-800 dark:text-slate-200'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Sub-navigation */}
      <div role="tablist" aria-label="Secciones de voluntariado" className="seg-bar flex flex-wrap items-center gap-1 w-fit">
        {(
          [
            { id: 'register', label: 'Registrarme', icon: UserPlus },
            { id: 'log', label: 'Bitácora de actividades', icon: ClipboardList },
            { id: 'worker', label: 'Equipo y autoría', icon: Cpu },
            { id: 'directory', label: 'Red pública', icon: Users },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(tab.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                active ? 'seg-btn-active' : 'seg-btn-idle'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Register */}
      {subTab === 'register' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={handleRegister} className="lg:col-span-2 surface-panel p-6 space-y-5">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Inscripción de voluntario
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Nombre y apellido o alias operativo *</span>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Ej. María Paredes"
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                />
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Organización o colectivo (opcional)</span>
                <input
                  type="text"
                  value={regOrg}
                  onChange={(e) => setRegOrg(e.target.value)}
                  placeholder="Independiente, brigada, universidad..."
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                />
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Provincia de cobertura *</span>
                <select
                  value={regProvince}
                  onChange={(e) => setRegProvince(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                >
                  {ECUADOR_PROVINCES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Cantón o sector</span>
                <input
                  type="text"
                  value={regCanton}
                  onChange={(e) => setRegCanton(e.target.value)}
                  placeholder="Ej. Quito, Guayaquil, Cuenca"
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                />
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Disponibilidad</span>
                <select
                  value={regAvailability}
                  onChange={(e) => setRegAvailability(e.target.value as VolunteerAvailability)}
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                >
                  {(Object.keys(AVAILABILITY_LABELS) as VolunteerAvailability[]).map((k) => (
                    <option key={k} value={k}>
                      {AVAILABILITY_LABELS[k]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Contacto privado (correo o WhatsApp) *</span>
                <input
                  type="text"
                  required
                  value={regContact}
                  onChange={(e) => setRegContact(e.target.value)}
                  placeholder="No se muestra al público"
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                />
              </label>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Áreas en las que puedes apoyar
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {SKILL_OPTIONS.map((skill) => {
                  const checked = regSkills.includes(skill.id);
                  return (
                    <label
                      key={skill.id}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                        checked
                          ? 'border-emerald-600 dark:border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30 text-slate-900 dark:text-slate-100'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSkill(skill.id)}
                        className="accent-emerald-700"
                      />
                      <span>{skill.label}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Módulo Fase 1. No comparte datos con Personas y mascotas.
              </p>
              <button
                type="submit"
                disabled={submittingReg}
                className="nb-btn nb-btn-primary px-5 py-2.5 text-xs cursor-pointer disabled:opacity-50"
              >
                {submittingReg
                  ? 'Guardando...'
                  : isOnline
                    ? 'Registrarme como voluntario'
                    : 'Guardar en cola offline'}
              </button>
            </div>
          </form>

          <aside className="surface-panel p-6 space-y-4 h-fit">
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
              <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Cómo protegemos tus datos</h3>
            </div>
            <ul className="space-y-3 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              <li>
                <strong className="text-slate-800 dark:text-slate-200">Sin PII en abierto:</strong> tu teléfono o correo nunca aparecen en la API pública, RSS ni paquetes <code className="font-mono">.lnd</code>.
              </li>
              <li>
                <strong className="text-slate-800 dark:text-slate-200">Offline primero:</strong> cada inscripción lleva una clave <code className="font-mono">Idempotency-Key</code> única para evitar duplicados cuando sincronizas con señal intermitente.
              </li>
              <li>
                <strong className="text-slate-800 dark:text-slate-200">Horas verificables:</strong> cualquier coordinador o medio acreditado puede validar tus actividades en bitácora.
              </li>
            </ul>
            {actCode && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-1">
                <p className="text-xs text-slate-500 dark:text-slate-400">Tu código guardado en este equipo</p>
                <p className="font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-400">{actCode}</p>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Tab 2: Activity Log */}
      {subTab === 'log' && (
        <div className="space-y-6">
          <form onSubmit={handleLogActivity} className="surface-panel p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Registrar actividad en bitácora
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Modo actual: {isOnline ? 'En línea' : 'Cola local sin conexión'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Código de voluntario o alias *</span>
                <input
                  type="text"
                  required
                  value={actCode}
                  onChange={(e) => setActCode(e.target.value)}
                  placeholder="VOL-EC-2026-XXXX"
                  className="nb-input w-full px-3 py-2 text-sm font-normal font-mono"
                />
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Nombre visible corto (opcional)</span>
                <input
                  type="text"
                  value={actName}
                  onChange={(e) => setActName(e.target.value)}
                  placeholder="Ej. María P."
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                />
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Tipo de actividad</span>
                <select
                  value={actCategory}
                  onChange={(e) => setActCategory(e.target.value as ActivityCategory)}
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                >
                  {ACTIVITY_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Provincia *</span>
                <select
                  value={actProvince}
                  onChange={(e) => setActProvince(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                >
                  {ECUADOR_PROVINCES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Centro asociado (opcional)</span>
                <select
                  value={actCenterSlug}
                  onChange={(e) => setActCenterSlug(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                >
                  <option value="">En terreno / sin centro específico</option>
                  {filteredCenters.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Duración (horas)</span>
                <input
                  type="number"
                  step="0.25"
                  min="0.25"
                  max="24"
                  value={actHours}
                  onChange={(e) => setActHours(e.target.value)}
                  className="nb-input w-full px-3 py-2 text-sm font-normal tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <label className="lg:col-span-2 block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Resumen verificable de la actividad *</span>
                <textarea
                  required
                  rows={3}
                  value={actSummary}
                  onChange={(e) => setActSummary(e.target.value)}
                  placeholder="Describe qué se entregó, verificó o coordinó (evita incluir datos personales de terceros)."
                  className="nb-input w-full px-3 py-2 text-sm font-normal"
                />
              </label>

              <label className="block space-y-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                <span>Hash SHA-256 de evidencia (opcional)</span>
                <input
                  type="text"
                  value={actHash}
                  onChange={(e) => setActHash(e.target.value)}
                  placeholder="Huella hexadecimal de acta o foto"
                  className="nb-input w-full px-3 py-2 text-xs font-normal font-mono"
                />
                <span className="block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  Útil para auditar actas desde apps móviles offline.
                </span>
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submittingAct}
                className="nb-btn nb-btn-primary px-5 py-2.5 text-xs cursor-pointer disabled:opacity-50"
              >
                {submittingAct
                  ? 'Registrando...'
                  : isOnline
                    ? 'Guardar en bitácora'
                    : 'Guardar offline para sincronizar'}
              </button>
            </div>
          </form>

          {/* Activity list */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Actividades recientes ({activities.length})
              </h3>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                {canVerify
                  ? `El rol ${activeRole} puede validar horas con su credencial activa.`
                  : 'Validar horas requiere credencial de Coordinador, Centro, Medio o Super admin.'}
              </span>
            </div>

            {loading ? (
              <ListSkeleton label="Cargando bitácora" className="space-y-3" rowClassName="surface-panel p-5 space-y-3" />
            ) : activities.length === 0 ? (
              <div className="surface-panel p-8 text-center space-y-1">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  Aún no hay actividades registradas en la bitácora
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No mostramos datos de prueba. Registra tu primera jornada arriba, con o sin internet.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {activities.map((act) => (
                  <article key={act.id} className="surface-panel p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div className="space-y-1">
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                          {act.folio} · {act.volunteer_code} · {act.volunteer_display_name}
                        </p>
                        <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {ACTIVITY_LABEL_MAP[act.category] || act.category} en {act.province}
                        </h4>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
                        <span className="tabular-nums font-medium text-slate-800 dark:text-slate-200">
                          {act.hours} h
                        </span>
                        <span
                          className={`font-medium ${
                            act.status === 'verificado'
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : act.status === 'rechazado'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {act.status === 'verificado'
                            ? 'Verificada'
                            : act.status === 'rechazado'
                              ? 'Rechazada'
                              : 'Pendiente de validación'}
                        </span>
                      </div>
                    </div>

                    <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                      {act.summary}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <time dateTime={act.client_created_at}>
                          {formatDateTime(act.client_created_at)}
                        </time>
                        <span>·</span>
                        <span>{act.source_mode === 'offline_sync' ? 'Sincronizada offline' : 'Registrada en línea'}</span>
                        {act.evidence_sha256 && (
                          <>
                            <span>·</span>
                            <span className="font-mono">sha256: {act.evidence_sha256.slice(0, 12)}</span>
                          </>
                        )}
                        {typeof act.chain_index === 'number' && act.receipt_hash && (
                          <>
                            <span>·</span>
                            <span className="font-mono">
                              recibo #{act.chain_index}: {act.receipt_hash.slice(0, 10)}
                            </span>
                          </>
                        )}
                        {act.possible_duplicate_of_folio && (
                          <>
                            <span>·</span>
                            <span className="text-amber-700 dark:text-amber-400 font-medium">
                              Posible duplicado de {act.possible_duplicate_of_folio}
                            </span>
                          </>
                        )}
                      </div>

                      {canVerify && act.status === 'pendiente_verificacion' && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={verifyingId === act.id}
                            onClick={() => void handleVerifyActivity(act.id, 'verificado')}
                            className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            Validar
                          </button>
                          <button
                            type="button"
                            disabled={verifyingId === act.id}
                            onClick={() => void handleVerifyActivity(act.id, 'rechazado')}
                            className="nb-btn px-3 py-1.5 text-xs inline-flex items-center gap-1 text-red-700 dark:text-red-400 cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            Rechazar
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Public volunteer directory (no PII) */}
      {subTab === 'directory' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2">
              <span>Provincia:</span>
              <select
                value={filterProvince}
                onChange={(e) => setFilterProvince(e.target.value)}
                className="nb-input px-2.5 py-1.5 text-xs"
              >
                <option value="">Todas</option>
                {ECUADOR_PROVINCES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-2">
              <span>Área:</span>
              <select
                value={filterSkill}
                onChange={(e) => setFilterSkill(e.target.value)}
                className="nb-input px-2.5 py-1.5 text-xs"
              >
                <option value="">Todas</option>
                {SKILL_OPTIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {loading ? (
            <ListSkeleton label="Cargando red de voluntarios" className="cq-grid-cards" rowClassName="surface-panel p-5 space-y-3" />
          ) : volunteers.length === 0 ? (
            <div className="surface-panel p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                No hay voluntarios registrados con esos filtros
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                El directorio empieza limpio y solo muestra personas reales inscritas. Nunca publicamos teléfonos ni correos.
              </p>
            </div>
          ) : (
            <div className="cq-grid-cards">
              {volunteers.map((vol) => (
                <article key={vol.id} className="surface-panel p-5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs text-slate-500 dark:text-slate-400">{vol.code}</p>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                        {vol.display_name}
                      </h3>
                    </div>
                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                      {vol.verified_hours} h
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {vol.canton}, {vol.province} · {vol.organization}
                  </p>
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                    {vol.skills.map((s) => SKILL_LABEL_MAP[s] || s).join(' · ')}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                    {AVAILABILITY_LABELS[vol.availability]} · {vol.activities_count} actividades
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Volunteer PC/Mobile Worker Client & Attribution Receipts */}
      {subTab === 'worker' && (
        <WorkerClientHub
          savedVolunteerCode={actCode}
          onActivityCreated={() => void loadData()}
        />
      )}
    </section>
  );
}
