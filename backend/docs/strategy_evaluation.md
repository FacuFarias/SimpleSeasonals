# Metodologia de Evaluacion

## Alcance inicial

- Exchange de referencia: Binance.
- Mercado: Futures.
- Pares iniciales: BTCUSDT, ETHUSDT, BNBUSDT.
- Timeframes objetivo: 15m, 1h, 4h, 1d.
- Prioridad inicial: 1h y 4h.

## Reglas de comparacion

- Todas las estrategias deben usar al menos tres indicadores conocidos.
- Todas deben correr con el mismo esquema de sizing y costos.
- No comparar estrategias con entradas intrabar contra otras evaluadas al cierre de vela.
- Mantener slippage y comision constantes durante la comparacion.

## Metricas minimas

- Profit factor.
- Win rate.
- Max drawdown.
- Total net profit.
- Numero de operaciones.
- Robustez visual de la curva de equity.

## Filtro inicial

Una estrategia pasa a la siguiente ronda si:

- Mantiene drawdown controlado en 1h y 4h.
- No depende de un solo activo.
- Su curva de equity no es erratica.
- No presenta pocas operaciones por sesgo de muestra.

## Riesgos a vigilar

- Sobreajuste por parametros.
- Diferencias entre cierre de vela y evaluacion intrabar.
- Costos subestimados.
- Repaint y sesgo de anticipacion.
