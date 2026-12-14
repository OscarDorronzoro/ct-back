# API

## Información general

### URL base

La API está disponible bajo el prefijo `/api`.

En desarrollo:

`http://localhost:3000/api`

### Autenticación

Los endpoints protegidos requieren autenticación mediante un token JWT almacenado en una cookie `HttpOnly`.

El token es generado al iniciar sesión mediante `POST /api/auth/login` y es enviado al cliente mediante una cookie. El navegador incluye automáticamente esta cookie en las solicitudes posteriores a los endpoints protegidos.

El token no se expone mediante JavaScript del lado del cliente.

### Autorización

Cada endpoint pide un **permiso**. Los usuarios tienen uno o más **roles**, y cada rol agrupa
permisos: un usuario tiene la unión de los permisos de sus roles. La matriz está en el código
(`src/modules/identity/permission.constants.js`).

| Permiso | Admin | Encargado | Veterinario | Técnico | Consulta |
|---|:-:|:-:|:-:|:-:|:-:|
| `map:read`: posiciones, clima, zonas | ✓ | ✓ | ✓ | ✓ | ✓ |
| `cows:read`: vacas, grupos, razas, categorías | ✓ | ✓ | ✓ | ✓ | ✓ |
| `collars:read`: collares, comandos, firmwares | ✓ | ✓ | ✓ | ✓ | ✓ |
| `cows:write`: datos de la vaca, grupos, razas | ✓ | ✓ | ✓ | | |
| `cows:assignCollar` | ✓ | ✓ | | ✓ | |
| `health:read` | ✓ | ✓ | ✓ | | ✓ |
| `health:write`: eventos sanitarios | ✓ | | ✓ | | |
| `zones:write` | ✓ | ✓ | | | |
| `commands:send` | ✓ | ✓ | | ✓ | |
| `collars:write`: alta y configuración | ✓ | | | ✓ | |
| `firmware:manage`: archivos y OTA | ✓ | | | ✓ | |
| `gateways:manage`: gateways y sus claves | ✓ | | | ✓ | |
| `fences:manage`: vallado programado de los grupos | ✓ | ✓ | | | |
| `users:manage`: usuarios, roles y sesiones | ✓ | | | | |

Roles en la API: `admin`, `manager` (encargado), `veterinarian`, `technician`, `viewer` (consulta).

Algunas operaciones piden más de un permiso:

- **Comandos:** `commands:send` y además, según el tipo, `collars:write` (`params`, `resetParams`,
  `diag`, `reboot`) o `firmware:manage` (`ota`, `otaCancel`). Los comandos de zona no piden más.
- **Edición de una vaca:** cambiar el collar (`currentCollarId`) pide `cows:assignCollar`; el resto
  de los campos, `cows:write`.

Sin el permiso, la respuesta es `403`:

```json
{ "error": "FORBIDDEN", "message": "Missing permission: zones:write" }
```

Los permisos se calculan en cada pedido a partir de los roles del token, así que un cambio de roles
de un usuario aplica con su próximo token (15 minutos como máximo).

### Formato de respuesta

Las respuestas exitosas utilizan JSON.

## Errores

Los errores utilizan códigos de estado HTTP y una respuesta JSON con información sobre el error.
```json
{
  "error": "Mensaje de error"
}
```

Los datos de entrada (parámetros de ruta, query y body) se validan con zod antes de llegar al controller. Si no son válidos, la respuesta es `400` con el detalle de cada campo:
```json
{
  "error": "VALIDATION_ERROR",
  "message": "body.params.gpsOn: Too big: expected number to be <=3600",
  "issues": [
    { "path": "body.params.gpsOn", "message": "Too big: expected number to be <=3600" }
  ]
}
```

Las reglas que dependen de la base de datos (que exista la entidad, que el polígono sea válido, etc.) responden con su propio código y un detalle opcional:
```json
{
  "error": "INVALID_ZONE",
  "message": "the polygon is not valid (edges must not cross)"
}
```

Los errores del pedido que se detectan antes de llegar a la ruta usan el mismo formato:

| Caso | Status | `error` |
|---|---|---|
| Body JSON mal formado | 400 | `BAD_REQUEST` |
| Body de más de 10 MB | 413 | `PAYLOAD_TOO_LARGE` |
| Archivo más grande que el límite (imagen 5 MB, firmware 4 MB) | 413 | `LIMIT_FILE_SIZE` |
| Archivo en un campo no esperado | 400 | `LIMIT_UNEXPECTED_FILE` |

## Autenticación

### POST /api/auth/login

Autentica un usuario y devuelve un token JWT.

#### Request
```json
{
  "username": "usuario",
  "password": "contraseña"
}
```

#### Response
```json
{
  "id": 1,
  "username": "usuario"
}
```

#### Status
- 200 OK

#### Errores
- 401 Unauthorized: credenciales inválidas.
- 400 Bad Request: datos requeridos ausentes o inválidos.
- 429 Too Many Requests (`TOO_MANY_LOGIN_ATTEMPTS`): demasiados intentos fallidos. El encabezado
  `Retry-After` y el campo `retryAfter` del cuerpo indican los segundos que faltan para volver a
  intentar.

#### Límite de intentos

Se cuentan solo los intentos fallidos, en ventanas de 15 minutos:

- 5 por usuario desde una misma IP. Se cuenta por IP para que nadie pueda bloquear a un usuario
  fallando a propósito con su nombre. Un inicio de sesión correcto vuelve a cero esta cuenta.
- 20 por IP, para una dirección que prueba muchos usuarios.

Mientras está bloqueado, el pedido se rechaza antes de verificar la contraseña, aunque sea la
correcta. Los contadores están en memoria: un reinicio del backend los borra.

### GET /api/auth/me

Obtiene información del usuario actualmente autenticado, con sus roles y permisos. El frontend usa
`permissions` para mostrar solo lo que el usuario puede hacer.

#### Autenticación

Requerida.

#### Response

```json
{
  "user": {
    "id": 3,
    "username": "ana",
    "roles": ["veterinarian"],
    "permissions": ["map:read", "cows:read", "cows:write", "health:read", "health:write", "collars:read"]
  }
}
```

#### Status
- 200 OK
- 401 Unauthorized: usuario no autenticado.

### POST /api/auth/refresh

Rota el refresh token (cookie `refresh_token`) y emite un access token nuevo (cookie `auth_token`, 15 min).

#### Sesiones

Cada login crea una sesión (un dispositivo). Los refresh tokens de una sesión rotan en cada refresh; la sesión dura mientras se siga usando (cada token vence a los 30 días de emitido) o hasta que se revoca. El access token lleva la sesión en el claim `sid`.

- Se guardan la IP y el user agent de la sesión (al iniciar y en el último uso) y la IP de cada token.
- **Detección de reuso**: si llega un token ya rotado, alguien tiene una copia y se revoca la sesión entera.
- **Refresh concurrente**: un token rotado hace menos de 30 s (otra pestaña refrescó a la vez) responde 200 sin cookies nuevas: el navegador ya tiene las de la otra respuesta.
- Revocar una sesión (logout, admin, cambio de contraseña) no invalida el access token vigente: el dispositivo sale en su próximo refresh (menos de 15 min).

#### Response
```json
{ "message": "Token refreshed" }
```

`{ "message": "Token already refreshed" }` en el caso concurrente.

#### Status
- 200 OK
- 401 Unauthorized: token inválido, vencido, reusado o sesión revocada. Borra las cookies.

### POST /api/auth/logout

Revoca la sesión del refresh token y borra las cookies.

#### Status
- 204 No Content

## Cows

### GET /api/cows

Obtiene el listado de vacas.

#### Response

Devuelve una lista de vacas, cada una con sus `groups` actuales, `breed` (`{ id, name }`) y
`category` (`{ id, name, sex }`), o `null` si no tiene.

#### Status

- 200 OK

#### Errores

- 500 Internal Server Error: error al obtener las vacas.

### GET /api/cows/:id

Obtiene una vaca por su identificador, con sus datos resueltos para la ficha: `groups` (actuales),
`breed`, `category` y `collar` (`{ id, code }`), o `null` si no tiene.

#### Path parameters

- `id`: identificador de la vaca.

#### Response

Devuelve los datos de la vaca solicitada.

#### Status

- 200 OK

#### Errores

- 404 Not Found: la vaca no existe.
- 500 Internal Server Error: error al obtener la vaca.

### POST /api/cows

Crea una nueva vaca.

Permite enviar una imagen asociada a la vaca.

#### Request

Recibe los datos de la nueva vaca. Content-Type: multipart/form-data

Sexo y categoría:

- `sex`: `male` o `female`. Una vez cargado no se puede borrar, solo cambiar.
- `categoryId`: categoría (ver `GET /api/categories`). Vacío o `null` la quita. Requiere el sexo
  y debe ser una categoría de ese sexo; la base también lo exige.

Fecha de nacimiento:

- `birthDate`: `YYYY-MM-DD`, un día del calendario (no un instante con hora: 400). Se guarda y se
  devuelve igual, sin huso horario que la corra al día anterior. La edad para la categoría se cuenta
  desde ese día.

#### Response

Devuelve la vaca creada.

#### Status

- 201 Created

#### Errores

- 400 Bad Request: datos inválidos o incompletos.
- 400 Bad Request: `SEX_REQUIRED_FOR_CATEGORY` (categoría sin sexo) o `CATEGORY_SEX_MISMATCH`
  (la categoría es del otro sexo).
- 404 Not Found: `CATEGORY_NOT_FOUND`.
- 500 Internal Server Error: error al crear la vaca.

### PUT /api/cows/:id

Actualiza una vaca existente.

Permite actualizar la imagen asociada.

#### Path parameters

- `id`: identificador de la vaca. Content-Type: multipart/form-data

#### Request

Recibe los datos a actualizar, con los mismos campos que `POST /api/cows`. Al cambiar el sexo o la
categoría se valida el resultado: cambiar el sexo de una vaca con categoría requiere enviar también
una categoría de ese sexo (o quitarla).

#### Response

Devuelve la vaca actualizada.

#### Status

- 200 OK

#### Errores

- 400 Bad Request: datos inválidos o incompletos.
- 400 Bad Request: `SEX_REQUIRED_FOR_CATEGORY` o `CATEGORY_SEX_MISMATCH`.
- 404 Not Found: la vaca (también si ya fue borrada) o la categoría no existe.
- 500 Internal Server Error: error al actualizar la vaca.

### DELETE /api/cows/:id

Elimina una vaca.

#### Path parameters

- `id`: identificador de la vaca.

#### Status

- 204 No Content

#### Errores

- 404 Not Found: la vaca no existe o ya fue borrada (borrarla otra vez no cambia cuándo se borró).
- 500 Internal Server Error: error al eliminar la vaca.


## Collars

### GET /api/collars

Obtiene el listado de collares.

#### Response

Devuelve una lista de collares.

#### Status

- 200 OK

#### Errores

- 500 Internal Server Error: error al obtener los collares.

### GET /api/collars/:id

Obtiene un collar por su identificador.

#### Path parameters

- `id`: identificador del collar.

#### Response

Devuelve los datos del collar solicitado, con la vaca que lo lleva puesto (`cow`: `id`, `alias`,
`earTag`, o `null`).

#### Status

- 200 OK

#### Errores

- 404 Not Found: el collar no existe.
- 500 Internal Server Error: error al obtener el collar.

### GET /api/collars/:id/events

Últimos eventos del collar (encendidos, diagnósticos, batería, actualizaciones...), del más nuevo al
más viejo. `?limit=`: 1 a 200, 50 por defecto.

```json
[
  {
    "id": 812, "type": "diag", "cowId": 4, "occurredAt": "2026-12-06T10:00:00.000Z",
    "metadata": { "problems": 20, "problemDetail": 2, "problemCount": 3, "diagReason": "fault" }
  }
]
```

- 200 OK; 404 Not Found: el collar no existe.

### POST /api/collars

Registra un nuevo collar.

#### Request

Recibe los datos del nuevo collar. Todos los campos son opcionales.

- `code`: identificador usado en LoRa (1..255). Si no se envía, se asigna el primero libre.
- `mac`: MAC del collar (12 dígitos hexadecimales).
- `firmwareVersion`: versión `X.Y.Z` (`v1.0` se normaliza a `1.0.0`). Se actualiza sola cuando el collar informa su firmware.
- `description`.

El collar también se crea automáticamente cuando transmite un mensaje `join` (ver RF).

#### Response

Devuelve el collar creado.

#### Status

- 201 Created

#### Errores

- 400 Bad Request: datos inválidos o incompletos.
- 409 Conflict: `COLLAR_CODE_IN_USE`, `COLLAR_MAC_IN_USE` o `NO_FREE_COLLAR_CODE`.
- 500 Internal Server Error: error al crear el collar.

### PUT /api/collars/:id

Actualiza un collar existente.

#### Path parameters

- `id`: identificador del collar.

#### Request

Recibe los datos a actualizar: `code`, `mac`, `firmwareVersion`, `description` (mismo formato que en POST).

#### Response

Devuelve el collar actualizado. Incluye `params`: la última configuración confirmada por el collar.

#### Status

- 200 OK

#### Errores

- 400 Bad Request: datos inválidos o incompletos.
- 404 Not Found: el collar no existe o fue borrado.
- 500 Internal Server Error: error al actualizar el collar.

### PUT /api/collars/:id/cow

Cambia la vaca que lleva puesto el collar, desde el collar (por ejemplo, para sacarlo a reparar).
Requiere `cows:assignCollar`, como cambiar el collar desde la vaca, y hace lo mismo: la vaca que lo
tenía lo pierde y la que lo recibe pierde el suyo; queda en el historial de asignaciones y se
sincroniza su vallado programado.

#### Request

```json
{ "cowId": 8 }
```

`cowId`: la vaca, o `null` para dejarlo sin vaca.

#### Response

`{ "cow": { "id": 8, "alias": "Aurora", "earTag": "A-1" } }`, o `{ "cow": null }`.

#### Errores

- 400 Bad Request: `cowId` falta o no es un id.
- 403 Forbidden
- 404 Not Found: `COLLAR_NOT_FOUND` o `COW_NOT_FOUND`.

### DELETE /api/collars/:id

Elimina un collar.

#### Path parameters

- `id`: identificador del collar.

#### Status

- 204 No Content

#### Errores

- 404 Not Found: el collar no existe o ya fue borrado.
- 500 Internal Server Error: error al eliminar el collar.


## Positions

### GET /api/positions

Obtiene las posiciones registradas en un rango de fechas.

#### Query parameters

| Parámetro | Tipo | Default | Descripción |
|---|---|---|---|
| `dateFrom` | fecha ISO | inicio del día | Inclusive. Debe ser anterior a `dateTo`. |
| `dateTo` | fecha ISO | ahora | Exclusive. |
| `order` | `asc` / `desc` | `desc` | Por fecha, todos los collares mezclados: `desc` del más nuevo al más viejo, `asc` en el orden en que ocurrieron. |

#### Response

Devuelve una lista de posiciones. Campos calculados por el backend respecto de la posición
anterior del mismo collar:

| Campo | Descripción |
|---|---|
| `distanceToPrevious` | Metros desde la posición anterior. |
| `speed` | km/h, velocidad media desde la posición anterior. `0` si se movió menos de 10 m (el resto es ruido del GPS). `null` si pasaron menos de 30 s (por ejemplo, el mensaje `sleep` que llega justo después de una posición). |
| `heading` | Dirección del desplazamiento, en grados desde el norte (0 a 360). `null` si se movió menos de 10 m o pasaron menos de 30 s. |

La primera posición de cada collar no tiene estos valores.

`zoneId`: zona en la que estaba la vaca, según las zonas activas cuando llegó la posición. Si el
punto está en varias (un potrero dentro de una zona general), la más chica. `null` fuera de toda
zona. Editar o borrar una zona no cambia las posiciones ya registradas.

#### Status

- 200 OK

#### Errores

- 500 Internal Server Error: error al obtener las posiciones.

### GET /api/positions/distance

Distancia recorrida por cada collar en un rango: suma de las distancias entre posiciones
consecutivas dentro del rango. La distancia de la primera posición de cada collar no se cuenta,
porque viene de una posición anterior al rango.

El valor incluye el ruido del GPS: un collar quieto bajo árboles puede sumar alrededor de 1 km
por día.

#### Query parameters

| Parámetro | Tipo | Default | Descripción |
|---|---|---|---|
| `dateFrom` | fecha ISO | inicio del día | Inclusive. Debe ser anterior a `dateTo`. |
| `dateTo` | fecha ISO | ahora | Exclusive. |
| `collarId` | entero | todos | Solo ese collar. |

#### Response

```json
[
  { "collarId": 123, "positions": 172, "meters": 2672 }
]
```

Una fila por collar con posiciones en el rango.

#### Status

- 200 OK
- 400 Bad Request: `VALIDATION_ERROR`.

### GET /api/positions/latest

Última posición de cada collar activo (no eliminado), para el mapa en vivo. Un collar que dejó de transmitir sigue apareciendo con su última posición conocida, mientras no supere la antigüedad máxima.

#### Query parameters

| Parámetro | Tipo | Default | Descripción |
|---|---|---|---|
| `maxAgeHours` | entero 1..720 | 72 | Antigüedad máxima de la posición. Los collares sin posiciones en esa ventana no se devuelven. |

#### Response

Lista de posiciones (como `GET /api/positions`), una por collar.

#### Status

- 200 OK
- 400 Bad Request: `maxAgeHours` fuera de rango.

### GET /api/positions/:id

Obtiene el detalle de una posición, para mostrarlo al seleccionarla en el mapa.

#### Response

```json
{
  "position": { "id": 80917, "collarId": 128, "cowId": 6, "recordedAt": "...", "accuracy": 5, "signalStrength": 80, "distanceToPrevious": 13.1 },
  "collar": { "id": 128, "code": 128, "description": "...", "firmwareVersion": "1.0.0" },
  "cow": { "id": 6, "alias": "322", "earTag": "322", "imageUrl": null },
  "signal": { "rssi": -97, "snr": 1.75, "relay": null, "hdop": 1, "satellitesCount": null, "messageType": "pos", "integrity": "ok" },
  "battery": { "voltage": 3.83, "percent": 55, "level": "ok", "recordedAt": "..." },
  "state": { "status": "sleeping", "since": "...", "sleepMin": 60, "wakeExpectedAt": "..." }
}
```

- `battery`: lectura del mensaje de la posición o, si no tenía voltaje, la última anterior del collar
  (`recordedAt` indica de cuándo es). `percent` es una estimación según la curva de descarga medida en un ciclo completo de un collar
  (`scripts/battery_curve.sql`; 0 % es cuando el collar deja de funcionar, cerca de 3,30 V) y
  `level` (`ok`, `low`, `critical`) usa los umbrales configurados en el collar. `null` si no hay lecturas.
- `state`: estado del collar en el momento de la posición, según los eventos `sleep`/`wake`.
  `status`: `sleeping` o `awake`.
- `signal`: `rssi` y `snr` son del enlace del collar. Si el mensaje llegó por un repetidor, son de
  cómo lo escuchó el repetidor, y `relay` (`id`, `rssi`, `snr`) dice cómo escuchó el gateway al
  repetidor; si llegó directo, `relay` es `null`.
- `cow`, `collar` y `signal` pueden ser `null`.

#### Status

- 200 OK

#### Errores

- 400 Bad Request: id inválido.
- 404 Not Found: la posición no existe.

## Groups

### GET /api/groups

Obtiene el listado de grupos.

#### Response

Devuelve una lista de grupos.

#### Status

- 200 OK

#### Errores

- 500 Internal Server Error: error al obtener los grupos.

### GET /api/groups/:id

Obtiene un grupo por su identificador.

#### Path parameters

- `id`: identificador del grupo.

#### Response

Devuelve los datos del grupo solicitado.

#### Status

- 200 OK

#### Errores

- 404 Not Found: el grupo no existe.
- 500 Internal Server Error: error al obtener el grupo.

### POST /api/groups

Crea un nuevo grupo.

#### Request

Recibe los datos del nuevo grupo.

#### Response

Devuelve el grupo creado.

#### Status

- 201 Created

#### Errores

- 400 Bad Request: datos inválidos o incompletos.
- 500 Internal Server Error: error al crear el grupo.

### PUT /api/groups/:id

Actualiza un grupo existente.

#### Path parameters

- `id`: identificador del grupo.

#### Request

Recibe los datos a actualizar.

#### Response

Devuelve el grupo actualizado.

#### Status

- 200 OK

#### Errores

- 400 Bad Request: datos inválidos o incompletos.
- 404 Not Found: el grupo no existe.
- 500 Internal Server Error: error al actualizar el grupo.

### DELETE /api/groups/:id

Elimina un grupo.

#### Path parameters

- `id`: identificador del grupo.

#### Status

- 204 No Content

#### Errores

- 404 Not Found: el grupo no existe.
- 500 Internal Server Error: error al eliminar el grupo.

## Health

Historia clínica de las vacas: eventos cargados por una persona (vacunaciones, tratamientos,
revisaciones y pesajes) y el catálogo de productos. Leer requiere `health:read`; registrar, anular y
editar productos, `health:write`.

Los eventos **no se editan ni se eliminan**: uno equivocado se anula, con el motivo, y sigue en la
historia marcado como anulado. Para corregirlo se anula y se registra de nuevo.

**Retiro:** al registrar una vacunación o un tratamiento se calcula hasta cuándo la carne y la leche
no se pueden vender, con los días de retiro del producto, contados desde el último día de aplicación
(`durationDays`). Si después cambian los días del producto, los eventos ya registrados no cambian.

### GET /api/health/cows/:cowId

Historia clínica de una vaca, del evento más reciente al más antiguo (incluye los anulados), y un
resumen de lo que significa hoy, calculado sin los anulados.

```json
{
  "summary": {
    "withdrawal": { "meatUntil": "2026-11-10T12:00:00.000Z", "milkUntil": null },
    "lastWeight": { "kg": 412, "at": "2026-10-20T12:00:00.000Z" },
    "nextDoses": [
      { "product": { "id": 1, "name": "Aftosa", "type": "vaccine" }, "dueOn": "2027-04-20", "overdue": false, "eventId": 12 }
    ]
  },
  "events": [
    {
      "id": 12,
      "cowId": 8,
      "type": "vaccination",
      "occurredAt": "2026-10-20T12:00:00.000Z",
      "notes": null,
      "recordedBy": { "id": 3, "username": "ana" },
      "createdAt": "2026-10-20T12:05:00.000Z",
      "voided": null,
      "details": {
        "product": { "id": 1, "name": "Aftosa", "type": "vaccine" },
        "dose": "2 ml", "batch": "A12", "route": "subcutaneous", "nextDoseOn": "2027-04-20",
        "meatWithdrawalUntil": null, "milkWithdrawalUntil": null
      }
    }
  ]
}
```

- `withdrawal`: fin del retiro vigente más lejano, para carne y para leche (`null`: sin retiro).
- `nextDoses`: por vacuna, el refuerzo que pide su última vacunación; `overdue` si ya pasó.
- `voided`: `{ at, by, reason }` si el evento fue anulado.
- `details` según el tipo:

| Tipo | Campos |
|---|---|
| `vaccination` | `product`, `dose`, `batch`, `route`, `nextDoseOn` (fecha), `meatWithdrawalUntil`, `milkWithdrawalUntil` |
| `treatment` | `product`, `diagnosis`, `dose`, `route`, `durationDays`, `meatWithdrawalUntil`, `milkWithdrawalUntil` |
| `examination` | `finding`, `temperature` (°C), `bodyCondition` (1 a 5) |
| `weighing` | `weightKg` |

`route`: `subcutaneous`, `intramuscular`, `intravenous`, `oral`, `topical`, `intramammary`, `intranasal`.

#### Errores
- 403 Forbidden
- 404 Not Found: `COW_NOT_FOUND`.

### POST /api/health/cows/:cowId/events

Registra un evento. Body JSON con `type`, `occurredAt` (no puede ser futura), `notes` opcional y los
campos del tipo (los de `details` de la tabla anterior, con `productId` en lugar de `product`, y sin
los de retiro, que se calculan):

```json
{ "type": "treatment", "occurredAt": "2026-10-21T09:30:00Z", "productId": 2,
  "diagnosis": "Neumonía", "dose": "10 ml", "route": "intramuscular", "durationDays": 3 }
```

- `vaccination` y `treatment` requieren `productId`: un producto activo y de un tipo acorde (vacuna
  para vacunación; medicamento o antiparasitario para tratamiento).
- `nextDoseOn` debe ser posterior a la vacunación. `durationDays`: 1 a 365, default 1.
- `examination` necesita al menos un hallazgo, una medida o notas. `bodyCondition`: de 1 a 5, en pasos de 0,25 (3; 3,25; 3,5...).
- `weighing`: `weightKg` mayor a 0.

Devuelve `201` con `{ event }`, como en la historia.

#### Errores
- 400 Bad Request: `VALIDATION_ERROR`, `PRODUCT_INACTIVE`, `PRODUCT_TYPE_MISMATCH`.
- 403 Forbidden
- 404 Not Found: `COW_NOT_FOUND`, `PRODUCT_NOT_FOUND`.

### POST /api/health/events/:eventId/void

Anula un evento. Body: `{ "reason": "Cargado en la vaca equivocada" }`. Devuelve `{ event }`.

#### Errores
- 400 Bad Request: falta el motivo.
- 403 Forbidden
- 404 Not Found: `EVENT_NOT_FOUND`.
- 409 Conflict: `EVENT_ALREADY_VOIDED`.

### GET /api/health/products

Productos, por nombre. `?active=true`: solo los que se pueden usar en eventos nuevos.

```json
[
  { "id": 2, "name": "Ivermectina 1%", "type": "antiparasitic", "meatWithdrawalDays": 35, "milkWithdrawalDays": 0, "active": true }
]
```

`type`: `vaccine`, `drug` o `antiparasitic`.

### GET /api/health/products/:productId

Un producto. 404 `PRODUCT_NOT_FOUND` si no existe.

### POST /api/health/products

Crea un producto: `{ name, type, meatWithdrawalDays?, milkWithdrawalDays? }` (días: default 0).
Devuelve `201` con `{ product }`. 409 `PRODUCT_ALREADY_EXISTS` si el nombre ya existe.

### PUT /api/health/products/:productId

Actualiza `name`, `meatWithdrawalDays`, `milkWithdrawalDays` y/o `active`. El tipo no cambia, porque
los eventos registrados dependen de él. Los productos no se eliminan: se desactivan
(`active: false`) y dejan de ofrecerse en eventos nuevos.

## Analytics

Explorador de consultas sobre el `dw` (data warehouse liviano que carga un job cada hora). Cada
consulta combina piezas de un **catálogo** definido en el backend
(`src/modules/analytics/explorer.catalog.js`):

- **Datasets:** `activity` (actividad diaria), `zoneVisits` (uso de zonas), `stops` (descansos),
  `weather` (clima), `pasture` (NDVI de los potreros), `behavior` (comportamiento: descanso,
  pastoreo y desplazamiento), `anomalies` (días anómalos y su desvío principal), `health` (sanidad,
  requiere `health:read`) y `battery` (batería de los collares, requiere `collars:read`). El resto
  requiere `map:read`.

`behavior` y `anomalies` leen los resultados de los modelos de aprendizaje automático (`../ctml`),
que los recalcula una vez por día (`dw.fact_behavior_daily`, `dw.fact_activity_anomaly`).

El NDVI de los potreros y de la zona general lo trae un job diario de la Statistical API de Copernicus
Data Space (imágenes Sentinel-2): por cada imagen, la media, el mínimo y el máximo del índice en los
píxeles sin nubes, sombras ni agua; se guardan las imágenes en las que se vio al menos la mitad de la
zona. Requiere `COPERNICUS_CLIENT_ID` y `COPERNICUS_CLIENT_SECRET` en el `.env`; sin ellos el job no
hace nada.
- **Medidas** de cada dataset (agregaciones con su unidad) y **dimensiones** para agrupar y filtrar
  (fecha por día, semana o mes; vaca, sexo, raza, categoría, rodeo; zona; lluvia y temperatura del día…).

El SQL se arma solo con piezas del catálogo: los valores elegidos por el usuario van como parámetros.
Cada consulta corre en una transacción de solo lectura con un límite de 5 segundos.

### GET /api/analytics/catalog

Lo que el usuario puede consultar: los datasets de sus permisos, con sus medidas y dimensiones.

```json
[
  {
    "id": "activity",
    "label": "Actividad diaria",
    "description": "Distancia recorrida y tiempo en movimiento o en descanso…",
    "measures": [{ "id": "distancePerCowKm", "label": "Distancia por vaca y día", "unit": "km" }],
    "dimensions": [{ "id": "month", "label": "Mes", "kind": "date" }, { "id": "cow", "label": "Vaca", "kind": "category" }]
  }
]
```

### POST /api/analytics/query

```json
{
  "dataset": "activity",
  "measures": ["distancePerCowKm", "restingHours"],
  "dimensions": ["month", "category"],
  "filters": [{ "dimension": "group", "values": ["Rodeo 1"] }],
  "dateFrom": "2026-01-01",
  "dateTo": "2026-10-22",
  "sort": { "by": "distancePerCowKm", "direction": "desc" },
  "limit": 1000
}
```

- `measures`: 1 a 4. `dimensions`: 0 a 2. `filters`: hasta 5, por los valores de una dimensión (los de
  `GET /api/analytics/values`). Rango de fechas obligatorio, de hasta 3 años, inclusivo.
- Sin `sort`: por fecha si la primera dimensión es una fecha; si no, por la primera medida de mayor a menor.

Response:

```json
{
  "columns": [
    { "id": "month", "label": "Mes", "kind": "dimension" },
    { "id": "distancePerCowKm", "label": "Distancia por vaca y día", "kind": "measure", "unit": "km" }
  ],
  "rows": [[{ "value": "2026-09", "label": "2026-09" }, 2.84]],
  "truncated": false
}
```

Una celda de dimensión es `{ value, label }` (el `value` sirve para filtrar); una de medida, un número
o `null`. `truncated`: había más filas que `limit`.

#### Errores
- 400 Bad Request: `VALIDATION_ERROR`, `UNKNOWN_DATASET`, `UNKNOWN_MEASURE`, `UNKNOWN_DIMENSION`,
  `UNKNOWN_SORT`, `QUERY_TIMEOUT` (tardó más de 5 s: acotar fechas o agrupamientos).
- 403 Forbidden: el dataset requiere un permiso que el usuario no tiene.

### GET /api/analytics/values

Valores de una dimensión en un rango, para los filtros: `?dataset=activity&dimension=group&dateFrom=…&dateTo=…`.
Devuelve `[{ "value": "Rodeo 1", "label": "Rodeo 1" }]` (hasta 500, por etiqueta).

### GET /api/analytics/cows/:cowId/behavior

Comportamiento y anomalías de una vaca en los últimos días, para su ficha. Requiere `map:read`.

- `days`: cantidad de días hasta hoy inclusive (1 a 366, por defecto 30).

#### Response

```json
{
  "from": "2026-11-02",
  "to": "2026-12-01",
  "days": [
    {
      "date": "2026-11-30",
      "behavior": { "restingMin": 900, "grazingMin": 400, "walkingMin": 140, "observedMin": 1440 },
      "anomaly": {
        "isAnomaly": true,
        "score": 0.61,
        "reasons": [
          { "feature": "distance_per_hour", "direction": "low", "z": -4.1, "label": "Caminó menos que lo habitual" }
        ]
      }
    }
  ],
  "lastRun": { "finishedAt": "2026-12-01T07:41:03.000Z", "ok": true }
}
```

- Solo vienen los días con algún resultado. `behavior` es `null` si el día no tiene comportamiento, y
  `anomaly` es `null` si no se evaluó (día incompleto o sin historia suficiente de la vaca).
- `reasons`: medidas que se desvían de la historia de la vaca, la más fuerte primero.
- `lastRun`: última corrida de los modelos (`ok: false` si falló), o `null` si nunca corrieron.

#### Status
- 200 OK
- 403 Forbidden

## Categories

Categorías de hacienda (ternera, vaquillona, vaca, ternero, novillito, novillo, torito, toro).
Cada una corresponde a un solo sexo. Es una lista fija, cargada con el schema de la base.

### GET /api/categories

Listado de categorías, en el orden de vida del animal para cada sexo.

#### Response

```json
[
  { "id": 1, "name": "Ternera", "sex": "female" },
  { "id": 4, "name": "Ternero", "sex": "male" }
]
```

#### Status

- 200 OK

## Breeds

### GET /api/breeds

Obtiene el listado de razas.

#### Status
- 200 OK

### GET /api/breeds/:breedId

Obtiene una raza mediante su identificador.

#### Parámetros
breedId: identificador de la raza.

#### Status
- 200 OK

#### Errores
- 401 Unauthorized
- 404 Not Found
- 500 Internal Server Error


### POST /api/breeds

Crea una nueva raza.

#### Status
- 201 Created

#### Errores
- 400 Bad Request
- 401 Unauthorized
- 403 Forbidden
- 500 Internal Server Error


### PUT /api/breeds/:breedId

Actualiza una raza existente.

#### Status
- 200 OK

#### Errores
- 400 Bad Request
- 401 Unauthorized
- 403 Forbidden
- 404 Not Found
- 500 Internal Server Error


### DELETE /api/breeds/:breedId

Elimina una raza.

#### Status
- 204 No Content

#### Errores
- 401 Unauthorized
- 403 Forbidden
- 404 Not Found
- 500 Internal Server Error

## Search

### GET /api/search

Realiza una búsqueda global sobre vacas y collares. Requiere `cows:read` o `collars:read`, y solo
incluye los tipos de resultado que el usuario puede leer.

#### Query parameters

- `q`: texto de búsqueda.

#### Response

Devuelve los resultados coincidentes agrupados por tipo de recurso.

#### Status

- 200 OK

#### Errores

- 400 Bad Request: parámetro de búsqueda ausente o inválido.
- 500 Internal Server Error: error al realizar la búsqueda.


## Users

### GET /api/users

Obtiene el listado de usuarios.

#### Autorización

Requiere `users:manage`.

#### Status
- 200 OK

#### Errores
- 401 Unauthorized
- 403 Forbidden


### GET /api/users/:userId

Obtiene un usuario mediante su identificador.

#### Parámetros
- userId: identificador del usuario.

#### Autorización

Requiere `users:manage`.

#### Status
- 200 OK

#### Errores
- 401 Unauthorized
- 403 Forbidden
- 404 Not Found


### POST /api/users

Crea un nuevo usuario.

#### Request

```json
{ "username": "ana", "password": "...", "roles": ["manager", "veterinarian"] }
```

`roles`: al menos uno, sin repetir. Default: `["viewer"]`.

#### Response

El usuario creado (`{ user: { id, username, roles } }`).

#### Autorización

Requiere `users:manage`.

#### Status
- 201 Created

#### Errores
- 400 Bad Request
- 401 Unauthorized
- 403 Forbidden


### PUT /api/users/:userId

Actualiza un usuario existente: `password` y/o `roles` (reemplaza la lista completa). Si cambia la contraseña, se revocan todas las sesiones del usuario salvo la de quien hace el cambio.

Un admin no puede quitarse a sí mismo el rol `admin`, y nunca se le puede quitar al último admin.

#### Parámetros
- userId: identificador del usuario.

#### Autorización

Requiere `users:manage`.

#### Status
- 200 OK

#### Errores
- 400 Bad Request: datos inválidos, o `CANNOT_REMOVE_OWN_ADMIN_ROLE`.
- 401 Unauthorized
- 403 Forbidden
- 404 Not Found
- 409 Conflict: `LAST_ADMIN`.


### DELETE /api/users/:userId

Elimina un usuario, con sus roles y sesiones. Un admin no puede eliminarse a sí mismo, y el último
admin no se puede eliminar.

Las dos reglas del último admin bloquean las filas de los admins durante la transacción: si dos
admins se eliminan entre sí al mismo tiempo, el segundo pedido espera al primero y es rechazado.

#### Parámetros
- userId: identificador del usuario.

#### Autorización

Requiere `users:manage`.

#### Status
- 204 No Content

#### Errores
- 400 Bad Request: `CANNOT_DELETE_YOURSELF`.
- 401 Unauthorized
- 403 Forbidden
- 404 Not Found
- 409 Conflict: `LAST_ADMIN`.

### GET /api/users/:userId/sessions

Sesiones activas del usuario (no revocadas y con un token vigente), la más usada recientemente primero.

#### Autorización

Requiere `users:manage`.

#### Response
```json
[
  {
    "id": "6f1c2a1e-3b0d-4c4e-9a51-2f7d0b8e9c11",
    "createdAt": "2026-10-13T12:00:00.000Z",
    "lastUsedAt": "2026-10-14T09:30:00.000Z",
    "createdIp": "181.1.2.3",
    "lastIp": "181.1.2.40",
    "userAgent": "Mozilla/5.0 (Linux; Android 14) ... Chrome/130.0 Mobile Safari/537.36",
    "current": false
  }
]
```

- `current`: es la sesión de quien hace el pedido.
- `createdIp`, `lastIp` y `userAgent` pueden ser `null` (sesiones anteriores a este registro).

#### Errores
- 400 Bad Request: `userId` inválido.
- 403 Forbidden
- 404 Not Found: `USER_NOT_FOUND`.

### DELETE /api/users/:userId/sessions/:sessionId

Revoca una sesión. El dispositivo sale en su próximo refresh.

#### Status
- 204 No Content

#### Errores
- 400 Bad Request: `userId` o `sessionId` (uuid) inválido.
- 403 Forbidden
- 404 Not Found: `USER_NOT_FOUND`, `SESSION_NOT_FOUND`.

### DELETE /api/users/:userId/sessions

Revoca todas las sesiones del usuario, salvo la de quien hace el pedido.

#### Response
```json
{ "revoked": 3 }
```

## Gateways

Requieren `gateways:manage`. Un gateway publica los mensajes de los collares con su clave de API
(`X-API-Key`, ver RF). La clave solo se muestra al crear el gateway o al generar una nueva; se guarda
su hash (sha256), así que no se puede volver a consultar.

Un gateway:

```json
{
  "id": 2,
  "description": "Galpón",
  "supportsOta": true,
  "queueFree": 12,
  "queueFreeAt": "2026-12-10T14:03:00.000Z",
  "revokedAt": null,
  "createdAt": "2026-03-01T12:00:00.000Z"
}
```

- `supportsOta`: sirve el binario de las actualizaciones de firmware a los collares (el gateway_32).
- `queueFree`, `queueFreeAt`: lugares libres en su cola de comandos, según su último mensaje o poll.
- `revokedAt`: revocado desde esa fecha; su clave no funciona (401).

### GET /api/gateways

Los gateways, por id. 200 OK.

### GET /api/gateways/:id

200 OK, o 404 si no existe.

### POST /api/gateways

```json
{ "description": "Galpón", "supportsOta": false }
```

`description`: 1 a 100 caracteres. `supportsOta`: opcional, `false` si falta.

Responde 201 con el gateway y su clave, que no se vuelve a mostrar:

```json
{ "gateway": { "id": 3, "description": "Galpón", "...": "..." }, "apiKey": "ctgw_..." }
```

### PUT /api/gateways/:id

```json
{ "description": "Galpón", "supportsOta": true, "active": false }
```

Todos los campos son obligatorios. `active: false` revoca el gateway (conserva la fecha si ya estaba
revocado); `true` lo vuelve a habilitar con la misma clave. Responde 200 con `{ "gateway": {...} }`,
o 404.

### POST /api/gateways/:id/api-key

Genera una clave nueva; la anterior deja de funcionar en ese momento. No cambia si está revocado.
Responde 200 con `{ "gateway": {...}, "apiKey": "ctgw_..." }`, o 404.

## RF

Estas rutas se utilizan para la comunicación entre los gateways y el backend.

Los gateways se autentican con el encabezado `X-API-Key`. El gateway no es accesible desde
internet: en lugar de que el backend lo llame, recibe los comandos en la respuesta de cada mensaje
que envía.

### POST /api/rf

Recibe un mensaje RF decodificado por un gateway.

#### Autenticación

Autenticación vía api key. Requerida mediante autenticación de gateway.

#### Request

- `collarId`: código LoRa del collar (0 si no tiene, por ejemplo en `join`).
- `latitude`, `longitude`: `-1`, `null` o ausentes indican que no hay posición (boot, diag, posición sin fix).
- Los campos numéricos opcionales (`hdop`, `voltage`, `rssi`, `snr`, `seq`, ...) aceptan `null` cuando no hay valor.
- `recordedAt`: opcional (sin hora NTP en el gateway se usa la hora de recepción).
- `type`: `pos`, `sleep`, `boot`, `diag`, `ack`, `join`, `ota`, `ext` o `unknown`. Sin `type`: gateway anterior a los tipos de mensaje (posición).
- `integrity`: `ok`, `repaired`, `bad` o `none`.
- `raw`, `seq`, `rssi`, `snr`, `voltage`, `hdop`.
- `accuracy` (firmware 6: error estimado del fix en metros) o `qualityCode` (0..63, cuando el gateway
  no conoce el firmware del collar): se guardan en `data`. La precisión de la posición
  (`positions.accuracy`) sale de `accuracy`; si no, de `qualityCode` según el firmware que informó el
  collar (6 o más: pasos de 0,5 m hasta 20 m y luego de 4 m, 63 = desconocida; antes: HDOP × 10); si
  no, del `hdop` (HDOP × 5 m).
- Campos propios de cada tipo (`sleepMin`, `fw`, `gpsLink`, `ackCmd`, `mac`, `otaResult`, ...): se guardan en `data`.
- `relay`: solo si el mensaje llegó reenviado por un repetidor (ver abajo).
- `retransmit`: `{ "ageS": 412 }` si el collar lo volvió a transmitir por un comando `resend`
  (`recordedAt` ya es la hora original); se guarda en `data.retransmitAgeS`.

```json
{"collarId":5,"latitude":-32.968120,"longitude":-61.209550,"rssi":-97,"snr":7.25,"voltage":3.98,"hdop":1.2,"type":"pos","integrity":"ok","raw":"00aed8ea5340a6630aba","len":10,"seq":7,"fresh":true,"recordedAt":"2026-10-10T14:32:05Z"}
```

Los mensajes se procesan de forma asíncrona: las posiciones válidas generan `positions` y el resto
de los tipos generan `events` (sleep, wake, boot, diag, gpsFailure, otaResult, firmwareChanged, join,
batteryLow, batteryCritical, batteryRecovered, radioRecovered, configLost, extMessage, programStatus,
fenceExit, fenceReturn).

El `diag` llega en dos formatos mientras los collares pasan al firmware 4, y se distinguen por los
campos presentes:

- **Firmware 3:** `gpsLink`, `gpsChars`, ... Un `gpsLink` distinto de 0 genera `gpsFailure`.
- **Firmware 4:** `problems` (máscara: bit n = el problema n ocurrió desde el diag anterior),
  `problemDetail` (el problema de menor número), `problemCount` (cuántas veces ocurrió) y
  `diagReason` (`fault`: enviado en el momento por un problema; `summary`: el resumen cada 6 h o la
  respuesta al comando). Bits 0 y 1 (GPS sin datos o con datos inválidos) generan `gpsFailure`; el
  bit 4, `radioRecovered` (radio reconfigurada); el bit 5, `configLost` (configuración perdida, el
  collar volvió a los valores de fábrica). Los bits 2 (ventana GPS sin posición) y 3 (hora del GPS
  rechazada) solo quedan en el evento `diag`.

Un mensaje `ext` (extendido) trae `extType` (subtipo 0..255) y `extData` (hasta 26 bytes en hex), sin
posición ni voltaje. Subtipos del firmware 6 (`collar_proto/PROTOCOL.md`):

- **2, estado del programa de vallado:** evento `programStatus` (19) con `result` (`report`,
  `loaded`, `alreadyLoaded`, `noConnection`, `httpError`, `downloadFailed`, `hashMismatch`,
  `invalidFile`, `deleted`), `group`, `version`, `fence` y `rule` vigentes (`null`: ninguno),
  `attempts` y el estado (`manual`, `timeValid`, `transition`, `pending`, `zone`: `inside`,
  `watching` u `outside`). Si el collar informa otro programa que el de su grupo, sin descarga
  pendiente ni comando en camino, se le reenvía el comando `program` (como mucho cada 6 h).
- **3, salida o regreso al vallado programado:** evento `fenceExit` (20) o `fenceReturn` (21) con
  `fence`, `distanceM` (del promedio que decidió, positiva adentro), `buzzerS`, el estado, y
  `group`, `version` y `fenceName` del programa que tenía el collar. La salida se notifica (ver
  Notifications).

Otro subtipo genera el evento `extMessage` con `extType` y `extData`.

Un mensaje `join` crea el collar (si su `mac` no existe) y encola el comando `assignCode`.

**Recepción duplicada:** la misma transmisión recibida por más de un gateway (o reenviada por un
gateway que no recibió la respuesta) se guarda con el motivo `DUPLICATE_RECEPTION` (24), ya
procesada: no genera posición ni eventos, solo queda la señal vista por ese gateway (cuenta para
elegir el gateway que le entrega los comandos). Es duplicado si ya hay un mensaje íntegro (`ok` o
`repaired`) del mismo collar, con el mismo `type`, `seq` y posición (o ninguna), recibido dentro de
los 30 s. Sin `seq` no se compara. La respuesta trae `status: "invalid"` y el `pollAfter` del
collar, como siempre.

**Mensaje reenviado por un repetidor:** un repetidor (sin acceso al servidor) reenvía las tramas de
los collares, y el gateway que oye el reenvío lo publica con `relay`:

```json
"relay": { "id": 1, "rssi": -118, "snr": -9.5, "freqErr": -1340, "delayMs": 2140 }
```

- `id`: el repetidor (1..255). `rssi`, `snr`, `freqErr`: cómo oyó el repetidor al collar (todos
  opcionales). `delayMs`: demora del reenvío.
- El `rssi`, `snr` y `freqErr` del mensaje son de cómo oyó el gateway al repetidor. El resto (`raw`,
  `seq`, los campos decodificados) es de la trama del collar, y `recordedAt` ya descuenta la demora.
- Se guarda en `raw_rf_messages` (`relay_id`, `relay_rssi`, `relay_snr`, `relay_freq_err`,
  `relay_delay_ms`; `null` si llegó directo). La señal de la posición es la del collar al
  repetidor.
- Es la misma transmisión que las recepciones directas: si ya llegó, el reenvío es un duplicado.
- No prueba que el gateway llegue al collar, y por esa vía no puede contestarle: no cuenta para el
  ruteo de comandos (ver el poll) y la respuesta no trae `commands` ni `pollAfter`, solo `cancel`.
  Un `join` reenviado da de alta el collar, pero el `assignCode` espera a un `join` que algún
  gateway escuche directo. Un `ack` reenviado es válido: el gateway informa el resultado como
  siempre.

**Posición repetida:** un `fresh: false` (el collar no obtuvo un fix nuevo y repite el último) se
descarta (`REPEATED_POSITION`) solo si coincide con la última posición guardada del collar. Si es
otra, el mensaje con el fix original se perdió: se toma como posición, con la hora de recepción.

#### Response

```json
{
  "rawRfMessage": 123,
  "status": "queued",
  "invalidReasonId": 0,
  "commands": [],
  "cancel": [38],
  "pollAfter": 30
}
```

- `pollAfter`: el collar tiene comandos que este gateway podría entregarle; pedirlos con
  `POST /api/rf/commands/poll` dentro de al menos esos segundos, cuando el gateway esté libre. Es
  `null` si no hay ninguno (un `ota` o un `program` solo cuenta para un gateway con `supports_ota`). Los comandos
  no van en la respuesta: hay que esperar a que publiquen la transmisión todos los gateways que la
  escucharon, para entregarlos por el que mejor escucha al collar (ver el poll). Si el gateway
  pide y no recibe nada, los comandos fueron a otro gateway.
- `commands`: solo el `assignCode` de un `join`, que va siempre por el gateway que lo escuchó (el
  collar todavía no tiene código). `id` identifica la entrega, como en el poll. Si el collar vuelve a
  hacer `join` (no recibió el código), se entrega de nuevo, por el gateway de ese `join`; si es otro,
  el anterior lo recibe en `cancel`.
- `cancel`: ids que este gateway tiene en cola y debe descartar (ver el poll).
- `queueFree` (en el cuerpo del mensaje, opcional): lugares libres en la cola del gateway; se guarda
  en el gateway.
- Los collares con firmware viejo (sin `type`), un marco dañado o un mensaje reenviado por un
  repetidor no reciben comandos.

Formato de cada comando según `type`:

| type | Campos |
|---|---|
| `params` | `params` |
| `resetParams`, `diag`, `reboot`, `otaCancel` | — |
| `zone` | `zone` (0..3), `points`: `[[lat, lon], ...]` |
| `zoneClear` | `zone`: 0..3 o `"all"` |
| `ota` | `version` (código), `boardVersion` (placa del collar), `size`, `md5`, `sha256`. El binario se descarga de `GET /api/rf/firmwares/:code?boardVersion=N` |
| `program` | `group`, `version`, `size`, `sha256`; o solo `version: 0` (borrar el programa). El archivo se descarga de `GET /api/rf/programs/:group/:version`. Solo por un gateway con `supports_ota` |
| `resend` | `seqs`: secuencias que el servidor no recibió, para que el collar las vuelva a transmitir |
| `assignCode` | `collar: 0`, `mac`, `code` |

#### Status
202 Accepted

#### Errores
400 Bad Request: `VALIDATION_ERROR`, con el campo que falla en `issues`. El mensaje no se guarda.
Un marco dañado (`integrity: "bad"`, falló su CRC) nunca da 400: se descartan los campos inválidos
(un `collarId` inválido pasa a 0) y se guarda con el motivo `CORRUPTED_FRAME`, para el análisis de
la señal.
401 Unauthorized

### POST /api/rf/commands/poll

Un gateway pide los comandos de los collares que atiende: después del `pollAfter` de una respuesta,
o cuando tenga lugar en su cola. Autenticación con `X-API-Key`.

```json
{ "queueFree": 12 }
```

Responde 200:

```json
{
  "commands": [
    { "id": 41, "collar": 5, "type": "params", "params": { "gpsOn": 90 } }
  ],
  "cancel": [38]
}
```

- `commands`: comandos para que el gateway los encole y los envíe en la próxima transmisión del
  collar. `id` identifica la entrega al collar y es el que se usa para informar el resultado. Si no
  llega resultado en 2 horas, el comando se vuelve a entregar: el gateway debe ignorar ids que ya
  tiene en cola.
  - **Qué gateway atiende cada collar:** el que mejor lo escucha, por el promedio de la señal
    (`snr` y `rssi`) de sus recepciones directas de la última hora, duplicados incluidos (las de un
    repetidor no cuentan en nada del ruteo: ni la señal, ni si escuchó al collar). El gateway que le
    entregó el último comando lo conserva mientras la diferencia sea menor a 10 puntos (de 0 a
    100), para que el collar no salte entre gateways que lo escuchan parecido. Un `ota` va por el
    mejor de los gateways con `supports_ota` (el gateway_32).
  - **Cuándo:** solo cuentan las recepciones de hace más de 20 s, cuando ya llegaron las de los
    otros gateways que escucharon esa transmisión; las más nuevas cuentan desde el próximo poll. Un
    collar recién escuchado por primera vez en la hora espera esos 20 s. Un collar que no se
    escuchó en la última hora no recibe comandos hasta que vuelva a transmitir.
  - **Si el gateway pierde al collar:** un comando entregado sin resultado pasa al mejor de los
    otros gateways cuando otro gateway escuchó una transmisión del collar posterior a la entrega y
    el que lo tiene no (ninguna recepción suya desde 30 s antes de esa). Mientras el collar duerme
    y nadie lo escucha, el comando se queda donde está. El anterior lo recibe en `cancel` hasta que
    informe ese id.
  - **Cuántos:** hasta llenar `queueFree`. Cada comando ocupa 1 lugar y una zona, 5; una zona que no
    entra deja lugar a los siguientes.
- `cancel`: ids que este gateway tiene en cola y debe descartar: fueron cancelados o se pasaron a
  otro gateway. Informarlos en `POST /api/rf/commands/results` (con `canceled`).

### POST /api/rf/commands/results

Informa el resultado de los comandos entregados al gateway.

#### Autenticación

Autenticación vía api key. Requerida mediante autenticación de gateway.

#### Request

```json
{ "results": [{ "id": 41, "result": "ok" }, { "id": 38, "result": "canceled" }] }
```

`result`: `ok`, `duplicate`, `badParams`, `unsupported`, `noAnswer`, `canceled` o
`gatewayUnsupported` (el gateway no puede ejecutarlo, por ejemplo un `ota` en un gateway sin OTA).
Los ids desconocidos, ya terminados o que tiene otro gateway se ignoran.

El gateway descartó el comando, no es un resultado: vuelve a pendiente y se entrega en un próximo
poll, sin esperar las 2 horas.
- `queueFull`: su cola estaba llena.
- `collarNotHeard`: dejó de escuchar al collar antes de entregárselo.

Un comando que se pasó a otro gateway (ver el poll) le llega a este en `cancel`. Lo que informe de
ese id lo saca de su lista de `cancel`. Si el collar llegó a responderle (`ok`, `duplicate`,
`badParams` o `unsupported`), ese resultado cuenta, y el comando pasa a la lista de `cancel` del
gateway nuevo, para que el collar no lo ejecute dos veces. Lo demás (`canceled`, `noAnswer`,
`queueFull`...) se ignora: el comando sigue en el gateway nuevo.

#### Response

```json
{ "updated": 2, "requeued": 0 }
```

#### Status
200 OK

#### Errores
400 Bad Request
401 Unauthorized

### GET /api/rf/firmwares/:code

Descarga el binario de un firmware, para que el gateway lo sirva a los collares por WiFi.

- `boardVersion`: placa del collar (query). Si se omite, 1 (prototipo): los gateways anteriores a las
  placas no la envían.
- 404 también si el firmware de ese código y placa no tiene binario (solo documentado).

#### Autenticación

Autenticación vía api key. Requerida mediante autenticación de gateway.

#### Response

`application/octet-stream`, con `Content-Length` y los encabezados `X-Firmware-Code`,
`X-Firmware-Version`, `X-Firmware-Board`, `X-Firmware-MD5` y `X-Firmware-SHA256`.

#### Status
200 OK

#### Errores
401 Unauthorized
404 Not Found

### GET /api/rf/programs/:group/:version

Descarga el archivo de un programa de vallado (formato de `collar_proto/fence_program.h`), para que
el gateway lo sirva a los collares por WiFi, como un firmware.

#### Autenticación

Autenticación vía api key. Requerida mediante autenticación de gateway.

#### Response

`application/octet-stream`, con `Content-Length` y el encabezado `X-Program-SHA256`.

#### Status
200 OK

#### Errores
400 Bad Request: `group` fuera de 1..255 o `version` fuera de 1..65535.
401 Unauthorized
404 Not Found: `PROGRAM_NOT_FOUND`.

### Mensajes faltantes

Un job cada 30 segundos (`telemetry/resendMissing.job`) busca huecos en las secuencias de cada
collar, contando las recepciones directas, reenviadas por un repetidor y retransmitidas, y crea un
comando `resend` (sin usuario) con las que faltan:

- Hasta 4 secuencias seguidas; el hueco no se pide si el mensaje que lo cierra es un `boot` (el
  collar se reinició y empezó de nuevo).
- Los dos mensajes que lo rodean, a menos de una hora entre sí y el primero de menos de una hora.
- Un minuto de espera desde el mensaje que lo cierra, por si llega tarde por otro gateway.
- El mismo hueco se pide una sola vez (se recuerdan 3 horas).
- Con batería baja (voltaje menor al nivel `batteryLow`) no se pide nada.

### GET /api/rf

Obtiene los mensajes RF recibidos en un rango de fechas.

#### Autenticación

Requerida mediante autenticación de usuario.

#### Query parameters

| Parámetro | Tipo | Default | Descripción |
|---|---|---|---|
| `dateFrom` | fecha ISO | hace 3 horas | Inclusive. Debe ser anterior a `dateTo`. |
| `dateTo` | fecha ISO | ahora | Exclusive. |

#### Status
200 OK

#### Errores
400 Bad Request: `VALIDATION_ERROR` (fecha inválida o `dateFrom` posterior a `dateTo`)
401 Unauthorized

## Commands

Comandos para los collares. Se entregan al gateway en la respuesta al próximo mensaje de cada collar,
por lo que su ejecución puede demorar varios minutos.

Un comando tiene un destino (`target`) y genera una entrega por collar (`targets`), con su estado:
`pending` (no entregado al gateway), `delivered` (en cola del gateway) o `done` (con `result`).

### GET /api/commands

Obtiene los últimos comandos, con un resumen de sus entregas: `targets`, `pending`, `delivered`,
`succeeded`, `failed` y `canceled`.

#### Query parameters

- `collarId`: solo comandos de ese collar (el resumen es de ese collar).
- `limit`: cantidad máxima (por defecto 100, máximo 500).

#### Status

- 200 OK

### GET /api/commands/:id

Obtiene un comando con el detalle de sus entregas por collar.

#### Status

- 200 OK

#### Errores

- 404 Not Found: el comando no existe.

### POST /api/commands

Crea un comando. Requiere `commands:send` y, según el tipo, `collars:write` o `firmware:manage` (ver Autorización).

#### Request

- `type`: `params`, `resetParams`, `diag`, `reboot`, `zone`, `zoneClear`, `ota` u `otaCancel`. Los
  comandos `program` y `resend` los crea el servidor (vallado programado y mensajes faltantes): se
  listan, pero no se crean por acá.
- `target`: `"all"` (los collares activos en este momento) o `{ "collarIds": [123, 128] }`.
- Campos según el tipo:

| type | Campos |
|---|---|
| `params` | `params`: parámetros a cambiar, con sus rangos (ver tabla) |
| `zone` | `zone` (lugar 0..3 en el collar), `zoneId`. La zona debe tener 3..16 vértices, a menos de 36 km del primero |
| `zoneClear` | `zone`: 0..3 o `"all"` |
| `ota` | `version`: `X.Y.Z`. Si se omite, la última con binario de cada placa. Cada collar recibe el firmware de su placa (sin placa informada: el prototipo); si a alguna placa le falta esa versión con su binario, 422 `FIRMWARE_NOT_AVAILABLE` con los collares afectados |

```json
{ "type": "params", "target": { "collarIds": [129] }, "params": { "gpsOn": 90, "dayTime": 39600 } }

{ "type": "ota", "target": "all" }
```

Parámetros (enteros; las horas son segundos desde las 00:00 UTC):

| Nombre | Unidad | Rango | Fábrica |
|---|---|---|---|
| `dayTime` | s UTC | 0..86399 | 39600 |
| `nightTime` | s UTC | 0..86399 | 0 |
| `gpsOn` | s | 10..3600 | 60 |
| `gpsOff` | s | 10..86400 | 60 |
| `sendPeriod` | s | 30..86400 | 120 |
| `txHold` | s | 60..86400 | 360 |
| `minDistance` | m | 0..10000 | 20 |
| `diagPeriod` | min | 10..10080 | 360 |
| `nightMaxSleep` | min | 5..127 | 60 |
| `buzzer` | 0/1 | 0..1 | 1 |
| `zoneExitMargin` | m | 0..200 | 10 |
| `zoneExitFixes` | — | 1..60 | 5 |
| `outsideSendPeriod` | s | 10..3600 | 60 |
| `outsideGpsMin` | min | 0..240 | 10 |
| `buzzerMaxSec` | s | 0..600 | 60 |
| `zoneWatchMax` | s | 30..1800 | 180 |
| `batteryLow` | mV | 3000..4200 | 3550 |
| `batteryCritical` | mV | 2900..4000 (< `batteryLow`) | 3450 |
| `outsideDayTime` | s UTC | 0..86399 | 32400 |
| `outsideNightTime` | s UTC | 0..86399 | 7200 |

Cuando el collar confirma un cambio de parámetros, se actualiza `params` del collar.

#### Response

Devuelve el comando creado con sus entregas.

#### Status

- 202 Accepted

#### Errores

- 400 Bad Request: `VALIDATION_ERROR` (forma del pedido), o `INVALID_COMMAND` si la zona no entra en el collar (vértices, distancia).
- 403 Forbidden
- 404 Not Found: `COLLAR_NOT_FOUND`, `ZONE_NOT_FOUND` o `FIRMWARE_NOT_FOUND`.

### POST /api/commands/:id/cancel

Cancela las entregas no terminadas de un comando. Las que todavía no se entregaron se cancelan en el
momento; las que están en cola de un gateway se cancelan cuando el gateway lo confirma.

Cancelar una zona a medio enviar deja la zona sin guardar en el collar: conviene volver a enviarla.

#### Status

- 200 OK

#### Errores

- 403 Forbidden
- 404 Not Found: `COMMAND_NOT_FOUND`.
- 409 Conflict: `COMMAND_FINISHED`, no quedan entregas por cancelar.

## Firmwares

Versiones de firmware de los collares, para la actualización por OTA.

Cada firmware tiene un `code` (1..255), el número que el collar informa por LoRa y que define cuál es
el más nuevo, y una `version` `X.Y.Z` para mostrar.

### GET /api/firmwares

Obtiene los firmwares, del más nuevo al más viejo.

#### Status

- 200 OK

### GET /api/firmwares/:id

Obtiene un firmware.

#### Status

- 200 OK

#### Errores

- 404 Not Found

### POST /api/firmwares

Agrega un firmware, con su binario o solo documentado (sin binario: no se puede instalar hasta
subirlo). Requiere `firmware:manage`.

Cada firmware es de una placa (`boardVersion`: 1 prototipo, 2 v10C); el código y la versión son
únicos por placa. Los collares de esa placa que ya informaron ese código al encender (mensaje
`boot`) toman su versión en ese momento. Mientras el firmware de un código no está cargado, el
collar tiene `firmwareCode` pero `firmwareVersion` es `null`.

#### Request

`multipart/form-data`:

- `file`: binario `.bin` del collar (máximo 4 MB). Opcional.
- `code`: código compilado en el firmware (1..255).
- `version`: `X.Y.Z`.
- `boardVersion`: placa (1..15).
- `notes`: opcional.

#### Status

- 201 Created

#### Errores

- 400 Bad Request: `VALIDATION_ERROR` (code, version), o `INVALID_FIRMWARE` si el archivo no es una imagen ESP.
- 403 Forbidden
- 409 Conflict: `FIRMWARE_CODE_IN_USE` o `FIRMWARE_VERSION_IN_USE`.

### PUT /api/firmwares/:id/file

Sube el binario de un firmware que no lo tiene (`multipart/form-data`, `file`). Requiere
`firmware:manage`.

- 200 OK: `{ "firmware": {...} }`
- 400 `INVALID_FIRMWARE`; 404 `FIRMWARE_NOT_FOUND`; 409 `FIRMWARE_HAS_BINARY`.

### DELETE /api/firmwares/:id/file

Quita el binario de un firmware y lo deja documentado: ya no se puede instalar. Requiere
`firmware:manage`.

- 200 OK: `{ "firmware": {...} }` (sin `filename`, `size`, `md5` ni `sha256`)
- 404 `FIRMWARE_NOT_FOUND`; 409 `FIRMWARE_IN_USE` si un comando OTA sin terminar lo está instalando.

### DELETE /api/firmwares/:id

Elimina un firmware: deja de ofrecerse como el más nuevo. El binario se conserva mientras algún
comando OTA sin terminar lo use; después lo borra la limpieza semanal. Su código y su versión no
pueden volver a usarse. Requiere `firmware:manage`.

#### Status

- 204 No Content

#### Errores

- 403 Forbidden
- 404 Not Found

## Zones

Zonas del campo (polígonos), independientes de los collares. Para cargar una zona en un collar se
usa un comando `zone`.

Los vértices se expresan como `[[latitud, longitud], ...]`, sin repetir el primero.

### GET /api/zones

Obtiene las zonas.

#### Query parameters

- `zoneTypeId`: filtra por tipo.

#### Status

- 200 OK

### GET /api/zones/types

Obtiene los tipos de zona: `general`, `potrero`, `corral`, `tambo`, `aguada`, `exclusion`.

#### Status

- 200 OK

### GET /api/zones/:id

Obtiene una zona.

#### Status

- 200 OK

#### Errores

- 404 Not Found

### POST /api/zones

Crea una zona. Requiere `zones:write`.

#### Request

```json
{
  "name": "Potrero norte",
  "zoneTypeId": 2,
  "description": "opcional",
  "points": [[-32.96764, -61.21000], [-32.96800, -61.20900], [-32.96900, -61.21100]]
}
```

Entre 3 y 500 vértices, sin bordes que se crucen.

#### Status

- 201 Created

#### Errores

- 400 Bad Request: `VALIDATION_ERROR` (forma de los datos), o `INVALID_ZONE` si el tipo no existe o el polígono no es válido.
- 403 Forbidden

### PUT /api/zones/:id

Actualiza una zona (los campos enviados). Requiere `zones:write`.

Los collares que ya tienen la zona cargada no se actualizan: hay que volver a enviarla con un comando.

#### Status

- 200 OK

#### Errores

- 400 Bad Request
- 403 Forbidden
- 404 Not Found

### DELETE /api/zones/:id

Elimina una zona. Requiere `zones:write`.

#### Status

- 204 No Content

#### Errores

- 403 Forbidden
- 404 Not Found

## Fence programs

Vallado programado (firmware 6, `collar_proto/SERVER.md`): cada grupo de vacas puede tener un
programa, con vallados (conjuntos de zonas) y reglas que dicen cuál rige en cada momento. El collar
lo descarga del gateway_32 y confirma él mismo las salidas. `:groupId` es el id del grupo; para
publicar debe ser 1..255 (un byte en el collar).

- Leer requiere `cows:read`; editar, publicar y borrar, `fences:manage`.
- El borrador se guarda tal cual, aunque tenga problemas (`issues`); publicar crea una versión
  inmutable (1..65535) con el archivo, su sha256 y una copia de las zonas, vallados y reglas.
- Cada collar debe tener la última versión del grupo de la vaca que lo lleva: al publicar, al
  borrar, al cambiar el collar de una vaca o sus grupos, y al borrar una vaca o un grupo, el servidor
  crea el comando `program` (o `version: 0`, que lo borra) y cancela el anterior si seguía en camino.
- Una vaca puede estar en un solo grupo con programa: editar la vaca para ponerla en dos responde
  409 `COW_IN_TWO_PROGRAMS`.

Borrador:

```json
{
  "tzMin": -180,
  "defaultFence": 0,
  "fences": [
    { "name": "Mañana", "zoneIds": [4] },
    { "name": "Tarde", "zoneIds": [5] }
  ],
  "rules": [
    { "kind": "daily", "name": "Tarde", "fence": 1, "from": "14:00", "to": "18:00", "transitionMin": 20, "corridor": null }
  ]
}
```

- `tzMin`: huso horario del campo en minutos (-720..840; por defecto -180).
- `fences`: hasta 32; `fence`, `defaultFence` y `corridor` son posiciones en esta lista.
- `rules`: `kind` y sus campos: `daily`; `weekdays` (`days`: 0..6, 0 = domingo); `monthDays`
  (`days`: 1..31); `cycle` (`start` fecha, `length` días, `fromDay`..`toDay` 0-based); `dates`
  (`fromDate`..`toDate`). Todas con `from` y `to` (`HH:MM`, iguales: todo el día; desde mayor: cruza
  la medianoche), `transitionMin` (0..720: antes de empezar, el vallado anterior se achica hacia
  este) y `corridor` (vallado que une los dos durante la transición, o `null`).
- Con varias reglas a la vez gana la de tipo más específico (`dates` > `cycle` > `monthDays` >
  `weekdays` > `daily`) y, entre las del mismo tipo, la primera.

Problemas (`issues`, cada uno con `code` y sus datos): `GROUP_ID_TOO_HIGH`, `NO_FENCES`,
`TOO_MANY_ZONES`, `ZONE_NOT_FOUND`, `ZONE_VERTICES` (3..16), `ZONE_TOO_LARGE`,
`ZONE_SELF_INTERSECTING`, `DEFAULT_FENCE_MISSING`, `RULE_FENCE_MISSING`, `RULE_CORRIDOR_MISSING`,
`FILE_INVALID`, `TRANSITION_NOT_TOUCHING` (los dos vallados de una transición no se tocan, ni con
el callejón, con 2 m de tolerancia; con la regla, los vallados y una fecha de ejemplo) y, al
publicar, `COWS_IN_OTHER_PROGRAM` (con las vacas y el otro grupo).

### GET /api/fence-programs/:groupId

El borrador (vacío si no hay), sus problemas, las versiones publicadas (la última primero, sin el
archivo) y los collares del grupo con su programa.

```json
{
  "draft": { "tzMin": -180, "defaultFence": 0, "fences": [], "rules": [] },
  "updatedAt": "2026-12-11T18:02:11.000Z",
  "issues": [{ "code": "NO_FENCES" }],
  "versions": [{ "version": 1, "size": 92, "sha256": "…", "publishedAt": "…", "publishedBy": 1 }],
  "collars": [{
    "collarId": 3, "code": 12, "cowId": 8, "alias": "Ángela",
    "reported": { "result": "loaded", "group": 2, "version": 1, "reportedAt": "…" },
    "pending": null,
    "summary": "upToDate"
  }]
}
```

- `reported`: el último estado que informó el collar (evento `programStatus`), o `null`.
- `pending`: el comando `program` en camino (`commandId`, `version`, `status`), o `null`.
- `summary`: `upToDate`, `pending` (comando o descarga en camino), `error` (falló la descarga),
  `outdated` (otro programa, o nunca informó) o `none` (ni el grupo ni el collar tienen programa).

#### Errores
404 Not Found: `GROUP_NOT_FOUND`.

### PUT /api/fence-programs/:groupId

Guarda el borrador. Responde `{ draft, updatedAt, issues }`.

#### Errores
400 Bad Request, 403 Forbidden, 404 Not Found (`GROUP_NOT_FOUND`).

### GET /api/fence-programs/:groupId/preview

Qué vallado rige en cada parte de un día con el borrador guardado.

- `date` (query, `YYYY-MM-DD`): por defecto, hoy en el huso del programa.

```json
{
  "date": "2026-12-12",
  "segments": [
    { "from": "00:00", "to": "13:40", "fence": 0, "rule": null, "transition": null },
    { "from": "13:40", "to": "14:00", "fence": 0, "rule": 0, "transition": { "toFence": 1, "corridor": null } },
    { "from": "14:00", "to": "18:00", "fence": 1, "rule": 0, "transition": null },
    { "from": "18:00", "to": "24:00", "fence": 0, "rule": null, "transition": null }
  ]
}
```

#### Errores
404 Not Found: `PROGRAM_NOT_FOUND` (sin borrador).
422 Unprocessable Entity: `PROGRAM_INVALID`, con `issues`, si el borrador no se puede armar.

### POST /api/fence-programs/:groupId/publish

Publica el borrador como una versión nueva y la envía a los collares del grupo. Responde 201 con
`version` (la versión creada, sin el archivo) y `commands` (cuántos collares reciben un comando
`program`; los que ya lo tenían en camino no cuentan).

#### Errores
404 Not Found: `GROUP_NOT_FOUND` o `PROGRAM_NOT_FOUND` (sin borrador).
409 Conflict: `PROGRAM_VERSIONS_EXHAUSTED`.
422 Unprocessable Entity: `PROGRAM_INVALID`, con `issues`.

### DELETE /api/fence-programs/:groupId

Borra el programa (borrador y versiones); los collares del grupo reciben `version: 0`. 204 No
Content.

#### Errores
404 Not Found: `GROUP_NOT_FOUND` o `PROGRAM_NOT_FOUND`.

## Notifications

Notificaciones push (Web Push) del dispositivo: se activan desde la pantalla Notificaciones. Requieren
`map:read`. El backend necesita `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y `VAPID_SUBJECT` en el `.env`
(sin ellas no se envía nada).

El procesamiento de los mensajes del gateway registra en `events` los cambios de zona de cada vaca
(`telemetry/zoneEvents.util`), confirmados con dos posiciones seguidas:

| Evento | Cuándo |
|---|---|
| `fieldExit` (12) | Salió del campo: fuera de todas las zonas generales (si hay alguna). |
| `fieldReturn` (13) | Volvió al campo. |
| `exclusionEnter` (14) | Entró a una zona de exclusión (`zone_id`). |
| `exclusionExit` (15) | Salió de ella. |

Las vacas de un grupo con vallado programado no generan estos eventos: el collar confirma sus
salidas del vallado (`fenceExit`, ver `POST /api/rf`).

Un job cada 10 segundos (`notifications/deliverNotifications.job`) lee los eventos nuevos desde el
último que entregó (`notification_cursor`) y notifica `fieldExit`, `exclusionEnter` y `fenceExit`
("Vaca fuera del vallado", con el nombre del vallado). Los eventos de
más de 30 minutos (un gateway que envía su cola tarde) no se notifican.

La notificación lleva `{ title, body, url, tag }`; `url` abre el mapa en la vaca (`/?cow=8`).

### GET /api/notifications/push/key

Clave pública del servidor para suscribir el navegador.

```json
{ "publicKey": "BJ…" }
```

`publicKey` es `null` si el servidor no tiene configuradas las notificaciones.

### GET /api/notifications/push/subscription?endpoint=…

Si este dispositivo recibe notificaciones en esta sesión: `{ "active": true }`. Cerrar la sesión (o que
la revoque un administrador) las corta en ese dispositivo.

### PUT /api/notifications/push/subscription

Activa las notificaciones del dispositivo para el usuario y la sesión actuales. El cuerpo es
`PushSubscription.toJSON()` del navegador:

```json
{ "endpoint": "https://fcm.googleapis.com/fcm/send/…", "keys": { "p256dh": "BOr…", "auth": "k8J…" } }
```

Status: 204. Si el dispositivo ya estaba suscrito (otro usuario u otra sesión), pasa a este.

### DELETE /api/notifications/push/subscription

Desactiva las del dispositivo (solo las propias): `{ "endpoint": "…" }`. Status: 204.

### POST /api/notifications/push/test

Envía una notificación de prueba a los dispositivos del usuario: `{ "sent": 1 }` (cuántos la aceptaron).

## Weather

Clima horario del campo. Lo trae de [Open-Meteo](https://open-meteo.com/) (API de historial de
pronósticos) un job que corre cada hora, a los 5 minutos. Toma como ubicación el centro de las zonas
activas y, si no hay zonas, no hace nada. Cada ejecución pide desde el día anterior a la última hora
guardada, así completa cualquier hueco y toma las correcciones del proveedor; la primera vez trae los
últimos 92 días. Solo se guardan las horas ya transcurridas y con datos, no el pronóstico.

Campos de cada hora:

| Campo | Unidad | Descripción |
|---|---|---|
| `observedAt` | fecha ISO (UTC) | Fin de la hora. |
| `latitude`, `longitude` | grados | Punto de la grilla que usó el proveedor. |
| `temperature`, `apparentTemperature` | °C | A 2 m. La aparente combina viento y humedad. |
| `relativeHumidity` | % | |
| `precipitation` | mm | Acumulada en la hora. |
| `weatherCode` | código WMO | 0 despejado, 1–3 nubosidad, 45/48 niebla, 51–67 llovizna y lluvia, 80–82 chaparrones, 95–99 tormenta. |
| `cloudCover` | % | |
| `pressure` | hPa | Al nivel del mar. |
| `windSpeed`, `windGusts` | km/h | A 10 m. |
| `windDirection` | grados | De dónde viene el viento (0 norte, 90 este). |
| `source` | | `open-meteo`. |
| `fetchedAt` | fecha ISO | Cuándo se trajo el dato. |

Cualquier valor puede ser `null` si el proveedor no lo tiene.

### GET /api/weather

Serie horaria en un rango, de la más antigua a la más reciente.

#### Query parameters

| Parámetro | Tipo | Default | Descripción |
|---|---|---|---|
| `dateFrom` | fecha ISO | inicio del día | Inclusive. Debe ser anterior a `dateTo`. |
| `dateTo` | fecha ISO | ahora | Exclusive. |

#### Response

```json
[
  {
    "id": 2216, "observedAt": "2026-10-19T07:00:00.000Z", "latitude": -32.93, "longitude": -61.21,
    "temperature": 7.3, "apparentTemperature": 4.9, "relativeHumidity": 88, "precipitation": 0,
    "weatherCode": 3, "cloudCover": 90, "pressure": 1020.7,
    "windSpeed": 8.5, "windGusts": 13.3, "windDirection": 86,
    "source": "open-meteo", "fetchedAt": "2026-10-19T07:40:00.065Z"
  }
]
```

#### Status

- 200 OK
- 400 Bad Request: `VALIDATION_ERROR`.

### GET /api/weather/latest

Última hora guardada (normalmente, la hora que acaba de terminar).

#### Response

Una hora, con los campos de `GET /api/weather`.

#### Status

- 200 OK
- 404 Not Found: todavía no hay datos.
