# 14 - Endurecimiento de seguridad base

> Rama `fix/seguridad-base`, PR #25. Parte del trabajo de @vacagrande en el PR #13, integrado con su autoría, y cierra brechas que seguían abiertas en donaciones, intake y Fase 2. No incluye persistencia, rediseños, priorización ni Docker.

## 1. Regla común: el rol nace de la credencial

- `CURATOR_TOKENS` contiene hashes SHA-256 con formato `rol:hash`, nunca el token en claro.
- El servidor resuelve el actor con `Authorization: Bearer` o `X-Curator-Token`; también acepta la cookie de sesión firmada, ligada al hash del token.
- Un `actor_role` enviado en cuerpo o consulta se ignora. El selector de rol de la interfaz es cosmético y no autoriza.
- Sin credencial: 401. Con credencial válida pero sin permiso para la acción: 403. La auditoría registra el rol de la credencial.

| Rol con credencial | Cura intake | Cambia estado de donación o confirma por QR | Ve la cola completa de Fase 2 |
| --- | --- | --- | --- |
| `super_admin` | sí | sí | sí |
| `coordinator` | sí | sí | no |
| `official_media` | sí | no | sí |
| `field_reporter` | sí | sí | no |
| `center_admin` | no | sí | no |

Esta tabla resume solo los controles tocados por esta rama. Otras rutas editoriales, de fuentes, gobernanza, voluntariado e infraestructura conservan sus propios conjuntos de roles, aplicados con `requireRole`. El código es la fuente de verdad.

## 2. Donaciones verificables

### Registro

- `POST /api/v1/donations` sigue siendo público y devuelve `{ donation, delivery_code }`.
- `delivery_code` es aleatorio, de 8 caracteres, con alfabeto `23456789ABCDEFGHJKMNPQRSTUVWXYZ`; evita `0`, `1`, `I`, `L` y `O`.
- El código en claro solo se entrega en esa respuesta. El servidor guarda `sha256(folio:codigo)` en `delivery_code_hash`.
- `toPublicLot` elimina `private_contact_enc`, `delivery_code_hash`, `donor_name`, los nombres y notas del receptor, la huella de evidencia y las notas libres del historial. El código tampoco aparece en el listado público ni en el snapshot JSON en claro.
- Si se pierde el código, el equipo de entregas puede confirmar con su credencial. No hay recuperación del código para el donante.

### Qué es público y qué es interno

`GET /api/v1/donations` sin `include_private` devuelve el DTO público `DonationLot`:

- Identificadores y logística: `folio`, `actor_type`, `intent`, `category`, `item_description`, `quantity`, `origin_province`, destino, prioridad, estado, enlace corto y fechas.
- `history` solo contiene `{ status, timestamp }`; se eliminan todas las notas libres, que pueden contener nombres o teléfonos.
- `qr_confirmation`, cuando existe, solo contiene `{ confirmed_at, has_signature, source_mode }`. No incluye `receiver_name`, `receiver_note` ni `evidence_photo_sha256`.
- Nunca incluye `donor_name`, `private_contact_enc`, `delivery_code_hash` ni `delivery_code`.
- La búsqueda pública `q` solo compara folio, descripción del aporte, nombre del centro destino y provincia destino. No busca por nombre de donante ni de receptor, para no convertirse en un oráculo de identidad.

Estas reglas aplican también a la respuesta de creación, a la confirmación por QR y a la etiqueta de seguimiento.

`GET /api/v1/donations?include_private=true` es la vista interna del equipo de entregas:

- Exige `super_admin`, `coordinator`, `center_admin` o `field_reporter`. Sin credencial: 401. Rol ajeno como `official_media`: 403. Responde `Cache-Control: no-store, private`.
- Devuelve `StaffDonationLot`: agrega `donor_name`, historial con notas operativas y confirmación con `receiver_name`, `receiver_note` y huella de evidencia para conciliación.
- La búsqueda interna sí puede filtrar por nombre de donante o de receptor.
- Tampoco expone `private_contact_enc`, `delivery_code_hash` ni `delivery_code`; el contacto sigue cifrado y el código solo lo conserva el donante.
- Sin `include_private=true`, incluso una persona del equipo recibe únicamente el DTO público.

En la interfaz, la tabla pública muestra solo folio y datos logísticos. Al activar una credencial de entregas se recargan los lotes con nombres para la operación interna y la búsqueda cambia su texto de ayuda. Al cerrar sesión se descarta la vista interna y se vuelve a consultar el DTO público.

### Cambiar estado logístico

`PATCH /api/v1/donations/:folio/status` exige `requireDeliveryTeam`: `super_admin`, `coordinator`, `center_admin` o `field_reporter`. `official_media` no mueve entregas. El rol efectivo queda en la auditoría.

### Confirmar recepción

`POST /api/v1/donations/:folio/confirm-qr` exige una de dos pruebas:

1. `delivery_code` correcto para ese folio, con o sin guiones y en cualquier capitalización; o
2. credencial de una persona del equipo de entregas.

El folio es público y no basta. Código ausente, de otro lote o incorrecto devuelve 403; lote inexistente, 404. La comparación del hash usa `timingSafeEqual`.

- Misma `Idempotency-Key` sobre un lote ya confirmado: 200 con `deduplicated: true`.
- Intento nuevo sobre un lote ya `verificado`: 409.
- Lotes anteriores sin `delivery_code_hash`: solo los confirma el equipo.
- La recepción confirmada deja el lote en `verificado`; el flujo no cambió en esta rama.

### Etiqueta QR e interfaz

- `GET /api/v1/donations/:folio/qr` devuelve la etiqueta pública normal. Solo si recibe `X-Delivery-Code` válido genera el QR con el código dentro del fragmento: `#lote-FOLIO.CODIGO`. El fragmento no viaja al servidor y no se guarda en el enlace corto público.
- La interfaz muestra el código recién creado, permite copiarlo y lo imprime en la etiqueta mientras siga en memoria. No se escribe en `localStorage`; al recargar la página el donante debe tener su etiqueta o código guardados.
- El escáner pide código a quien recibe sin credencial y lo omite para el equipo autenticado. Acepta el código escrito o embebido en un enlace escaneado.
- La cola offline conserva el pendiente ante red caída, 401, 429 o 5xx. Un 403 o 409 se rechaza con aviso para revisar código o duplicado.

## 3. Personas y mascotas: superficie pública mínima

`GET /api/v2/reunification/cases`:

- Sin credencial de `super_admin` u `official_media` devuelve solo casos `active` o `potential_match`.
- No devuelve `pending_review`, `rejected`, `archived` ni `reunited`.
- `matches`, `claims` y `audit_logs` van vacíos.
- Oculta `photo_preview_url` salvo modo `visible`; las fotos pendientes de adultos y las de menores nunca salen por esta vía.
- Abrevia el nombre de personas reales no menores: «Ana María Pérez López» pasa a «Ana P.». Conserva nombres de mascotas y de registros sintéticos de demostración.
- Anula `review_note` y `reviewed_by_role`.
- El buscador `q` se evalúa después de abreviar y sanear, para no filtrar apellidos.
- `summary` público cuenta solo casos visibles; los pendientes, reclamos y coincidencias internos quedan en cero.
- Responde con `Cache-Control: no-store`.

Con credencial moderadora devuelve la cola completa, con `Cache-Control: no-store, private`. Otros roles autenticados, como `coordinator`, reciben la misma vista pública.

La retención purga cada hora los casos con `expires_at` vencido y elimina sus reclamos y coincidencias asociados. Sigue en memoria mientras no se integre persistencia.

### IA apagada por defecto

`POST /api/v2/reunification/analyze-photo` y `/api/v2/reunification/ai-match` responden 503 salvo `PHASE2_AI_ENABLED=true`. Sin esa variable, las fotos y descripciones de personas no salen hacia Gemini. Al habilitarla, sin `GEMINI_API_KEY` el proveedor tampoco se llama.

## 4. Intake curado

`GET /api/v1/intake`:

- Sin credencial de curación devuelve solo `curation_state=aprobado`, aunque se pida otra cola o `include_discarded=true`.
- En la respuesta pública `raw_text` queda vacío; `ocr_text`, `flyer_image_data_url`, `curator_note` e `idempotency_key` quedan en `null`.
- Los contadores públicos (`en_cola`, `por_confirmar`, `descartado`) quedan en cero; los flujos y `stale` cuentan solo aprobados visibles.
- El título, resumen redactado, provincia, dirección operativa, contacto público aprobado y fuentes siguen disponibles para los registros aprobados.
- Con credencial de `super_admin`, `coordinator`, `official_media` o `field_reporter` se recibe la cola completa y los contadores internos, con `Cache-Control: no-store, private`.
- `center_admin` no cura reportes: recibe solo la vista pública.

`POST /api/v1/intake/:id/action` exige credencial de curación para todas las acciones, incluidas `confirm_active`, `mark_needs_verification` y `approve`. Renovar vigencia o degradar una ficha cambia lo que ve la ciudadanía y ya no puede hacerlo cualquiera.

Interfaz: las vistas de revisión, ontología y Fase 2 envían la credencial activa al consultar datos y recargan al iniciar o cerrar sesión. Al cerrar una sesión real, la navegación vuelve a la vista pública para no dejar datos internos en pantalla.

## 5. Configuración y despliegue

- `CURATOR_TOKENS` y `SESSION_SECRET` son obligatorias para el trabajo del equipo. Sin la primera, toda acción protegida se rechaza.
- `PHASE2_AI_ENABLED=false` por defecto; está documentada en `.env.example` y en el catálogo `/api/v1/meta/env`.
### Secretos de producción

- `server/securitySecrets.ts` concentra la política. Con `NODE_ENV=production`, `assertProductionSecrets()` exige `LOPDP_HMAC_KEY`, `RECEIPT_SIGNING_KEY`, `PHASE2_CONTACT_KEY` y `SESSION_SECRET`.
- Cada valor debe tener al menos 32 caracteres, aportar entropía real y no ser un placeholder conocido ni un carácter repetido. El error de arranque nombra las variables problemáticas y su propósito, nunca imprime valores ni abre el puerto.
- `getLopdpHmacKey()` alimenta el HMAC de servidor, el cifrado de contactos de donaciones y gobernanza. Se conserva la derivación histórica `sha256(clave)` para no romper datos ya cifrados.
- `getReceiptSigningKey()` firma recibos de voluntarios y custodia federada; UCAN deriva su semilla Ed25519 de `RECEIPT_SIGNING_KEY`, que producción garantiza fuerte al validar el arranque.
- `getPhase2ContactKey()` usa `PHASE2_CONTACT_KEY` propia. Producción no reutiliza `LOPDP_HMAC_KEY` para Fase 2. Si había datos cifrados con la clave antigua, hay que conservar ese material o migrar antes de rotar.
- `getSessionSecret()` firma la cookie del equipo; sin ella producción no arranca. `CURATOR_TOKENS` sigue siendo opcional para levantar la app pública, pero sin credenciales válidas se rechazan las acciones del equipo y se emite una advertencia.
- En desarrollo o pruebas sin secretos configurados se usan valores explícitos de desarrollo y se avisa una vez por variable. Sin persistencia local son efímeros por proceso; con persistencia de desarrollo activa se derivan valores solo-dev estables para no perder datos cifrados al reiniciar. Nunca se usa la cadena fija histórica `ephemeral-dev-donations-key`.
- Las claves deben conservarse y respaldarse. Rotar una clave sin plan de migración puede invalidar contactos cifrados, firmas de recibos, identidades UCAN o sesiones. La rotación automática y el descifrado autorizado quedan pendientes.

### Datos operativos

- La persistencia JSON y la vista interna contienen nombres de donante y receptor. El directorio de datos debe ser privado, escribible solo por el proceso Node y nunca público.
- Los datos existentes en memoria se pierden al reiniciar. Antes de reemplazar una instancia oficial, exportar o respaldar lo necesario y avisar que los lotes antiguos solo los confirma el personal.

## 6. Cómo se verificó

- `npm run lint`: sin errores.
- `npm test`: 134 de 134 pruebas, incluidas las 62 aportadas por el PR #13, 12 de la base de seguridad, 4 de privacidad de donaciones y 12 de política y arranque con secretos.
- `npm run build`: correcto.
- GitHub Actions en el fork: Node 22 y 24, instalación congelada desde `bun.lock`, lint, pruebas y build en verde.
- Caja negra local con datos sintéticos: autorización de donaciones, códigos de entrega, búsqueda pública sin oráculo de nombres, DTO público e interno, cola privada de intake, moderación de Fase 2, vista pública saneada, bloqueo de IA por defecto y arranque fallido ante secretos ausentes o débiles.

Pruebas nuevas principales:

- `tests/secrets-policy.test.ts`: política pura de longitud, placeholders, valores repetitivos y diagnóstico sin revelar el valor.
- `tests/secrets-runtime.test.ts`: subprocesos reales de producción sin cada variable, rechazo de secreto débil, arranque con secretos fuertes, UCAN derivado de `.env` y valores de desarrollo efímeros o estables según persistencia.
- `tests/donations-privacy.test.ts`: DTO público sin nombres ni notas, búsqueda pública no inferencial, redacción en creación/confirmación/etiqueta y vista interna solo para roles de entregas.
- `tests/donations-security.test.ts`: código de un solo uso, hash, roles de entrega, QR, idempotencia y conflicto.
- `tests/donation-codes.test.ts`: lectura de etiquetas y formato del código.
- `tests/privacy-public.test.ts`: vistas públicas de Fase 2 e intake, cola con credencial y compuerta de IA.
- `tests/reunification-retention.test.ts`: purga de vencidos.
- `tests/authorization.test.ts`, `tests/ontology-atlas.test.ts` y `tests/persistence.test.ts`: ajustadas al nuevo contrato y ampliadas para persistir el hash y confirmar tras reinicio.

## 7. Límites abiertos

- Las notas libres que el personal humano escriba en la auditoría de gobernanza siguen una política propia; esta rama no redacta texto arbitrario escrito por un operador autorizado.
- La vista interna de entregas contiene nombres y debe tratarse como dato operativo sensible.
- Producción falla cerrada sin secretos fuertes, pero no existe todavía rotación automática de claves ni descifrado autorizado para contactos o pruebas privadas.
- Fase 2 no tiene descifrado recuperable en la app para revisar pruebas privadas.
- La persistencia es parcial y en archivos JSON; el resto de almacenes sigue en memoria.
- La IA de Fase 1 sigue disponible según su configuración y presupuesto.
- El reporte privado de vulnerabilidades de GitHub y `SECURITY.md` dependen del mantenedor; este PR mitiga riesgos, no activa esa función.
