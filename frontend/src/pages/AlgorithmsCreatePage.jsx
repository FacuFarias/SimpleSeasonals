import { useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import AlgorithmBuilder from '../AlgorithmBuilder'
import { usePlatformData } from '../PlatformContext'

export default function AlgorithmsCreatePage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { algorithms, createAlgorithm, pushToast, updateAlgorithm } = usePlatformData()

  const editSlug = searchParams.get('edit') || ''
  const editingAlgorithm = useMemo(
    () => algorithms.find((algorithm) => algorithm.slug === editSlug) || null,
    [algorithms, editSlug],
  )

  async function handleSubmit(payload) {
    const result = editingAlgorithm
      ? await updateAlgorithm(editingAlgorithm.slug, payload)
      : await createAlgorithm(payload)
    navigate('/algorithms/manage')
    return result
  }

  function handleCancelEdit() {
    navigate('/algorithms/manage')
  }

  return (
    <section className="panel card-stack">
      <div className="panel-header compact">
        <div>
          <p className="section-kicker">Algoritmos</p>
          <h2>{editingAlgorithm ? 'Editar estrategia custom' : 'Crear estrategia custom'}</h2>
        </div>
      </div>

      <AlgorithmBuilder
        pushToast={pushToast}
        onCreated={handleSubmit}
        editingAlgorithm={editingAlgorithm}
        onCancelEdit={handleCancelEdit}
      />
    </section>
  )
}