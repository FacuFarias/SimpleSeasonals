import { useNavigate } from 'react-router-dom'
import AlgorithmOptimizer from '../AlgorithmOptimizer'
import { usePlatformData } from '../PlatformContext'

export default function AlgorithmsOptimizePage() {
  const navigate = useNavigate()
  const { pushToast, refreshAll } = usePlatformData()

  async function handleOptimizationCaptured(payload) {
    await refreshAll()
    const query = new URLSearchParams()
    if (payload?.algorithmId) {
      query.set('algorithmId', payload.algorithmId)
    }
    if (payload?.datasetId) {
      query.set('datasetId', payload.datasetId)
    }
    if (payload?.jobId) {
      query.set('jobId', payload.jobId)
    }
    const suffix = query.toString() ? `?${query.toString()}` : ''
    navigate(`/backtesting${suffix}`)
  }

  return (
    <section className="panel card-stack">
      <div className="panel-header compact">
        <div>
          <p className="section-kicker">Optimizacion</p>
          <h2>Configurar optimizacion</h2>
        </div>
      </div>

      <AlgorithmOptimizer pushToast={pushToast} onOptimizationCaptured={handleOptimizationCaptured} />
    </section>
  )
}