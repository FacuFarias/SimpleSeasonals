import { useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import BacktestingManager from '../BacktestingManager'
import { usePlatformData } from '../PlatformContext'

export default function BacktestingPage() {
  const [searchParams] = useSearchParams()
  const { pushToast, refreshAll } = usePlatformData()

  const initialSelection = useMemo(
    () => ({
      algorithmId: searchParams.get('algorithmId') || '',
      datasetId: searchParams.get('datasetId') || '',
      jobId: searchParams.get('jobId') || '',
    }),
    [searchParams],
  )

  return <BacktestingManager pushToast={pushToast} onAlgorithmSaved={refreshAll} initialSelection={initialSelection} />
}