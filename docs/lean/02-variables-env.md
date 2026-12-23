# 02 — Variables de entorno (ENV)

Ningún secreto va en Git ni en el código. Copia `.env.example` a `.env` local o decláralas en Easypanel / plataforma de despliegue.

## Core

- `PORT` (opcional, servidor): puerto HTTP de Express (`3000`).
- `NODE_ENV` (recomendada, servidor): `production` sirve `dist/` estático.
- `APP_URL` (recomendada, servidor): dominio público usado en QR, A2A Card y feeds.
- `DISABLE_HMR` (opcional, servidor): `true` desactiva WebSocket de hot reload detrás de proxies.

## Mapas e IA

- `VITE_GOOGLE_MAPS_API_KEY` (recomendada, cliente): clave pública restringida por dominio.
- `GEMINI_API_KEY` (opcional, servidor): triaje asistido; nunca auto-aprueba reportes.

## Seguridad y recibos

- `LOPDP_HMAC_KEY` (recomendada, servidor): 64 hex chars (`openssl rand -hex 32`) para auditoría.
- `RECEIPT_SIGNING_KEY` (recomendada, servidor): firma recibos encadenados de voluntarios.
- `LOPDP_DPO_EMAIL` (opcional, servidor): contacto institucional para solicitudes ARCO+.
- `CURATOR_TOKENS` (recomendada, servidor): hashes SHA-256 de tokens de curación (`rol:hash`). Roles: `super_admin`, `coordinator`, `official_media`, `field_reporter`, `center_admin`. Ninguna ruta autoriza con el `actor_role` del cliente; sin esta variable solo funcionan los envíos públicos.
- `SESSION_SECRET` (opcional, servidor): firma la cookie HttpOnly de sesión de curador.

## Paquidermus, QR e Instatic

- `PAQUIDERMUS_BASE_URL`, `PAQUIDERMUS_NAMESPACE`, `PAQUIDERMUS_MCP_URL`, `PAQUIDERMUS_MCP_TOKEN`, `PAQUIDERMUS_READ_TOKEN`.
- `REDIR_API_URL`, `REDIR_API_KEY` (solo Fase 1, nunca Fase 2).
- `INSTATIC_PUBLIC_URL`, `INSTATIC_PORT` (`3001`), `INSTATIC_STORAGE_PATH` (`/app/storage`).

## Persistencia local

- `PERSISTENCE_DIR` (opcional, servidor): directorio de instantáneas JSON atómicas para donaciones, reportes ciudadanos, emergencias, vías y enlaces cortos. Por defecto `.data` en el directorio de trabajo. Usa una ruta privada, fuera de `public_html`, escribible por el proceso Node.
- `PERSISTENCE_DISABLED` (opcional, servidor): `1` desactiva la persistencia y deja los almacenes solo en memoria.

Los archivos se escriben con permisos `0600` y se reemplazan con rename atómico (temporal + rename). Si una instantánea está dañada se renombra a `.corrupt-<timestamp>` y el servidor arranca con los datos base. Las pruebas solo activan la persistencia si pasan `PERSISTENCE_DIR`.

Consulta el catálogo vivo en `GET /api/v1/meta/env`.
