import {
  ArgentineDateInput,
  KpiBreakdown,
  KpiCard,
} from "../components/DashboardWidgets.jsx";

export default function DashboardOverview({
  dashboardKpis,
  dashboardKpiBusy,
  kpiPeriod,
  updateKpiPeriod,
  kpiDates,
  setKpiDates,
  loadDashboardKpis,
  openSection,
}) {
  return (
    <section className="section-view">
      <div className="page-heading"><div><div className="eyebrow">RESUMEN OPERATIVO</div><h1>Dashboard</h1><p>Actividad de rutas, entregas y controles de andén.</p></div><button className="button button-secondary" onClick={() => openSection("dashboard")}>Actualizar</button></div>
      <div className="card kpi-date-filter">
        <div className="card-heading">
          <div className="icon-tile indigo">◷</div>
          <div><h2>Período analizado</h2><p>Elegí el rango de fechas para consultar la operación.</p></div>
        </div>
        <div className="kpi-date-controls">
          <label>
            Período
            <select aria-label="Período del dashboard" value={kpiPeriod} onChange={(event) => updateKpiPeriod(event.target.value)} disabled={dashboardKpiBusy}>
              <option value="today">Hoy</option>
              <option value="yesterday">Ayer</option>
              <option value="last7">Últimos 7 días</option>
              <option value="thisMonth">Este mes</option>
              <option value="lastMonth">Mes anterior</option>
              <option value="custom">Rango personalizado</option>
            </select>
          </label>
          {kpiPeriod === "custom" && (
            <>
              <ArgentineDateInput label="Desde" value={kpiDates.from} onChange={(from) => setKpiDates((current) => ({ ...current, from }))} disabled={dashboardKpiBusy} />
              <ArgentineDateInput label="Hasta" value={kpiDates.to} onChange={(to) => setKpiDates((current) => ({ ...current, to }))} disabled={dashboardKpiBusy} />
              <button className="button button-primary" type="button" disabled={dashboardKpiBusy || !kpiDates.from || !kpiDates.to || kpiDates.from > kpiDates.to} onClick={() => loadDashboardKpis(kpiDates)}>
                {dashboardKpiBusy ? "Cargando..." : "Aplicar fechas"}
              </button>
            </>
          )}
        </div>
      </div>
      {dashboardKpis ? (
        <>
          <div className="kpi-grid">
            <KpiCard label="Viajes" value={dashboardKpis.routes?.total ?? 0} icon="⌁" />
            <KpiCard label="Viajes abiertos" value={dashboardKpis.routes?.abiertas ?? 0} icon="↗" tone="green" />
            <KpiCard label="Viajes cerrados" value={dashboardKpis.routes?.cerradas ?? 0} icon="✓" tone="green" />
            <KpiCard label="Remitos" value={dashboardKpis.deliveries?.total_remitos ?? 0} icon="▤" />
            <KpiCard label="Entregados" value={dashboardKpis.deliveries?.entregados ?? 0} icon="✓" tone="green" />
            <KpiCard label="No entregados" value={dashboardKpis.deliveries?.rechazados ?? 0} icon="!" tone="red" />
            <KpiCard label="Parciales" value={dashboardKpis.deliveries?.parciales ?? 0} icon="◐" />
            <KpiCard label="Pendientes" value={dashboardKpis.deliveries?.pendientes ?? 0} icon="…" />
            <KpiCard label="Procesados" value={dashboardKpis.deliveries?.procesados_porcentaje ?? "0%"} icon="%" />
            <KpiCard label="Efectividad" value={dashboardKpis.deliveries?.efectividad_porcentaje ?? "0%"} icon="↗" tone="green" />
          </div>
          <div className="card kpi-summary"><h2>Rendimiento de entregas</h2><strong>{dashboardKpis.deliveries?.efectividad_porcentaje ?? "0%"}</strong><p>{dashboardKpis.deliveries?.total_remitos ?? 0} remitos · {dashboardKpis.deliveries?.peso_total_transportado_kg ?? 0} kg · {dashboardKpis.deliveries?.volumen_total_transportado_m3 ?? 0} m³</p></div>
          <div className="kpi-chart-grid">
            <KpiBreakdown title="Resultado de entregas" items={dashboardKpis.charts?.delivery_results ?? []} labelKey="status" valueKey="count" />
            <KpiBreakdown title="Estado de viajes" items={dashboardKpis.charts?.trip_status ?? []} labelKey="status" valueKey="count" />
            <KpiBreakdown title="Motivos de no entrega" items={dashboardKpis.charts?.non_delivery_reasons ?? []} labelKey="reason" valueKey="count" />
            <KpiBreakdown title="Motivos de entrega parcial" items={dashboardKpis.charts?.partial_delivery_reasons ?? []} labelKey="reason" valueKey="count" />
          </div>
          <section className="card operations-table-card">
            <div className="card-heading"><div className="icon-tile violet">♙</div><div><h2>Rendimiento por chofer</h2><p>Resultados de remitos por conductor para el período seleccionado.</p></div></div>
            <div className="table-scroll"><table className="data-table">
              <thead><tr><th>Chofer</th><th>Total</th><th>Entregados</th><th>Parciales</th><th>No entregados</th><th>Pendientes</th></tr></thead>
              <tbody>{(dashboardKpis.charts?.driver_performance ?? []).map((driver) => <tr key={driver.driver}>
                <td><strong>{driver.driver}</strong></td><td>{driver.total}</td><td>{driver.delivered}</td><td>{driver.partial}</td><td>{driver.rejected}</td><td>{driver.pending}</td>
              </tr>)}</tbody>
            </table></div>
          </section>
        </>
      ) : <div className="card table-empty">{dashboardKpiBusy ? "Cargando indicadores del período..." : "No se pudieron cargar los indicadores del período."}</div>}
    </section>
  );
}
