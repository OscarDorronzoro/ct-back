# Migración a TypeScript

El backend pasa de JavaScript a TypeScript de a un archivo por vez: los dos conviven mientras dura
la migración y el sistema funciona igual en cada paso.

## Cómo conviven

- **Compilación:** Babel (`@babel/preset-typescript`) compila `.js` y `.ts` a `dist/`. Solo quita
  los tipos, no los verifica.
- **Verificación:** `npm run typecheck` (`tsc`, sin generar archivos) verifica los `.ts` en modo
  `strict`. Los `.js` se aceptan (`allowJs`) pero no se verifican (`checkJs: false`).
- **Imports sin extensión:** `import x from './x'` sirve para `x.js` y para `x.ts`, así que renombrar
  un archivo no cambia a quienes lo importan.
- **Lint:** ESLint aplica airbnb a todo y, en los `.ts`, también `@typescript-eslint/recommended`.
- **Tests:** todos los tests nuevos se escriben en TypeScript (`x.test.ts`).

## Pasos para migrar un archivo

1. Renombrarlo de `.js` a `.ts` (con `mv`; git lo detecta como renombre al versionar).
2. Tipar lo que exporta: parámetros y retorno de las funciones públicas, y tipos exportados para
   las estructuras que usan otros archivos.
3. Mantener el comportamiento igual. Si los tipos muestran un caso que el código no contempla, el
   arreglo va en un cambio aparte con su test.
4. `npm run typecheck`, `npm run lint`, `npm test` y `npm run test:integration`.

## Convenciones

- `strict` siempre. Sin `any`: `unknown` y un chequeo, o el tipo concreto.
- Casts (`as`) solo en los bordes: lo que devuelve una librería sin tipos precisos (p. ej. el
  GeoJSON de `wkx`) o un SQL crudo. Al lado, un comentario si no es obvio.
- Los datos que entran (requests, respuestas de APIs externas) se validan con zod. El tipo sale del
  schema (`z.infer`), no se escribe dos veces.
- Las tablas de drizzle ya tienen sus tipos: `typeof cows.$inferSelect` / `$inferInsert`.
- `import type` para lo que se usa solo como tipo.
- Los tipos que agregan los middlewares al request de Express (`req.validated`, `req.user`,
  `req.gateway`) están en `src/types/express.d.ts`.
- Los repositorios reciben `tx` del tipo `Executor` (`shared/db/drizzle`): la base o una
  transacción.

## Orden

De lo que importan todos hacia afuera, para que cada módulo migrado ya encuentre tipados los
archivos que usa:

| Paso | Qué | Estado |
|---|---|---|
| 1 | `src/shared/` (errores, validación, middlewares, tipos de PostGIS, utilidades, logger, conexión) | Hecho |
| 2 | Utilidades puras de cada módulo (`*.util.js`): ya tienen tests unitarios | Pendiente |
| 3 | Schemas de drizzle (`*.schema.js`) y validators (`*.validator.js`) | Pendiente |
| 4 | Por módulo: repository → service → controller → routes → jobs. Primero los chicos (`fences`, `health`, `notifications`, `environment`), al final `livestock`, `devices` y `telemetry` | Pendiente |
| 5 | `app`, `routes`, `server`, `bootstrap`, `config` | Pendiente |
| 6 | `checkJs` / quitar `allowJs` cuando no quede ningún `.js` | Pendiente |
