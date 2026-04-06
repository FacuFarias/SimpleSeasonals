import BatchDownloadsManager from '../BatchDownloadsManager'
import { usePlatformData } from '../PlatformContext'

export default function BatchesPage() {
  const { pushToast } = usePlatformData()
  return <BatchDownloadsManager pushToast={pushToast} />
}