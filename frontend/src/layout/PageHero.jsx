import { usePlatformData } from '../PlatformContext'

export default function PageHero({ eyebrow = 'SimpleSeasonal', title, description = '', showRefresh = true }) {
  const { refreshAll } = usePlatformData()

  return (
    <section className="hero-panel">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {description ? <p className="hero-copy">{description}</p> : null}
      </div>
      {showRefresh ? (
        <div className="hero-actions">
          <button className="icon-button" type="button" onClick={refreshAll} aria-label="Actualizar">
            <RefreshIcon />
          </button>
        </div>
      ) : null}
    </section>
  )
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4v6h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}