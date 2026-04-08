import { usePlatformData } from '../PlatformContext'
import CompoundSeasonalityManager from '../CompoundSeasonalityManager'

export default function CompoundSeasonalityPage() {
  const { pushToast } = usePlatformData()

  return <CompoundSeasonalityManager pushToast={pushToast} />
}