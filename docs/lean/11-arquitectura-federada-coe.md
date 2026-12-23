# 11. Arquitectura Federada COE/OCHA (5 Capas)

Diseño optimizado para conectividad degradada, asimetría de cómputo y antifraude extremo a extremo.

## 1. Priorización por Capa
1. **MAIN** (`app.ayudaecuador.online`): autoridad criptográfica (`did:key` Ed25519), RBAC (6 roles), revocación CRL y auditoría encadenada.
2. **Subnodo Auxiliar cPanel** (PHP 8.4 / MariaDB 10.6 / 2 GB RAM / 30 Entry Processes): caché de archivo, sin Redis, lotes `<= 25` deltas, `flock` anti-estampida (`portable/cpanel-laravel/`).
3. **Bridge Python A2A + Paquidermus + `.lnd`**: normalización, deduplicación y partes operativos. **Bloqueado por diseño** para aprobar identidades o liberar carga crítica sin firma humana.
4. **Edge Extremo (PWA / Radio / SMS / LoRa)**: tramas compactas `AE1|prio|tipo|prov|nodo|seq|exp|resumen|hmac6` (`<= 160 B` SMS, `<= 220 B` LoRa) con respuesta `AE1ACK`.
5. **Última Milla QR y Mensajería Mediada**: cero teléfonos/WhatsApp personales expuestos; cadena de custodia SHA-256 + HMAC compatible con `redir.page / 66qrcode`.

## 2. Contratos de Sincronización (`POST /api/v1/federated/deltas/sync`)
- Campos obligatorios: `event_id`, `idempotency_key`, `origin_node_id`, `origin_layer`, `hlc` (`wall_ms`, `logical`, `node_id`), `entity_type`, `entity_id`, `prev_state`, `next_state`, `actor_did`, `actor_role`, `reason`, `payload_hash`.
- Reglas deterministas:
  - Idempotencia primero (`duplicate_ignored`).
  - `actor_role` vale solo hasta el rol de la credencial que envía el lote (`Authorization: Bearer`, ver `CURATOR_TOKENS`); sin credencial el evento entra como `public_user`.
  - Revocar exige un rol con permiso de revocación; si no, `rejected_rbac`.
  - Rechazo por desfase futuro `> 15 min` (`rejected_clock_skew`).
  - Estados terminales (`revoked`, `custody_closed`, `delivered_verified`) nunca se sobrescriben (`rejected_terminal_state`).
  - Deltas de `python_bridge` hacia identidad verificada o liberación crítica caen en `agent_quarantine`.

## 3. Triage COE/OCHA (SLA)
- `P1_vida_rescate`: 15 min (TTL 6 h)
- `P2_puentes_vias`: 60 min (TTL 6 h)
- `P3_agua_salud`: 120 min (TTL 12 h)
- `P4_refugio`: 240 min (TTL 24 h)
- `P5_insumos`: 480 min (TTL 48 h)

## 4. Modos de Fallo
- **Caída WAN**: subnodo pasa a `queue_only`, conserva outbox idempotente y sincroniza por lotes al recuperar enlace.
- **Saturación 30 Entry Processes**: caché estática ETag + `flock` + `queue:work --stop-when-empty --max-jobs=25 --max-time=50`.
- **Pérdida del bridge Python**: MAIN sigue operando con triage determinista P1–P5 y deduplicación por hash.
