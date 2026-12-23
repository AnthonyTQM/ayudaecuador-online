import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent } from 'react';
import { CheckCircle2, CloudOff, Eraser, QrCode, RefreshCw, Wifi } from 'lucide-react';
import { findDeliveryCode, findFolio, formatDeliveryCode } from '../lib/donationCodes';
import { curatorAuthHeaders } from '../lib/curatorSession';
import { DONATION_STATUS_LABELS, type DonationLot } from '../types/sitedeck';

const QR_QUEUE_KEY = 'ayudaec_offline_qr_queue';

interface QueuedQrConfirm {
  folio: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
}

function readQrQueue(): QueuedQrConfirm[] {
  try {
    const raw = window.localStorage.getItem(QR_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedQrConfirm[]) : [];
  } catch {
    return [];
  }
}

function saveQrQueue(q: QueuedQrConfirm[]) {
  try {
    window.localStorage.setItem(QR_QUEUE_KEY, JSON.stringify(q));
  } catch {
    // ignore quota errors
  }
}

async function hashFileSha256(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export default function QrDeliveryScanner({
  defaultFolio = '',
  isTeam = false,
  onConfirmed,
}: {
  defaultFolio?: string;
  /** El equipo confirma con su credencial; quien recibe sin cuenta, con el código impreso en la etiqueta. */
  isTeam?: boolean;
  onConfirmed?: (lot?: DonationLot) => void;
}) {
  const [folioInput, setFolioInput] = useState(defaultFolio);
  const [codeInput, setCodeInput] = useState('');
  const [receiverName, setReceiverName] = useState('');
  const [receiverNote, setReceiverNote] = useState('');
  const [photoName, setPhotoName] = useState('');
  const [photoSha256, setPhotoSha256] = useState('');
  const [hasStroke, setHasStroke] = useState(false);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [queue, setQueue] = useState<QueuedQrConfirm[]>(() => (typeof window === 'undefined' ? [] : readQrQueue()));
  const [syncing, setSyncing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmedLot, setConfirmedLot] = useState<DonationLot | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    if (defaultFolio) setFolioInput(defaultFolio);
  }, [defaultFolio]);

  const flushQueue = useCallback(async () => {
    const pending = readQrQueue();
    if (pending.length === 0) return;
    setSyncing(true);
    const left: QueuedQrConfirm[] = [];
    const rejected: string[] = [];
    let synced = 0;
    for (const item of pending) {
      try {
        const res = await fetch(`/api/v1/donations/${encodeURIComponent(item.folio)}/confirm-qr`, {
          method: 'POST',
          headers: curatorAuthHeaders({
            'Content-Type': 'application/json',
            'Idempotency-Key': item.idempotency_key,
          }),
          body: JSON.stringify({ ...item.payload, source_mode: 'offline_sync' }),
        });
        if (res.ok) synced += 1;
        else if (res.status >= 500 || res.status === 429 || res.status === 401) left.push(item);
        else rejected.push(item.folio);
      } catch {
        left.push(item);
      }
    }
    saveQrQueue(left);
    setQueue(left);
    setSyncing(false);
    if (rejected.length > 0) {
      setNotice({
        ok: false,
        text: `No se pudo confirmar ${rejected.join(', ')}. Revisa el código de entrega o si ya estaba confirmada.`,
      });
    } else if (synced > 0) {
      setNotice({ ok: true, text: `Sincronizadas ${synced} confirmaciones QR pendientes sin duplicados.` });
      onConfirmed?.();
    }
  }, [onConfirmed]);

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

  // Signature pad helpers
  const getPoint = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const { x, y } = getPoint(e);
    ctx.strokeStyle = '#1b201c';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPoint(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasStroke(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
  };

  const clearSignature = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  const exportCompactSignature = (): string | null => {
    if (!hasStroke || !canvasRef.current) return null;
    const dataUrl = canvasRef.current.toDataURL('image/png');
    return dataUrl.length <= 65_000 ? dataUrl : null;
  };

  const handlePhotoPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const digest = await hashFileSha256(file);
      setPhotoName(file.name);
      setPhotoSha256(digest);
    } catch {
      setNotice({ ok: false, text: 'No se pudo sellar la foto seleccionada.' });
    }
    e.target.value = '';
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const folio = findFolio(folioInput);
    if (!folio) {
      setNotice({ ok: false, text: 'Escribe el folio completo de la etiqueta. Se ve así: DON-EC-20261222-A1B2.' });
      return;
    }
    const deliveryCode = findDeliveryCode(codeInput) ?? findDeliveryCode(folioInput);
    if (!deliveryCode && !isTeam) {
      setNotice({ ok: false, text: 'Escribe el código de entrega de 8 caracteres. Está en la etiqueta, debajo del folio.' });
      return;
    }

    const idempotencyKey = `qr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
      delivery_code: deliveryCode ?? undefined,
      receiver_name: receiverName.trim(),
      receiver_note: receiverNote.trim() || undefined,
      signature_data_url: exportCompactSignature(),
      evidence_photo_sha256: photoSha256 || undefined,
      source_mode: isOnline ? 'online' : 'offline_sync',
      idempotency_key: idempotencyKey,
    };

    if (!isOnline) {
      const next = [...readQrQueue(), { folio, idempotency_key: idempotencyKey, payload }];
      saveQrQueue(next);
      setQueue(next);
      setNotice({ ok: true, text: `Sin señal: confirmación de ${folio} guardada offline para sincronizar al volver la red.` });
      setReceiverNote('');
      clearSignature();
      setPhotoName('');
      setPhotoSha256('');
      return;
    }

    setSubmitting(true);
    setNotice(null);
    setConfirmedLot(null);
    try {
      const res = await fetch(`/api/v1/donations/${encodeURIComponent(folio)}/confirm-qr`, {
        method: 'POST',
        headers: curatorAuthHeaders({ 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }),
        body: JSON.stringify(payload),
      });
      const d = (await res.json()) as { donation?: DonationLot; deduplicated?: boolean; error?: string };
      if (!res.ok) {
        setNotice({ ok: false, text: d.error || 'No se pudo confirmar la entrega por QR.' });
        return;
      }
      setConfirmedLot(d.donation || null);
      setNotice({
        ok: true,
        text: d.deduplicated
          ? `Entrega ${folio} ya estaba confirmada (evitado duplicado).`
          : `Entrega ${folio} verificada automáticamente por QR y auditada.`,
      });
      setReceiverNote('');
      clearSignature();
      setPhotoName('');
      setPhotoSha256('');
      onConfirmed?.(d.donation);
    } catch {
      const next = [...readQrQueue(), { folio, idempotency_key: idempotencyKey, payload }];
      saveQrQueue(next);
      setQueue(next);
      setNotice({ ok: true, text: `Servidor inaccesible: confirmación de ${folio} encolada localmente.` });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-labelledby="qr-scan-heading" className="surface-panel p-5 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-3.5">
        <div className="space-y-0.5">
          <h3 id="qr-scan-heading" className="text-base font-semibold text-[var(--ink-primary)] inline-flex items-center gap-2">
            <QrCode className="w-4 h-4 text-[var(--accent-ink)]" aria-hidden="true" />
            <span>Confirmar entrega por escaneo QR</span>
          </h3>
          <p className="text-xs text-[var(--ink-muted)]">
            Copia los datos de la etiqueta y escribe quién recibe. Si no hay internet, se guarda y se envía después.
          </p>
        </div>

        <div className="flex items-center gap-2.5 text-xs text-[var(--ink-muted)] shrink-0">
          {isOnline ? <Wifi className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" /> : <CloudOff className="w-4 h-4 text-amber-700" aria-hidden="true" />}
          <span className="tabular-nums">{queue.length} en cola</span>
          {queue.length > 0 && (
            <button type="button" onClick={() => void flushQueue()} disabled={syncing} className="nb-btn px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer">
              <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              Sincronizar
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-lg px-4 py-3 text-xs ${
            notice.ok
              ? 'surface-tinted'
              : 'border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200'
          }`}
        >
          <p className="font-medium inline-flex items-center gap-1.5">
            {notice.ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            <span>{notice.text}</span>
          </p>
          {confirmedLot && (
            <p className="mt-1 opacity-90">
              Estado actual: <strong>{DONATION_STATUS_LABELS[confirmedLot.status]}</strong> · {confirmedLot.target_center_name}
            </p>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Folio o enlace QR escaneado *</span>
              <input
                required
                value={folioInput}
                onChange={(e) => setFolioInput(e.target.value)}
                placeholder="DON-EC-20261222-A1B2 o enlace del QR"
                className="nb-input w-full px-3 py-2 text-xs font-mono"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Nombre de quien recibe *</span>
              <input
                required
                value={receiverName}
                onChange={(e) => setReceiverName(e.target.value)}
                placeholder="Responsable en bodega o comunidad"
                className="nb-input w-full px-3 py-2 text-xs"
              />
            </label>
          </div>

          {!isTeam && (
            <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
              <span>Código de entrega (debajo del folio) *</span>
              <input
                required
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                onBlur={() =>
                  setCodeInput((value) => {
                    const code = findDeliveryCode(value);
                    return code ? formatDeliveryCode(code) : value;
                  })
                }
                placeholder="K7QM-2P9D"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="nb-input w-full px-3 py-2 text-xs font-mono"
              />
              <span className="block text-[11px] font-normal text-[var(--ink-muted)]">
                También puedes pegar el enlace completo del QR escaneado: el código viaja después del folio.
              </span>
            </label>
          )}

          <label className="block space-y-1 text-xs font-medium text-[var(--ink-secondary)]">
            <span>Nota breve de recepción (opcional)</span>
            <input
              value={receiverNote}
              onChange={(e) => setReceiverNote(e.target.value)}
              placeholder="Ej. Cajas selladas, conteo completo en punto de acopio."
              className="nb-input w-full px-3 py-2 text-xs"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="nb-btn nb-btn-soft px-3 py-2 text-xs cursor-pointer">
              <span>{photoSha256 ? 'Cambiar foto de respaldo' : 'Adjuntar foto (sello SHA-256)'}</span>
              <input type="file" accept="image/*" capture="environment" onChange={handlePhotoPick} className="sr-only" />
            </label>
            {photoSha256 && (
              <span className="text-[11px] font-mono text-[var(--ink-muted)] truncate max-w-[260px]">
                {photoName} · sha256:{photoSha256.slice(0, 10)}…
              </span>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[var(--ink-secondary)]">Firma del receptor (opcional)</span>
            <button type="button" onClick={clearSignature} className="text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer">
              <Eraser className="w-3 h-3" aria-hidden="true" />
              Limpiar
            </button>
          </div>
          <canvas
            ref={canvasRef}
            width={420}
            height={130}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="w-full h-[112px] rounded-lg border border-[var(--border-strong)] bg-[#faf8f2] touch-none cursor-crosshair"
            aria-label="Área para firmar la recepción de la donación"
          />
          <button
            type="submit"
            disabled={submitting}
            className="nb-btn nb-btn-primary w-full py-2.5 text-xs cursor-pointer disabled:opacity-60"
          >
            {submitting ? 'Confirmando...' : isOnline ? 'Confirmar entrega verificada por QR' : 'Guardar confirmación offline'}
          </button>
        </div>
      </form>
    </section>
  );
}
