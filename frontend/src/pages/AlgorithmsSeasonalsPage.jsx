import AlgorithmsManagementPanel from '../components/AlgorithmsManagementPanel'
import { isSeasonalStrategy } from '../platformUtils'

export default function AlgorithmsSeasonalsPage() {
  return (
    <AlgorithmsManagementPanel
      headerKicker="Seasonals"
      title="Estrategias seasonals"
      emptyMessage="No hay seasonals puras todavia. Crealas desde Builder activando solo filtros estacionales como dias de la semana, rango de fechas o fechas recurrentes."
      createButtonLabel="Crear seasonal"
      filterAlgorithm={isSeasonalStrategy}
    />
  )
}