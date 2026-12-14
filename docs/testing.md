# Testing

Tests unitarios con [Vitest](https://vitest.dev/), en backend y frontend. Cada test está junto al
archivo que prueba (`x.test.ts` en el backend, `x.test.js` / `x.test.jsx` en el frontend).

Los tests unitarios prueban la lógica que no depende de la base ni de servicios externos:
validaciones, cálculos y componentes. También las decisiones de un servicio cuando lo que usa se puede
reemplazar por algo simple (un repositorio falso, `fetch` falso, una carpeta temporal). Los de
integración del backend (más abajo) prueban la API, el SQL y los jobs contra una base real: lo que es
sobre todo SQL se prueba ahí, no con mocks de la base.

## Ejecutar

| Comando | Qué hace |
|---|---|
| `npm test` | Corre los tests unitarios una vez (en el frontend, solo los de lógica: los rápidos). |
| `npm run test:watch` | Los vuelve a correr al guardar. En el backend, `npm start` ya lo incluye. |
| `npm run test:ui` | Frontend: los tests de componentes y hooks, sobre un DOM simulado. |
| `npm run test:all` | Frontend: los dos grupos (lo que corre antes de versionar). |
| `npm run test:e2e` | Frontend: los tests end-to-end en Chromium contra el backend real (necesita Docker y `../backend`). |
| `npm run test:coverage` | Backend: cobertura de los unitarios y los de integración juntos (necesita Docker). |
| `npm run test:integration` | Tests de integración del backend (necesita Docker). |

En el backend, `npm run release` corre lint, typecheck y tests antes de versionar, y se detiene si
alguno falla. Los dos grupos están en `vitest.config.mts` como proyectos (`unit` e `integration`):
`npm test` corre `--project unit` y `npm run test:integration` corre `--project integration`.

### Cobertura del backend

Con `npm run test:coverage` (diciembre de 2026): 85,7 % de las líneas y 80,8 % de las ramas entre
los dos grupos. Los unitarios solos cubren el 27 %: casi toda la lógica pura (`*.util`, validators,
middlewares) está por encima del 90 %, y los repositorios, controllers y rutas quedan para los de
integración. Lo que queda sin cubrir son sobre todo los jobs (solo programan el cron y llaman a un
servicio que sí está probado), `bootstrap`, `server` y `config`.

## Backend

TypeScript, entorno Node. En `src/`:

| Archivo | Qué prueba |
|---|---|
| `shared/validation/common` | Schemas zod comunes: ids, listas de ids de formularios multipart, campos opcionales vacíos, rangos de fechas, versión de firmware. |
| `shared/middleware/validate` | El middleware de validación: guarda lo validado en `req.validated` y responde 400 con todos los campos inválidos. |
| `shared/middleware/errorHandler` | Status y cuerpo de cada tipo de error: `AppError`, multer (413), errores 4xx de Express, 500 sin detalles. |
| `shared/utils/positionHelper` | Distancia (haversine) y rumbo entre dos posiciones. |
| `shared/utils/escapeLike` | Escapado de comodines `%` y `_` en búsquedas `LIKE`. |
| `shared/utils/buildConditions` | Filtros de los repositorios: una condición por operador con los valores como parámetros, listas, nulos, y error ante columnas u operadores desconocidos. |
| `shared/db/types/geography` | Puntos y polígonos de PostGIS: longitud primero al escribir, `[latitud, longitud]` al leer, anillo cerrado y sin repetir el primer vértice. |
| `modules/identity/permission.util` | Matriz de permisos: todos los roles definidos, admin con todo, unión de varios roles, permisos extra por tipo de comando. |
| `modules/identity/authorize.middleware` | 403 sin el permiso, `authorizeAny` y error al arrancar si una ruta pide un permiso inexistente. |
| `modules/identity/authenticateUser.middleware` | Token de acceso: válido con los permisos de sus roles; 401 sin token, firmado con otra clave, vencido, con rol numérico o inválido. |
| `modules/identity/user.validator` | Roles de un usuario: default, sin repetir, rechazo de roles desconocidos y de la lista vacía. |
| `modules/livestock/cowPermission.util` | Permiso que pide cada campo del formulario de vaca: el collar aparte del resto. |
| `modules/identity/requestInfo.util` | IP y user agent que se guardan en la sesión: IPv4 dentro de IPv6, valores inválidos, caracteres de control. |
| `modules/identity/loginAttempts` | Límite de intentos fallidos: bloqueo por usuario e IP hasta que termina la ventana, otra IP no se bloquea, mayúsculas, bloqueo de una IP que prueba muchos usuarios, vuelta a cero con la contraseña correcta (solo del usuario), clientes sin IP, limpieza de contadores vencidos. |
| `modules/livestock/cow.validator` | Formulario de vaca: campos vacíos, quitar collar o categoría, sexo, grupos, imagen, fecha de nacimiento como día del calendario (sin hora, días inexistentes). |
| `modules/devices/collar.validator` | Alta de collar: MAC, versión de firmware, código LoRa. |
| `modules/devices/command.validator` | Comandos a collares: parámetros y sus rangos, campos de cada tipo de comando, destinatarios. |
| `modules/devices/commandRouting` | Gateway que entrega los comandos de un collar: mejor señal promedio, el anterior lo conserva si el otro no es claramente mejor, recepciones sin señal. |
| `modules/devices/battery.util` | Porcentaje de batería según el voltaje y nivel (ok, bajo, crítico). |
| `modules/devices/firmwareVersion.util` | Normalización de versiones de firmware a `X.Y.Z`. |
| `modules/monitoring/zone.validator` | Polígonos de zonas: vértice de cierre, mínimo de vértices, coordenadas fuera de rango. |
| `modules/monitoring/position.validator` | Mapa en vivo: 72 horas por defecto, hasta 30 días. |
| `modules/telemetry/rawRfMessage.util` | Mensajes del gateway: qué se guarda (valores de relleno a null, trama corrupta, voltaje del sueño legacy, campos extra en `data`, MAC normalizada), control de ubicación, intensidad de señal, nivel de batería con histéresis y precisión de la posición (`accuracy`, `qualityCode` según el firmware o HDOP). |
| `modules/telemetry/gatewayApiKey.util` | Clave de API de un gateway: aleatoria y larga, guardada como su sha256. |
| `modules/telemetry/rawRfMessage.validator` | Mensaje del gateway: hora de recepción si no trae reloj, campos de cada tipo, y rechazo de collar, coordenadas, fecha, trama o secuencia inválidos. |
| `modules/health/health.util` | Fin del retiro de una aplicación (también en tratamientos de varios días) y resumen de la historia: retiro vigente, último peso, refuerzos pendientes y vencidos, sin contar los anulados. |
| `modules/health/health.validator` | Eventos sanitarios de cada tipo: campos vacíos, refuerzo posterior a la vacunación, revisación con algún dato, condición corporal, fechas futuras; productos. |
| `modules/analytics/track.util` | Limpieza del recorrido para el dw: paradas con ruido del GPS sin distancia, saltos aislados, caminatas, huecos largos, minutos en movimiento y descanso por día, visitas a zonas con el borde ruidoso. |
| `modules/analytics/explorer` | Explorador: catálogo según permisos, joins solo de las dimensiones usadas, valores como parámetros (no en el SQL), orden y límite; validación de la consulta. |
| `modules/livestock/categoryRules.util` | Categoría por edad y castración: cortes de 12 y 24 meses, nunca retrocede, vaquillona → vaca manual, cambio de secuencia al castrar o anular. |
| `modules/environment/ndvi.util` | NDVI satelital: rangos a pedir (un año la primera vez, en tramos de 90 días; luego 15 días hacia atrás), imágenes con al menos la mitad de la zona despejada, días sin imagen. |
| `shared/utils/runInOrder` | Pasos asincrónicos uno después del otro, en orden. |
| `modules/telemetry/zoneEvents.util` | Eventos de zona de una vaca: salida del campo (solo si hay zonas generales) y regreso, entrada y salida de una zona de exclusión, cada uno con dos posiciones seguidas (no con una); estado de la vaca desde sus últimos eventos. |
| `modules/notifications/eventMessage.util` | Texto de cada notificación: vaca, collar, zona y hora del campo. |
| `modules/notifications/notification.validator` | Suscripción del navegador a las notificaciones: endpoint https y claves base64url. |
| `modules/environment/weather.util` | Sync del clima: cuántos días pedir, conversión de la respuesta de Open-Meteo, descarte del pronóstico. |
| `modules/fences/fenceProgram.util` | Archivo del vallado programado (formato de `fence_program.h`): bytes y sha256 idénticos a los vectores del firmware, redondeo de coordenadas, rechazo de archivos inválidos; qué vallado rige en cada momento (prioridad por tipo de regla, transiciones, días de un ciclo, cruce de medianoche), línea de tiempo de un día y transiciones de un período. |
| `modules/fences/fenceMessages.util` | Mensajes extendidos del firmware 6: estado del programa (subtipo 2) y salida o regreso al vallado (subtipo 3); resumen del estado del collar frente a la última versión publicada. |
| `modules/environment/ndvi.service` | Sync del NDVI (repositorio y cliente falsos): nada sin credenciales, un año en tramos la primera vez, desde unos días antes de la última imagen después, y una zona que falla no frena a las demás. |
| `modules/environment/copernicus.client` | Cliente de Copernicus (`fetch` falso): token reutilizado hasta un minuto antes de vencer, pedido de estadísticas en la proyección de la zona, errores del token y de la API con su respuesta, respuesta con otra forma. |
| `modules/livestock/image.service` | Fotos de vacas en una carpeta temporal: webp de hasta 800 px sin agrandar, borrado solo de nombres generados por el sistema dentro de su carpeta (rechazo de otras rutas y de `..`), imagen ya borrada, registro y limpieza de imágenes huérfanas (quedan solo las líneas que no se pudieron procesar). |
| `modules/telemetry/resend.util` | Huecos de secuencia a pedir al collar: hasta 4 mensajes, no después de un boot, el último recibido de menos de una hora, esperar un minuto, sin contar dos veces la misma transmisión. |

## Integración (backend)

Prueban la API y los jobs contra una base real: PostgreSQL 18 con PostGIS (la versión de producción) en
Docker. Cada corrida levanta un contenedor nuevo con los datos en memoria, carga `db_restore/schema.sql`
(producción), `db_restore/reference-data.sql` (datos de referencia y permisos de `ctapp`) y `db_restore/deploy.sql`, y lo borra al terminar.
Así también comprueban que `deploy.sql` aplica sobre el schema de producción.

- **Requisitos:** Docker. La primera vez descarga la imagen `postgis/postgis:18-3.6`.
- **Comando:** `npm run test:integration` (no forma parte de `npm test`).
- **Usuario de la app:** `ctapp`, solo con los permisos que le dan los scripts: un `GRANT` faltante
  en `deploy.sql` falla acá.
- **Requests:** a la app de Express con `supertest`, sin abrir un puerto.
- **Jobs:** se llaman directamente (procesar mensajes, entregar notificaciones), sin esperar al cron.
- **Servicios externos:** el envío de notificaciones (Web Push) es un mock: se verifica qué se mandaría.
  Open-Meteo y Copernicus responden con un `fetch` falso; lo demás (zonas, SQL, upserts) es real.
- **Aislamiento:** cada test empieza con las tablas vacías, menos los datos de referencia. Los archivos
  corren uno después del otro.

En `test/integration/`:

| Archivo | Qué prueba |
|---|---|
| `sessions` | Login (cookies, `/me` con permisos, mismo error para usuario o contraseña incorrectos, límite de intentos fallidos (429 aun con la contraseña correcta, otra IP sigue entrando, vuelta a cero al acertar), tokens viejos con rol numérico); refresh con rotación, dos pestañas a la vez, reuso de un token rotado (cierra la sesión entera), token vencido; logout; sesiones de un usuario (cerrar una, cerrar todas menos la propia); permisos de cada rol en la API y unión de varios roles; el último administrador, también con dos administradores quitándose el rol o borrándose a la vez. |
| `gateway` | Recepción con la clave del gateway (también revocado) y mensajes inválidos (el campo que falla); marcos dañados con valores fuera de rango, aceptados como corruptos; boot, diag y posiciones sin fix sin coordenadas; posiciones con su vaca y la zona más chica que las contiene; motivos de mensajes inválidos (repetido, movimiento imposible, fuera del área, collar desconocido); eventos de sueño y despertar, problemas del diag de firmware 4 y del de firmware 3, mensajes extendidos, eventos de un collar, listado de mensajes por fecha, niveles de batería con histéresis; salida y regreso al campo y entrada y salida de una zona de exclusión con dos posiciones seguidas, también entre lotes; notificaciones (una vez, con la vaca y el mapa, sin los regresos ni los eventos viejos, nada después de cerrar sesión, dispositivo dado de baja por el servicio, prueba); códigos distintos para collares creados a la vez; mensajes reenviados por un repetidor (se guarda quién los reenvió y cómo oyó al collar, el reenvío de una transmisión ya oída es duplicado, la señal de la posición es la del collar al repetidor). Precisión de las posiciones: la que manda el collar, el código de calidad leído según el firmware informado (también por un boot del mismo lote) o el HDOP; código fuera de rango (400). |
| `analytics` | Comportamiento de una vaca con sus anomalías (desvío más fuerte primero, días fuera del período); explorador de anomalías por desvío principal y de comportamiento por vaca. |
| `firmwares` | Placa y firmware del collar (el código del boot y la versión de su placa, también al subir el firmware después; la placa se conserva si un boot no la informa); firmwares solo documentados; código y versión únicos por placa; subir y quitar el binario (no durante un OTA); descarga del gateway por placa; OTA con el firmware de la placa de cada collar, el último de cada placa, rechazo si a una placa le falta, y el resultado de la instalación en el comando. Por la API: subida multipart con el nombre del archivo según placa, código y versión, quitar y volver a subir el binario, baja, archivo que no es de un ESP32, sin permiso (403). |
| `downlink` | Comandos para los gateways: la respuesta a un mensaje pide el poll (`pollAfter`) y trae las cancelaciones; el poll espera que lleguen las recepciones de los otros gateways y entrega cada collar por el gateway que mejor lo escucha (promedio de la última hora, el anterior lo conserva si es parecido); la cola libre (una zona ocupa 5); el `assignCode` en la respuesta al `join`; el OTA solo por un gateway con OTA; comandos descartados por cola llena o por no escuchar al collar (vuelven) o no admitidos por el gateway; el paso a otro gateway cuando el que lo tenía pierde una transmisión que otro escuchó (cancelación en el anterior; su resultado cuenta si el collar le respondió, y entonces se cancela en el nuevo), pero no mientras el collar duerme; las recepciones recientes no frenan el poll; el `assignCode` de nuevo si el collar vuelve a hacer `join`; los mensajes reenviados por un repetidor no piden el poll, no cuentan como escuchar al collar ni en la señal, no mueven un comando y no reciben el `assignCode` de un `join`. |
| `gatewayManagement` | Alta de gateways con la clave mostrada una sola vez (se guarda el hash, no se lista); edición y revocación (la clave deja de funcionar y vuelve al habilitarlo); clave nueva (la anterior deja de funcionar); 404 y 400; solo con `gateways:manage`. |
| `breeds` | Alta, listado, lectura y baja de razas; nombre repetido al crear y al renombrar (409); renombrar, también con el mismo nombre. |
| `cows` | Fecha de nacimiento: se guarda y devuelve el mismo día elegido (no un instante), rechazo de un instante, categoría por edad desde ese día. Collar de una vaca desde el collar: asignarlo, pasarlo a otra vaca (cada una pierde el suyo), dejarlo sin vaca, historial, permiso y 404. Listado; la baja libera el collar y una segunda baja o editar una vaca borrada da 404. Grupos: alta, edición y baja (las vacas salen del grupo), solo con `cows:write`. |
| `collars` | Código LoRa automático, MAC normalizada, código o MAC repetidos (también al editar), MAC inválida; edición (versión de firmware a `X.Y.Z`), listado, eventos; la baja saca el collar de su vaca y después todo da 404; solo con `collars:write`. |
| `health` | Vacunación con su retiro y el refuerzo en el resumen, tratamiento con retiro desde su último día, pesadas y revisaciones; producto de otro tipo, inactivo o inexistente; evento futuro (400), vaca inexistente (404), sin `health:write` (403); anulación con motivo (una vez). Castración: torito a novillito, una segunda castración (409), la anulación vuelve la categoría, rechazo en hembras. Productos: alta, edición, filtro de activos, nombre repetido. |
| `zones` | Alta (sin el vértice de cierre), lectura tal como se dibujó, edición y baja; filtro por tipo y tipos de zona; polígono que se cruza (moño), tipo inexistente, pocos vértices; sin permiso de escritura (403). |
| `positions` | Posiciones de un rango (hoy por defecto, rango invertido 400), la última de cada collar con antigüedad máxima, distancia recorrida por collar, detalle de una posición con vaca, collar, batería, señal y estado. |
| `dataWarehouse` | Carga del dw: una parada de 30 minutos y la caminata siguiente (distancia filtrada sin el último punto sin confirmar, y la cruda), actividad del día, batería diaria con la vaca del collar, dimensiones; una segunda corrida no duplica nada; registro de cada corrida en `etl_runs`; sin posiciones, nada. |
| `environment` | Clima: sin zonas no se pide (no se sabe dónde está el campo), se pide en el centro de las zonas, se guardan solo las horas pasadas con datos y se sirven por la API (404 sin datos, rango), una segunda sync pide desde el día anterior y actualiza; sesión requerida. NDVI: solo potreros y zonas generales (no exclusiones), proyección UTM de la zona, un año en 5 pedidos la primera vez y uno solo después. |
| `fencePrograms` | Vallado programado de un grupo: borrador con sus problemas (vértices de las zonas, transición entre vallados que no se tocan), vista previa de un día, publicación (archivo idéntico al de los vectores, servido al gateway con su tamaño, 404), entrega solo por un gateway con OTA, reemplazo de un programa pendiente, vacas en dos grupos con programa (422 al publicar, 409 al editar la vaca), versión 0 a la vaca que sale del grupo, cambio de collar, estado de cada collar y reenvío si informa otro programa, salida del vallado con el nombre del vallado; pedido de mensajes faltantes (una vez, esperando un minuto) y la antigüedad de una retransmisión. |

## Frontend

Dos grupos, en el mismo `vitest.config.js` (proyectos de Vitest):

- **Lógica** (`*.test.js`, `npm test`): funciones puras en Node, sin DOM. Son la mayoría de las reglas
  y corren en un par de segundos.
- **Componentes y hooks** (`*.ui.test.jsx` / `*.ui.test.js`, `npm run test:ui`): con Testing Library
  sobre happy-dom (un DOM simulado). El nombre del archivo decide el grupo y el entorno.

En `src/`:

### Lógica

| Archivo | Qué prueba |
|---|---|
| `shared/api/apiClient` | Cliente HTTP: validación de la respuesta con su esquema, renovación de la sesión al vencer el token (una sola vez, compartida), cuándo se cierra la sesión y cuándo no (servidor caído, sin red), mensajes de error traducidos (nunca el código del backend) y `errorMessage`. |
| `shared/lib/format/formatNumber` | Números con separadores de Argentina, decimales exactos, abreviados y sin valor. |
| `shared/lib/date/dateRange` | Rangos del historial: "Hoy" (mínimo 6 h), rangos móviles y fijos, desplazamiento, textos. |
| `shared/lib/date/dateHelper` | Tiempo transcurrido ("hace 5 min") y formatos de día, hora y fecha con hora en la hora del campo; días del calendario (`YYYY-MM-DD`) leídos como ese día y no el anterior, y escritos y leídos como dd/mm/aaaa; horas del día como hh:mm en 24 h. |
| `shared/lib/geo/geo` | Distancias, áreas de polígonos, rumbo como punto cardinal y formatos. |
| `widgets/map/lib/mapPoints` | Mapa: agrupación por collar, colores estables, recorridos y pesos del mapa de calor. |
| `entities/zone/model/zoneStyles` | Color de cada tipo de zona y conversión de zonas a GeoJSON. |
| `entities/behavior/model/behaviorSummary` | Comportamiento de una vaca: proporciones pesadas por el tiempo observado, de un día, días anómalos y días faltantes del período. |
| `entities/health-event/model/eventDisplay` | Cómo se muestra cada evento (título y datos según el tipo). |
| `features/draw-zone/lib/drawGuide` | Guía del dibujo con mira (pantallas táctiles): lados dibujados, el siguiente, el de cierre y los vértices. |
| `features/draw-zone/lib/snap` | Ajuste a las zonas vecinas al dibujar: el vértice más cercano antes que un lado, el punto más cercano de un lado, nada fuera de la tolerancia en píxeles. |
| `entities/fence-program/model/fenceProgram` | Vallado programado: solo los campos del tipo de cada regla, cuándo rige en palabras, problemas del borrador en palabras. |
| `features/push-notifications/lib/serverKey` | Clave del servidor (base64url) en bytes para suscribir el navegador, y si una suscripción se hizo con esa clave. |
| `entities/zone/model/zone` | Zonas: los puntos de la API (`[lat, lon]`) como anillo del mapa (`[lon, lat]`) y de vuelta. |
| `shared/lib/map-config/mapConfig` | Dónde arranca el mapa: el campo por defecto, la última posición del mapa en vivo, y sin almacenamiento o con datos rotos. |
| `entities/cow/model/cow` | Nombre para mostrar y edad de la vaca, contada desde el día de nacimiento. |
| `widgets/explorer/model/explorer` | Explorador: fechas de los períodos, armado de los gráficos (fecha en el eje, la otra dimensión como series, demasiadas series), escalas de los ejes, formatos y CSV. |
| `entities/viewer/model/permissions` | Permisos del usuario (`can`). |
| `widgets/navigation/model/navItems` | Opciones del menú que ve cada usuario según sus permisos. |
| `entities/collar/model/collarEvent` | Eventos del collar en palabras: problemas del diag de firmware 4 (aviso o resumen) y de firmware 3, encendido, mensaje extendido, resultado de OTA, salida y regreso al vallado programado, estado del programa. |
| `entities/collar/model/collar` | Nombre para mostrar del collar y de su firmware (versión, o el código mientras no está cargado). |
| `entities/command/model/command` | Comandos: nombres de los tipos, detalle del OTA (versión o la última de cada placa), estado de cada entrega y resultado de la instalación, cuándo se puede cancelar, resumen de la lista. |
| `entities/command/model/collarParams` | Parámetros del collar: horas en UTC y locales, y cómo se muestra cada valor. |
| `entities/firmware-version/model/firmware` | Nombre y tamaño para mostrar del firmware (o sin binario), el último instalable de cada placa y las versiones que tienen todas las placas. |
| `entities/gateway/model/gateway` | Nombre del gateway (o su id sin descripción) y si está revocado. |
| `pages/settings/commands/form/model/commandForm` | Formulario de comandos: validación, cuerpo del pedido según el tipo y qué comandos piden confirmación. |
| `shared/lib/user-agent/userAgent` | Descripción del dispositivo de cada sesión. |

### Componentes y hooks

| Archivo | Qué prueba |
|---|---|
| `app/routes/ProtectedRoute` | Rutas privadas: muestra la página con sesión, manda al login sin sesión y ofrece reintentar si no se pudo verificar. |
| `pages/login/ui/LoginPage` | Redirección después del login a la página pedida, o al mapa si ya hay sesión. |
| `pages/settings/cows/form/ui/CowFormPage` | Qué envía el formulario de vaca: sin cambios, quitar collar, imagen y grupos, sexo y categoría, fecha de nacimiento como dd/mm/aaaa enviada como el día escrito, y qué campos puede cambiar cada rol (veterinario sin collar, técnico solo el collar). |
| `pages/settings/cows/detail/ui/CowDetailPage` | Ficha de la vaca: datos (la fecha de nacimiento elegida, no el día anterior; la categoría con desde cuándo aparte), resumen sanitario y eventos; sin historia para quien no puede leerla; anular un evento con motivo; comportamiento de los últimos 30 días y días anómalos con sus motivos, sin pedirlo sin permiso de mapa. |
| `pages/settings/cows/new-event/ui/HealthEventFormPage` | Registro de un evento: productos según el tipo, solo los campos del tipo y números, producto obligatorio. |
| `entities/collar/ui/CollarEvents` | Eventos recientes del collar en palabras, y sin eventos. |
| `pages/settings/commands/form/ui/CommandFormPage` | Envío de un comando: tipos según los permisos, parámetros completados, zonas que entran en el collar, versión de firmware (solo las que tienen todas las placas de los collares), confirmación y faltantes. |
| `pages/settings/collars/form/ui/CollarFormPage` | La vaca del collar: la que lo lleva, sacarlo (aviso de a quién se le quita), ponérselo a una vaca que tiene otro (aviso), nada si no cambió, un collar nuevo puesto a una vaca una vez creado, sin permiso para cambiarla. |
| `pages/settings/commands/detail/ui/CommandDetailPage` | Detalle de un comando: estado por collar y cancelación con confirmación. |
| `pages/settings/firmwares/form/ui/FirmwareFormPage` | Alta de un firmware con su placa, con o sin binario, y rechazo del backend. |
| `pages/settings/gateways/form/ui/GatewayFormPage` | Alta de un gateway con la clave mostrada una vez antes de volver a la lista; revocación desmarcando "Habilitado"; clave nueva con confirmación, sin salir del formulario. |
| `shared/ui/form/FileField` | Elegir un archivo y rechazo de los que superan el límite. |
| `shared/ui/form/SelectField` | Select accesible: combobox con el nombre de su etiqueta (o `ariaLabel`), la opción elegida como contenido, obligatorio, lista de opciones asociada y la búsqueda: con el mouse se escribe apenas abre; en una pantalla táctil no toma el foco (el teclado taparía las opciones) hasta tocarla. |
| `shared/ui/form/FormField` | Label asociado al input y botón para mostrar la contraseña. |
| `shared/ui/form/DateField` | `DateField` y `TimeField`: fecha siempre como dd/mm/aaaa y hora como hh:mm en 24 h (sea cual sea el idioma del navegador): lo escrito con las barras puestas solas, sin valor mientras está incompleto o es imposible (error al salir del campo, el formulario no se envía), el calendario del navegador y un valor que cambia desde afuera; una hora imposible. |
| `shared/ui/form/ImageField` | Imagen actual, quitarla, reemplazarla y rechazo de archivos grandes o que no son imágenes. |
| `shared/ui/form/MultiSelectField` | Agregar y quitar selecciones; con la lista vacía, agregar muestra un segundo selector. |
| `shared/ui/entity-list-page/EntityListPage` | Pantalla de listado: búsqueda, botón de agregar según permiso, confirmación antes de eliminar y panel lateral (mapa). |
| `shared/lib/form/useEntityForm` | Formularios: alta vacía, carga de lo que se edita, validación, guardado y mensajes de error (de la API o del formulario). |
| `shared/lib/click-outside/useClickOutside` | Cierre de menús al tocar afuera, y nada mientras está cerrado. |
| `shared/ui/form/CheckboxGroupField` | Marcar y desmarcar opciones (los roles de un usuario), en orden, y opciones deshabilitadas. |
| `features/select-history-range/ui/RangePicker` | Selector de rango del historial: presets, rango personalizado, períodos anterior y siguiente. |
| `shared/lib/polling/usePolling` | Recarga periódica: pausa con la página oculta, recarga al volver, datos viejos (`stale`), errores. |
| `shared/lib/list/useEntityList` | Listados: carga, error y borrado con confirmación. |
| `shared/lib/list/useListSearch` | Búsqueda en listados: sin acentos ni mayúsculas, varios campos, máximo 8 resultados. |
| `features/push-notifications/model/usePushNotifications` | Notificaciones del dispositivo: sin soporte, iPhone sin instalar, bloqueadas, servidor sin claves, activas solo en esta sesión; activar (permiso, clave, reemplazo de una suscripción hecha con otra clave), desactivar, prueba y errores. |
| `widgets/explorer/ui/Explorer` | Explorador: consulta por defecto, gráfico y tabla, cambio de datos, números sin agrupar, rol sin datos para consultar. |

## End-to-end (frontend)

La app construida, en Chromium (Playwright), contra el backend real de `../backend` y una base
PostgreSQL 18 + PostGIS en Docker con el schema de producción, los datos de referencia y `deploy.sql`.
`e2e/global-setup.ts` levanta todo y lo borra al terminar:

- **Base:** un contenedor con los datos en memoria (nada en el disco).
- **Backend:** `../backend` tal cual, con solo el job de procesar mensajes (`JOBS`). No escribe nada
  en `../backend`: logs, imágenes y firmware van a una carpeta temporal.
- **App:** `vite build` y `vite preview` en https (las cookies son `secure`), con la API por su proxy,
  como en producción.

- **Requisitos:** Docker, `../backend` con sus dependencias y el navegador de Playwright
  (`npx playwright install chromium`, una vez; queda en `~/.cache/ms-playwright`).
- **Comando:** `npm run test:e2e` (~1 minuto). Un test que falla deja su traza en `e2e-results/`
  (`npx playwright show-trace <archivo>`) y el reporte en `e2e-report/`.
- **Datos:** cada test empieza con la base vacía y un administrador; prepara lo que necesita por la
  API y prueba por la pantalla solo el flujo que le toca.
- **Mapa:** los mosaicos satelitales se reemplazan por una imagen vacía (sin internet).

En `e2e/`:

| Archivo | Qué prueba |
|---|---|
| `sessions` | Login y vuelta a la página pedida, contraseña incorrecta, cerrar sesión desde el menú; un usuario de consulta ve los datos sin forma de cambiarlos; una página que el rol no puede usar lo devuelve al mapa; el administrador ve los usuarios. |
| `cows` | Alta de una vaca con collar, categoría y grupo, y su ficha; edición desde la ficha; borrado con confirmación; un error del backend mostrado en castellano (código de collar repetido); la fecha de nacimiento elegida, igual en la ficha y de vuelta en el formulario; en un teléfono, sacarle el collar a la vaca desde el collar, sin que la búsqueda del desplegable abra el teclado. |
| `health` | Vacunación con su retiro en el resumen y anulación con motivo (el retiro deja de contar); castración solo para machos. |
| `zones` | Dibujo de una zona con el mouse; en un teléfono (táctil emulado), con la mira: mover el mapa, agregar cada punto, cerrar. |
| `devices` | Subida de firmware (código repetido, archivo inválido); actualización enviada y seguida hasta que el gateway confirma; cambio de parámetros y cancelación; el encargado solo puede enviar comandos de zona. |
| `map` | Mensajes del gateway procesados por el backend: buscar la vaca en el mapa en vivo abre su posición; el enlace de una notificación abre el mapa en la vaca. |
| `fencePrograms` | Vallado programado de un grupo: dos vallados de zonas vecinas, una regla con transición, vista previa del día y publicación pendiente en el collar de la vaca del grupo. |

