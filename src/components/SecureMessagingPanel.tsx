import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Flag, Lock, MessageSquare, Send, ShieldAlert } from 'lucide-react';
import type { TacticalRoleId } from '../data/tacticalCatalog';
import { readCuratorToken } from '../lib/curatorSession';

interface IdentitySession {
  sender_id: string;
  display_name: string;
  organization: string;
  role_declared: string;
  id_doc_masked: string;
}

interface ThreadMessage {
  id: string;
  sender_display: string;
  sender_org: string;
  body: string;
  sent_at: string;
}

interface MessageThread {
  id: string;
  folio: string;
  target_slug: string;
  target_name: string;
  subject: string;
  creator_display: string;
  creator_org: string;
  status: 'activo' | 'denunciado' | 'bloqueado';
  flag_reason: string | null;
  messages: ThreadMessage[];
}

const MODERATOR_ROLES = new Set<TacticalRoleId>(['super_admin', 'coordinator', 'official_media', 'center_admin']);

/** Citizen mode leaves out any staff session still open in this browser, so it never shows other people's threads. */
function messagingRequest(authToken: string, isModerator: boolean, json = false): RequestInit {
  const headers: Record<string, string> = json ? { 'Content-Type': 'application/json' } : {};
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const curatorToken = isModerator ? readCuratorToken() : '';
  if (curatorToken) headers['X-Curator-Token'] = curatorToken;
  return { headers, credentials: isModerator ? 'same-origin' : 'omit' };
}

export default function SecureMessagingPanel({
  activeRole,
  targetSlug,
  targetName,
}: {
  activeRole: TacticalRoleId;
  targetSlug: string;
  targetName: string;
}) {
  // Security rule: keep Bearer session token ONLY in React memory (never localStorage/sessionStorage).
  const [authToken, setAuthToken] = useState<string>('');
  const [session, setSession] = useState<IdentitySession | null>(null);
  const [threads, setThreads] = useState<MessageThread[]>([]);
  const [notice, setNotice] = useState('');

  // Identity form
  const [fullName, setFullName] = useState('');
  const [idDoc, setIdDoc] = useState('');
  const [org, setOrg] = useState('');
  const [roleDeclared, setRoleDeclared] = useState<'ciudadano' | 'empresa' | 'ong' | 'entidad_publica' | 'voluntario'>('ciudadano');

  // New message form
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  const isModerator = MODERATOR_ROLES.has(activeRole);

  const loadThreads = useCallback(async () => {
    if (!authToken && !isModerator) return;
    const res = await fetch(`/api/v1/messages/threads?target_slug=${encodeURIComponent(targetSlug)}`, messagingRequest(authToken, isModerator));
    if (res.ok) {
      const d = (await res.json()) as { threads?: MessageThread[] };
      setThreads(d.threads || []);
    } else if (res.status === 401) {
      setThreads([]);
      if (isModerator) {
        setNotice('Para moderar conversaciones activa primero tu credencial.');
      } else {
        setAuthToken('');
        setSession(null);
        setNotice('Tu identificación venció. Vuelve a identificarte para ver tus mensajes.');
      }
    }
  }, [authToken, isModerator, targetSlug]);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const handleVerifyIdentity = async (e: FormEvent) => {
    e.preventDefault();
    setNotice('');
    const res = await fetch('/api/v1/identity/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        full_name: fullName,
        id_document: idDoc,
        organization: org,
        role_declared: roleDeclared,
      }),
    });
    const d = (await res.json()) as { token?: string; session?: IdentitySession; error?: string };
    if (!res.ok || !d.token || !d.session) {
      setNotice(d.error || 'No se pudo verificar tu identidad.');
      return;
    }
    setAuthToken(d.token);
    setSession(d.session);
    setIdDoc('');
    setNotice(`Identidad verificada en sesión (${d.session.display_name}). Tu documento no se almacena en abierto.`);
  };

  const handleStartThread = async (e: FormEvent) => {
    e.preventDefault();
    if (!authToken) return;
    const res = await fetch('/api/v1/messages/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
      body: JSON.stringify({
        target_slug: targetSlug,
        target_name: targetName,
        subject,
        message: body,
      }),
    });
    const d = (await res.json()) as { error?: string };
    if (!res.ok) {
      setNotice(d.error || 'No se pudo enviar el mensaje.');
      return;
    }
    setSubject('');
    setBody('');
    setNotice('Mensaje enviado y registrado en el historial auditable.');
    void loadThreads();
  };

  const handleReply = async (threadId: string) => {
    const text = (replyDrafts[threadId] || '').trim();
    if (text.length < 2) return;
    const res = await fetch(`/api/v1/messages/threads/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      ...messagingRequest(authToken, isModerator, true),
      body: JSON.stringify({ message: text }),
    });
    if (res.ok) {
      setReplyDrafts((prev) => ({ ...prev, [threadId]: '' }));
      void loadThreads();
    } else {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      setNotice(d.error || 'No se pudo enviar la respuesta.');
    }
  };

  const handleFlag = async (threadId: string, status: 'denunciado' | 'bloqueado') => {
    const res = await fetch(`/api/v1/messages/threads/${encodeURIComponent(threadId)}/flag`, {
      method: 'PATCH',
      ...messagingRequest(authToken, isModerator, true),
      body: JSON.stringify({
        status,
        reason: status === 'bloqueado' ? 'Bloqueado por moderación preventiva.' : 'Denunciado por posible uso indebido.',
      }),
    });
    if (res.ok) {
      setNotice(status === 'bloqueado' ? 'Conversación bloqueada y auditada.' : 'Denuncia registrada en el historial de auditoría.');
      void loadThreads();
    } else {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      setNotice(d.error || 'No se pudo actualizar la conversación.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="surface-tinted p-3.5 text-xs flex items-start gap-2.5">
        <Lock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed">
          Por seguridad contra estafas, los teléfonos y WhatsApp personales nunca se publican. Toda coordinación queda trazada aquí dentro con identidad verificada.
        </p>
      </div>

      {notice && (
        <p role="status" aria-live="polite" className="text-xs font-medium text-[var(--accent-ink)]">
          {notice}
        </p>
      )}

      {!session && !isModerator ? (
        <form onSubmit={handleVerifyIdentity} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-4 space-y-3">
          <h4 className="text-xs font-semibold text-[var(--ink-primary)]">
            Paso 1: Identifícate antes de escribir a {targetName}
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Nombre y apellido *" className="nb-input px-3 py-2 text-xs" />
            <input required value={idDoc} onChange={(e) => setIdDoc(e.target.value)} placeholder="Cédula o RUC (solo hash) *" className="nb-input px-3 py-2 text-xs font-mono" />
            <input value={org} onChange={(e) => setOrg(e.target.value)} placeholder="Empresa / organización (opcional)" className="nb-input px-3 py-2 text-xs" />
            <select value={roleDeclared} onChange={(e) => setRoleDeclared(e.target.value as typeof roleDeclared)} className="nb-input px-3 py-2 text-xs">
              <option value="ciudadano">Ciudadano / donante</option>
              <option value="empresa">Empresa privada</option>
              <option value="ong">Fundación / ONG</option>
              <option value="voluntario">Voluntario</option>
              <option value="entidad_publica">Entidad pública</option>
            </select>
          </div>
          <button type="submit" className="nb-btn nb-btn-primary px-4 py-2 text-xs cursor-pointer">
            Verificar identidad para esta sesión
          </button>
        </form>
      ) : (
        session && (
          <form onSubmit={handleStartThread} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-canvas)] p-4 space-y-3">
            <p className="text-xs text-[var(--ink-muted)]">
              Identificado como <strong className="text-[var(--ink-primary)]">{session.display_name}</strong> ({session.organization}, ID {session.id_doc_masked})
            </p>
            <input required value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Asunto (ej. Coordinación de entrega de agua)" className="nb-input w-full px-3 py-2 text-xs" />
            <textarea required rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Escribe tu mensaje inicial para el gestor verificado..." className="nb-input w-full px-3 py-2 text-xs" />
            <button type="submit" className="nb-btn nb-btn-primary px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer">
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              Enviar mensaje trazable
            </button>
          </form>
        )
      )}

      {threads.length > 0 && (
        <div className="space-y-3">
          {threads.map((thr) => (
            <div key={thr.id} className="rounded-lg border border-[var(--border-hairline)] p-4 space-y-2.5 bg-[var(--surface-panel)]">
              <div className="flex flex-wrap items-start justify-between gap-2 text-xs">
                <div>
                  <span className="font-mono text-[var(--ink-muted)]">{thr.folio}</span>
                  <h5 className="font-semibold text-[var(--ink-primary)]">{thr.subject}</h5>
                  <p className="text-[var(--ink-muted)]">
                    <MessageSquare className="w-3 h-3 inline mr-1" aria-hidden="true" />
                    {thr.creator_display} · {thr.creator_org}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {thr.status !== 'activo' && (
                    <span className="font-medium text-red-700 dark:text-red-400 inline-flex items-center gap-1">
                      <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                      {thr.status}
                    </span>
                  )}
                  <button type="button" onClick={() => void handleFlag(thr.id, 'denunciado')} className="nb-btn px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer">
                    <Flag className="w-3 h-3" aria-hidden="true" />
                    Denunciar
                  </button>
                  {isModerator && thr.status !== 'bloqueado' && (
                    <button type="button" onClick={() => void handleFlag(thr.id, 'bloqueado')} className="nb-btn px-2 py-1 text-[11px] text-red-700 dark:text-red-400 cursor-pointer">
                      Bloquear
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-2 border-t border-[var(--border-hairline)] pt-2">
                {thr.messages.map((m) => (
                  <div key={m.id} className="text-xs bg-[var(--surface-subtle)] rounded-md px-3 py-2">
                    <span className="font-semibold text-[var(--ink-primary)]">{m.sender_display}</span>
                    <span className="text-[var(--ink-muted)]"> · {new Date(m.sent_at).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' })}</span>
                    <p className="text-[var(--ink-secondary)] mt-0.5">{m.body}</p>
                  </div>
                ))}
              </div>

              {thr.status !== 'bloqueado' && (
                <div className="flex gap-2">
                  <input
                    value={replyDrafts[thr.id] || ''}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [thr.id]: e.target.value }))}
                    placeholder="Responder en este hilo..."
                    className="nb-input flex-1 px-3 py-1.5 text-xs"
                  />
                  <button type="button" onClick={() => void handleReply(thr.id)} className="nb-btn nb-btn-soft px-3 py-1.5 text-xs cursor-pointer">
                    Responder
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
