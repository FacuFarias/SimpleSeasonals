# Backtesting Python

Este modulo replica en Python la logica del script [backend/pine/strategies/Algoritm1_1d.pine](backend/pine/strategies/Algoritm1_1d.pine) para poder:

1. Ejecutar backtesting local con datos OHLCV.
2. Comparar distintas combinaciones de parametros.
3. Buscar configuraciones con mejor rentabilidad y riesgo.

## Supuestos del backtest

El motor usa estas reglas operativas:

1. Las senales se calculan al cierre de cada vela.
2. Las entradas y salidas por senal se ejecutan al cierre de esa vela.
3. Los stop loss y take profit se evalÃºan con el rango `high/low` de la vela siguiente y, si ambos se tocan en la misma vela, se prioriza el stop de forma conservadora.
4. El tamanio de posicion es 100% del capital disponible, igual que en el Pine original con `default_qty_value=100`.
5. La comision se expresa en porcentaje por cada lado de la operacion.

## Formato de datos esperado

CSV con cabeceras:

```text
timestamp,open,high,low,close,volume
```

Tambien se aceptan nombres equivalentes como `date` o `datetime` para la primera columna, pero el resto de columnas OHLCV deben estar presentes.

## Archivos

- `data_loader.py`: carga de velas desde CSV.
- `indicators.py`: indicadores necesarios para replicar la estrategia.
- `strategy_algoritm1_1d.py`: parametros y generacion de senales.
- `backtester.py`: motor de simulacion y metricas.
- `optimize_algoritm1.py`: barrido de parametros y exportacion de resultados.
- `train_test_algoritm1.py`: split simple train/test por fecha para un activo.
- `walk_forward_algoritm1_asset.py`: validacion walk-forward reutilizable para BTC, ETH, BNB u otro activo 1D con score de robustez.
- `walk_forward_algoritm1_eth.py`: validacion walk-forward de ETH con ventanas semestrales, grilla reducida y score de robustez.
- `download_binance_klines.py`: descarga historico desde Binance Data y construye un CSV listo para backtesting.
- `download_yahoo_ohlcv.py`: descarga historico diario desde Yahoo Finance y construye un CSV listo para backtesting.

## Uso rapido

### Backtest simple

```powershell
python backend/backtesting_python/optimize_algoritm1.py --data path/to/btc_1d.csv --max-combinations 1
```

### Barrido de parametros

```powershell
python backend/backtesting_python/optimize_algoritm1.py --data path/to/btc_1d.csv --top 20
```

### Descargar historico desde Binance y generar CSV

```powershell
python backend/backtesting_python/download_binance_klines.py --symbol BTCUSDT --interval 1d --market spot --start 2017-09 --output backend/data/BTCUSDT_1d_spot.csv
```

### Descargar historico diario desde Yahoo Finance

```powershell
python backend/backtesting_python/download_yahoo_ohlcv.py --symbol NVDA --years-back 5 --output backend/data/stocks/NVDA_1d_yahoo.csv
```

### Exportar resultados

```powershell
python backend/backtesting_python/optimize_algoritm1.py --data path/to/btc_1d.csv --output backend/backtesting_python/results_algoritm1.csv
```

### Walk-forward de ETH con ventanas de 6 meses

```powershell
python backend/backtesting_python/walk_forward_algoritm1_eth.py --data backend/data/top20_1d/ETHUSDT_1d_spot.csv --test-months 6 --step-months 6 --min-train-months 36
```

### Walk-forward reutilizable por activo

```powershell
python backend/backtesting_python/walk_forward_algoritm1_asset.py --symbol BTCUSDT --data backend/data/top20_1d/BTCUSDT_1d_spot.csv --test-months 6 --step-months 6 --min-train-months 36
```

## Parametros explorados por defecto

El optimizador prueba una grilla pequena y editable de estos campos:

- `bb_length`
- `bb_mult`
- `rsi_length`
- `rsi_long_floor`
- `rsi_short_ceiling`
- `atr_length`
- `atr_min_ratio`
- `atr_stop_mult`
- `atr_target_mult`
- `ema_fast_length`
- `ema_slow_length`
- `macd_fast_length`
- `macd_slow_length`
- `macd_signal_length`
- `pullback_lookback`

## Recomendacion practica

Empieza con BTC 1D y un CSV largo, idealmente varios ciclos de mercado. Mira no solo `net_profit`, sino tambien:

1. `max_drawdown_pct`
2. `profit_factor`
3. `win_rate_pct`
4. `return_over_drawdown`

Una configuracion con retorno alto pero drawdown excesivo suele ser peor que otra algo menos rentable pero mas estable.

## Script de descarga

El script de descarga genera un CSV con estas columnas:

```text
timestamp,open,high,low,close,volume
```

Parametros principales:

1. `--symbol`: por ejemplo `BTCUSDT`.
2. `--interval`: por ejemplo `1d`, `4h`, `1h`.
3. `--market`: `spot`, `futures-um` o `futures-cm`.
4. `--start`: mes inicial en formato `YYYY-MM`.
5. `--end`: mes final en formato `YYYY-MM`. Si no se indica, usa el mes actual.
6. `--output`: CSV final unificado.
7. `--keep-temp`: conserva los CSV crudos descargados y descomprimidos.

## Script de Yahoo Finance

El script de Yahoo Finance tambien genera un CSV con estas columnas:

```text
timestamp,open,high,low,close,volume
```

Parametros principales:

1. `--symbol`: por ejemplo `NVDA`, `AAPL` o `MSFT`.
2. `--start`: fecha inicial en formato `YYYY-MM-DD`.
3. `--end`: fecha final en formato `YYYY-MM-DD`, inclusiva.
4. `--years-back`: si no se indica `--start`, descarga esta cantidad de anios hacia atras desde `--end` o desde hoy.
5. `--output`: CSV final unificado. Si no se indica, usa `backend/data/stocks/<TICKER>_1d_yahoo.csv`.
6. `--raw-prices`: usa OHLC sin ajustar. Por defecto usa OHLC ajustado de Yahoo, mas conveniente para backtesting de acciones.


