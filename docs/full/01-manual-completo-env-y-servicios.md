---
title: Manual completo de variables ENV y uso por servicio
collection: docs
updated_at: 2026-12-22
phase2_safe: true
---

# Manual completo de variables de entorno y servicios

Esta guía complementa `docs/lean/02-variables-env.md` con ejemplos reales y pruebas de humo para **cada servicio** que solicita variables en `.env`.

## 1. Core y red (`PORT`, `NGINX_PORT`, `DEFAULT_APP_PORT`, `NODE_ENV`, `APP_URL`, `PUBLIC_APP_ORIGIN`, `DISABLE_HMR`)

```bash
# En Docker / Easypanel (producción)
NODE_ENV=production
PORT=3000
APP_URL=https://app.ayudaecuador.online
PUBLIC_APP_ORIGIN=https://app.ayudaecuador.online
DISABLE_HMR=true

# Verificar salud y tarjeta A2A
curl -s http://127.0.0.1:3000/api/v1/health | jq .
curl -s https://app.ayudaecuador.online/.well-known/agent.json | jq .
```

- `NGINX_PORT`: solo lo lee el servidor en producción cuando `PORT` está vacío (útil en Passenger/Nginx).
- `DISABLE_HMR=true`: evita errores de WebSocket cuando se ejecuta detrás de proxies HTTPS o iframes.

## 2. Seguridad, LOPDP Ecuador y firmas (`LOPDP_HMAC_KEY`, `RECEIPT_SIGNING_KEY`, `LOPDP_DPO_EMAIL`)

```bash
# Genera claves independientes de 64 hex chars
echo "LOPDP_HMAC_KEY=$(openssl rand -hex 32)"
echo "RECEIPT_SIGNING_KEY=$(openssl rand -hex 32)"
echo "PHASE2_CONTACT_KEY=$(openssl rand -hex 32)"
```

- **`RECEIPT_SIGNING_KEY`** garantiza que tu nodo Ed25519 (`did:key:z...`), tokens `ucan1.` y recibos de voluntariado sean verificables incluso tras reiniciar el contenedor.
- **`PHASE2_CONTACT_KEY`** y **`PHASE2_RETENTION_DAYS`** (default `30`, máximo `180`) aíslan criptográficamente el módulo de personas y mascotas desaparecidas.

## 3. Inteligencia Artificial y control de cuota (`GEMINI_API_KEY`, `AI_MAX_CALLS_PER_MIN`, `AI_MAX_CALLS_PER_HOUR`)

- `GEMINI_API_KEY` vive **únicamente en servidor** (en AI Studio: **Settings > Secrets**). Nunca uses prefijo `VITE_`.
- Límites por defecto: `12` llamadas/minuto y `80` llamadas/hora. Las rutas públicas deterministas siguen respondiendo aunque la cuota IA se alcance.

```bash
# Ejemplo: solicitar plan dinámico de reportes ontológicos (sin PII ni Fase 2)
curl -X POST http://127.0.0.1:3000/api/v1/ontology/reports/ai-plan \
  -H "Content-Type: application/json" \
  -d '{"goal":"Qué vías cerradas afectan a albergues en Manabí"}'
```

## 4. QR dinámicos y dominio propio (`REDIR_*`)

- Si no configuras `REDIR_API_KEY` ni `REDIR_OAUTH_ACCESS_TOKEN`, la app genera **QR SVG locales** sin depender de terceros.
- Para dominio propio: crea un registro DNS `CNAME qr -> cname.redir.page` y define `REDIR_BRANDED_DOMAIN=qr.ayudaecuador.online`.
- **Bloqueo Fase 2:** el proxy rechaza con `HTTP 403` cualquier intento de enviar casos de personas o mascotas desaparecidas a `redir.page`.

## 5. Paquidermus Index, auto-ontology-mcp y Atlas

```bash
# Consulta segura al proxy auto-ontology-mcp (lista blanca de 7 herramientas de lectura)
curl -X POST http://127.0.0.1:3000/api/v1/ontology/mcp/query \
  -H "Content-Type: application/json" \
  -d '{"tool":"search_terms","arguments":{"query":"via"}}'

# Sincronización del grafo Fase 1 hacia Atlas (o exportación local si ATLAS_API_URL está vacía)
curl -X POST http://127.0.0.1:3000/api/v1/ontology/atlas/sync \
  -H "Authorization: Bearer $CURATOR_TOKEN"
```

## 6. Bridges federados y extras (`CPANEL_PYTHON_BRIDGE_URL`, `BRIDGE_API_TOKEN`, `AG2_WORKER_*`, `SRI_MCP_*`, `APPRISE_API_URL`, `AUTHENTIK_ISSUER_URL`)

- **cPanel Python WSGI:** despliega únicamente código stdlib ligero (`/portable/cpanel-python/`). Jamás instales AG2 en hosting compartido.
- **AG2 Worker (VPS Easypanel):** solo lectura MCP y síntesis; firma webhooks con `AG2_WORKER_HMAC_SECRET`.
- **Apprise:** alertas P1 hacia Telegram/Signal/correo cuando entra un cierre vial crítico.
- **Authentik:** SSO opcional para curadores y admins (los contactos públicos de entidades verificadas siempre siguen abiertos sin login).
- **SRI MCP:** validación opcional de RUC únicamente cuando una entidad pide sello institucional; nunca obligatorio para acopios barriales.

## 7. Home público e infraestructura de documentación (`INSTATIC_*`, `EMDASH_*`)

- **Instatic (`3001`):** home rápido y estático en `ayudaecuador.online` (`/portable/easypanel-instatic/compose.yml`).
- **EmDash CMS (`4321`):** manuales completos con ejemplos y MCP nativo en `docs.ayudaecuador.online` (`/portable/easypanel-emdash/compose.yml`).
