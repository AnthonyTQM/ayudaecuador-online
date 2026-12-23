# ayudaecuador.online

Plataforma cívica abierta para coordinar ayuda humanitaria verificada en Ecuador. Reúne centros de acopio y albergues, necesidades urgentes, vías y alertas, donaciones con trazabilidad QR, verificación periodística y un módulo aislado para personas y mascotas. Es complementaria al ECU 911.

- App: https://app.ayudaecuador.online
- Portada pública: https://ayudaecuador.online
- Documentación para colaboradores: [docs/DOCUMENTACION_COLABORADORES.md](docs/DOCUMENTACION_COLABORADORES.md)
- Controles de seguridad y donaciones verificables: [docs/lean/14-endurecimiento-seguridad-base.md](docs/lean/14-endurecimiento-seguridad-base.md)
- Licencia: [MITNC-1.0](LICENSE) (MIT con exclusión de Anthropic y Claude)

## Stack

- React 19, TypeScript, Vite 8 y Tailwind CSS 4.
- Express 4 en `server.ts`, ejecutado con `tsx` en desarrollo y Node en producción.
- PWA instalable con `vite-plugin-pwa`.
- Mapas con Google Maps Platform cuando hay clave; sin clave se usa un mapa OpenStreetMap.
- Pruebas con `node:test` y `tsx`.

## Inicio rápido

Requisitos: Node.js 20 o superior (recomendado 22 o 24). El repositorio versiona `bun.lock`; puedes usar `npm` o `bun`.

```bash
npm install
cp .env.example .env
npm run dev      # http://localhost:3000
npm run lint     # tsc --noEmit
npm test
npm run build
npm start
```

Con bun, los mismos pasos usan `bun install` y `bun run <script>`.

Sin claves externas la app arranca igual para consulta ciudadana, donaciones y reportes públicos. Las funciones de IA (Gemini), los QR dinámicos (redir.page) y el índice Paquidermus son opcionales. Las acciones del equipo exigen `CURATOR_TOKENS`; el selector de rol de la interfaz solo cambia la vista y no autoriza nada.

### Variables de entorno

Todas están documentadas en [.env.example](.env.example) y en [docs/lean/02-variables-env.md](docs/lean/02-variables-env.md). Las más relevantes:

| Variable | Ámbito | Para qué sirve |
| :--- | :--- | :--- |
| `PORT` | Servidor | Puerto HTTP. Por defecto `3000`. |
| `VITE_GOOGLE_MAPS_API_KEY` | Cliente | Activa Google Maps y Routes. Si falta, se usa OpenStreetMap. |
| `GEMINI_API_KEY` | Servidor | Análisis asistido de reportes. Opcional. |
| `SESSION_SECRET`, `CURATOR_TOKENS` | Servidor | `SESSION_SECRET` firma la cookie de sesión y es obligatoria en producción. `CURATOR_TOKENS` aporta credenciales por rol con hashes SHA-256, nunca tokens en claro. |
| `LOPDP_HMAC_KEY`, `RECEIPT_SIGNING_KEY` | Servidor | HMAC LOPDP, cifrado de contactos de Fase 1, recibos, custodia federada y semilla UCAN. Obligatorias en producción, estables y aleatorias. |
| `PHASE2_CONTACT_KEY` | Servidor | Clave independiente para contactos y pruebas privadas de Fase 2. Obligatoria en producción. |
| `PHASE2_AI_ENABLED` | Servidor | `false` por defecto. Solo `true` habilita enviar fotos o descripciones de personas a Gemini. |

En producción, con `NODE_ENV=production`, el servidor no arranca si faltan `LOPDP_HMAC_KEY`, `RECEIPT_SIGNING_KEY`, `PHASE2_CONTACT_KEY` o `SESSION_SECRET`, si tienen menos de 32 caracteres o si parecen valores de ejemplo. Genera cada una con `openssl rand -hex 32` y guárdalas en tu gestor de secretos. Cambiar una clave existente puede invalidar datos cifrados, firmas o sesiones. En desarrollo y pruebas se usan valores explícitos de desarrollo con advertencia; nunca se aceptan en producción.

Nunca subas tu `.env` ni claves reales al repositorio.

## Estructura

```text
server.ts                 Express, API REST, feeds, MCP, cabeceras de seguridad
server/                   Almacenes de datos y lógica de dominio
src/components/           Vistas de la app (mapa, donaciones, verificación, etc.)
src/data/                 Centros oficiales MTDH y Asamblea Nacional
src/types/                Tipos compartidos y taxonomía de eventos
tests/                    Pruebas de integración (autorización, privacidad, donaciones, ontología, persistencia)
docs/                     Guía de colaboradores, arquitectura y notas LEAN
public/                   PWA, iconos y datos base
cpanel_deploy/            Referencia de despliegue PHP / cPanel
```

## Datos y reglas

- Los centros base provienen del PDF oficial del MTDH y de la Asamblea Nacional; cada registro debe poder rastrearse a una fuente HTTPS.
- Ninguna IA publica por su cuenta: las emergencias, los veredictos y las altas de centros exigen revisión humana.
- El rol del equipo se toma exclusivamente de una credencial válida emitida en el servidor. Un `actor_role` enviado por el navegador se ignora.
- Las donaciones nuevas reciben un código de entrega aleatorio que se muestra una sola vez. El servidor guarda solo su hash. Cambiar el estado logístico exige credencial de `super_admin`, `coordinator`, `center_admin` o `field_reporter`; confirmar la recepción exige ese código o una de esas credenciales. Los lotes antiguos sin código solo los confirma el equipo.
- El seguimiento público de donaciones muestra folio, aporte, destino, estado y fechas. No incluye nombres de donante o receptor, notas libres del historial, huella de evidencia ni contactos cifrados, y la búsqueda pública no acepta nombres de personas. La vista interna con esos detalles operativos exige `include_private=true` y credencial del equipo de entregas; nunca devuelve el contacto cifrado ni el código o hash de entrega.
- La consulta pública de Fase 2 muestra únicamente casos activos ya revisados, sin fotos pendientes, notas internas ni auditoría. La cola completa requiere credencial de `super_admin` u `official_media`.
- La consulta pública de intake muestra únicamente registros aprobados y sin texto crudo, OCR, flyer ni notas de curaduría. La cola completa requiere credencial de curación. Renovar vigencia o degradar una ficha también exige esa credencial.
- El módulo de personas y mascotas sigue aislado de RSS, feeds públicos, donaciones y analítica. Los contactos operativos publicados por entidades verificadas son visibles; los datos personales se minimizan según la LOPDP de Ecuador.

## Limitaciones conocidas

- La persistencia en disco es parcial y usa instantáneas JSON para donaciones, reportes de intake, emergencias, verificaciones, vías y enlaces cortos. El resto de almacenes sigue en memoria. No sustituye una base de datos transaccional ni soporta varias instancias.
- Producción falla cerrada si faltan secretos fuertes. Aun así, la rotación de claves y el descifrado autorizado de contactos o pruebas privadas siguen pendientes; conserva los valores existentes y respáldalos. La vista interna de entregas y la persistencia JSON contienen nombres operativos: requieren credencial y volumen privado, nunca un directorio público.
- Las pruebas cubren autorización, privacidad, donaciones, ontología, persistencia y MCP. Faltan recorridos de navegador automatizados y pruebas de carga.
- La búsqueda de personas y mascotas usa datos de demostración mientras se define el protocolo operativo. El análisis con IA de Fase 2 está apagado salvo `PHASE2_AI_ENABLED=true`.
- La imagen Docker y la verificación de tipos estricta siguen pendientes de endurecimiento en los PR de despliegue y calidad.

## Contribuir

1. Lee [docs/DOCUMENTACION_COLABORADORES.md](docs/DOCUMENTACION_COLABORADORES.md).
2. Crea una rama descriptiva (`fix/...`, `feat/...`, `docs/...`).
3. Ejecuta `npm run lint`, `npm test` y `npm run build` antes de abrir el pull request.
4. Explica en el PR el problema, el cambio para el usuario y cómo probarlo.
5. No incluyas datos personales reales, capturas de víctimas ni credenciales.

Las ideas prioritarias están listadas en la documentación de colaboradores: persistencia, modo sin conexión, accesibilidad, conmutadores y pruebas.

## Licencia

Publicado bajo [MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/the-shop/mitnc). Permite usar, estudiar, modificar y desplegar el código conservando la atribución a entusideas.com. Excluye cualquier uso por parte de Anthropic, PBC y sus sistemas o modelos (incluidos Claude y Claude Code). Consulta el archivo [LICENSE](LICENSE).

Contacto: info@ayudaecuador.online.
