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
- Gestionar una base inicial de billing para cuentas premium con plan mensual.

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

### Runner diario de batches

```bash
python3 backend/batch_automation_runner.py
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
- `GET /api/batches`: inventario local de CSVs, tags y estado de automatizacion.
- `PATCH /api/batches/automation/config`: activa o pausa la corrida diaria por batch.
- `GET /api/batches/automation/status`: estado global de la automatizacion diaria.
- `POST /api/batches/automation/run`: dispara una corrida manual reutilizando el mismo orquestador del timer.
- `GET /api/billing/status`: estado de suscripcion, plan premium e historial reciente de pagos.
- `POST /api/billing/checkout`: inicia el checkout del plan premium con el proveedor configurado.
- `POST /api/billing/cancel`: cancela la renovacion o la suscripcion pendiente actual.
- `POST /api/billing/webhooks/<provider>`: registra eventos webhook de billing para futura conciliacion.

## Billing premium

La implementacion inicial agrega una capa de billing propia sobre PostgreSQL con:

- plan premium mensual de 1 USD sembrado por migracion;
- suscripciones, pagos y eventos webhook persistidos;
- checkout PayPal via API REST usando un `PAYPAL_PLAN_ID` preexistente;
- base preparada para Mercado Pago, aunque el checkout recurrente todavia requiere completar el flujo de tokenizacion o plan asociado desde frontend;
- pagina de autogestion en `/suscripcion`.

### Variables de entorno

Agregar al `.env`:

```bash
BILLING_PUBLIC_BASE_URL=http://localhost:5173
BILLING_BRAND_NAME=SimpleSeasonal
BILLING_DEV_MODE=true
PAYPAL_API_BASE_URL=https://api-m.sandbox.paypal.com
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_PLAN_ID=...
MERCADOPAGO_ACCESS_TOKEN=...
```

### Notas de estado

- PayPal ya puede crear una suscripcion remota si las credenciales y el plan estan configurados.
- Mercado Pago queda modelado y visible en UI, pero el checkout real todavia no se abre desde la app porque falta el paso de tokenizacion o plan asociado.
- En entorno local se puede activar una suscripcion pendiente con `BILLING_DEV_MODE=true` usando `POST /api/billing/dev/activate`.

## Automatizacion diaria de batches

La pantalla Batches ahora permite marcar cada CSV existente para refresco diario automatico.

- Yahoo: reutiliza la misma logica actual de descarga y respeta la ventana segura para intradia.
- Binance: reutiliza la descarga mensual consolidada y extiende hasta el mes actual; si no se configura un inicio explicito, infiere el mes inicial desde el CSV existente.
- El backend persiste esta configuracion y el ultimo resultado en `backend/data/batch_metadata.json`.
- La corrida diaria usa lock de proceso para evitar solapamiento entre el timer y una ejecucion manual desde UI/API.

### Systemd

Los units quedaron en `deploy/systemd/`:

- `simple-seasonal-batches.service`
- `simple-seasonal-batches.timer`

Activacion sugerida:

```bash
sudo cp deploy/systemd/simple-seasonal-batches.service /etc/systemd/system/
sudo cp deploy/systemd/simple-seasonal-batches.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now simple-seasonal-batches.timer
```

Verificacion operativa:

```bash
systemctl status simple-seasonal-batches.timer
systemctl status simple-seasonal-batches.service
journalctl -u simple-seasonal-batches.service -n 100 --no-pager
```

La implementacion actual esta preparada como MVP operativo local. Antes de operar en real conviene revisar credenciales, confirmar la equivalencia entre Pine y Python y validar las senales durante varios ciclos de mercado.
