import { NavLink, Outlet } from 'react-router-dom'
import PageHero from '../layout/PageHero'

export default function AlgorithmsPage() {
  return (
    <>
      <PageHero
        title="SimpleSeasonal"
        description="Administrá seasonals, builder seasonal y corridas de backtesting desde rutas dedicadas al nuevo dominio del producto."
      />

      <section className="panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Seasonals</p>
            <h2>Area operativa</h2>
          </div>
          <div className="view-switch" role="tablist" aria-label="Secciones de algoritmos">
            <NavLink to="/algorithms/seasonals" className={({ isActive }) => `view-switch-button ${isActive ? 'active' : ''}`}>
              Seasonals
            </NavLink>
            <NavLink to="/algorithms/create" className={({ isActive }) => `view-switch-button ${isActive ? 'active' : ''}`}>
              Crear
            </NavLink>
            <NavLink to="/algorithms/optimize" className={({ isActive }) => `view-switch-button ${isActive ? 'active' : ''}`}>
              Optimizar
            </NavLink>
          </div>
        </div>
      </section>

      <Outlet />
    </>
  )
}