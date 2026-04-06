# SimpleSeasonal

Proyecto en transicion hacia una plataforma seasonal-first con backend Flask, frontend React, PostgreSQL y alertas por Telegram.

## Estado actual

- El producto se esta reformulando para trabajar solo con estrategias seasonals.
- Se elimina progresivamente el soporte de estrategias no-seasonal y catalogos legacy.
- La persistencia deja SQLite y pasa a PostgreSQL.
- El frontend se va a redisenar sobre el nuevo dominio SimpleSeasonal.

## Estructura

- `backend/`: API Flask, runtime seasonal y persistencia PostgreSQL.
- `backend/backtesting_python/`: soporte historico que todavia respalda partes del backtesting y de la descarga de datos.
- `backend/docs/`: documentacion vigente del dominio seasonal y notas tecnicas.
- `frontend/`: panel React para crear, activar y testear seasonals.

## Direccion de implementacion

1. Builder y runtime seasonal-only.
2. Backtesting limitado a seasonals.
3. Migraciones SQL versionadas para PostgreSQL.
4. Renombre de producto a SimpleSeasonal.

## Plataforma local

La plataforma nueva permite:

- Crear, optimizar y operar estrategias seasonals.
- Guardar configuracion de Telegram y estado operativo en PostgreSQL.
- Ejecutar un scheduler que revisa los algoritmos activos y emite senales de entrada o salida.
- Consultar el historial reciente de senales desde una UI React.

## Python MVP

El codigo Python incluye:

- API Flask para CRUD de seasonals y ejecucion de backtests.
- Scheduler de evaluacion para algoritmos activos.
- Integracion con Telegram.
- Persistencia PostgreSQL con migraciones SQL.
- Capa historica de soporte para descarga de OHLCV y algunos componentes de backtesting en transicion.

## Instalacion prevista

```powershell
pip install -r requirements.txt
```

```powershell
cd frontend
npm install
```

## Ejecucion prevista

### Backend Flask

```bash
python3 backend/app.py
```

### Frontend React

```bash
cd frontend
npm run dev
```

### Runtime clasico de consola

```powershell
python -m src.main
```

## API principal

- `GET /api/algorithms`: lista algoritmos y estado runtime.
- `PATCH /api/algorithms/<slug>`: activa o pausa un algoritmo.
- `GET /api/settings/telegram`: lee la configuracion actual de Telegram.
- `PUT /api/settings/telegram`: actualiza token, chat id y estado habilitado.
- `GET /api/signals`: devuelve las ultimas senales emitidas.
- `POST /api/runtime/run-once`: fuerza una evaluacion inmediata.

La implementacion actual esta preparada como MVP operativo local. Antes de operar en real conviene revisar credenciales, confirmar la equivalencia entre Pine y Python y validar las senales durante varios ciclos de mercado.
