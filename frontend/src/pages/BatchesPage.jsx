import BatchDownloadsManager from '../BatchDownloadsManager'
import { usePlatformData } from '../PlatformContext'

export default function BatchesPage() {
  const { pushToast, currentUser } = usePlatformData()
  if (currentUser?.role !== 'admin') {
    return (
      <section className="mono-grid-page">
        <section className="panel">
          <h2>Batches restringidos</h2>
          <p>La gestión de batches está reservada para perfiles administradores.</p>
        </section>
      </section>
    )
  }
  return <BatchDownloadsManager pushToast={pushToast} />
}