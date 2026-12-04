import { useEffect, useState } from "react";
import { ArgentineDateInput } from "../components/DashboardWidgets.jsx";
import {
  formatArgentineDate,
  formatArgentineDateTime,
  formatReceivingWindows,
  formatWeight,
} from "../utils/dashboardUtils.js";

const deliveryStatusKeys = {
  delivered: new Set(["entregado", "entregado_conforme"]),
  partial: new Set(["parcial", "entrega_parcial"]),
  rejected: new Set(["rechazado", "rechazado_total"]),
};

const deliveryStatusLabels = {
  all: "Todas",
  delivered: "Entregados",
  partial: "Parciales",
  rejected: "Con novedad",
  pending: "Pendientes",
};

function getDeliveryStatusCounts(routes) {
  const counts = { delivered: 0, partial: 0, rejected: 0, pending: 0 };
  for (const route of routes) {
    for (const remito of route.remitos ?? []) {
      const status = String(remito.status ?? "").toLowerCase();
      const category = Object.entries(deliveryStatusKeys).find(([, values]) => values.has(status))?.[0]
        ?? "pending";
      counts[category] += 1;
    }
  }
  return counts;
}

function getLatestDeliveryUpdate(route) {
  const latest = (route.remitos ?? [])
    .map((remito) => remito.delivered_at)
    .filter(Boolean)
    .map((value) => new Date(value))
    .filter((date) => !Number.isNaN(date.getTime()))
    .sort((left, right) => right.getTime() - left.getTime())[0];
  if (!latest) return "Sin rendiciones";
  return formatArgentineDateTime(latest);
}

function getRouteDeliveryCounts(route) {
  return getDeliveryStatusCounts([route]);
}

function getRouteStatus(routeStatus) {
  const statuses = {
    planificada: { label: "Planificada", className: "planned" },
    en_curso: { label: "En curso", className: "in-progress" },
    bloqueada: { label: "Bloqueada", className: "blocked" },
    completada: { label: "Completada", className: "delivered" },
    cancelada: { label: "Cancelada", className: "inactive" },
  };
  return statuses[routeStatus] ?? { label: routeStatus ?? "Sin estado", className: "inactive" };
}

export default function RouteMonitorView({
  routeRows,
  openSection,
  routeDates,
  setRouteDates,
  onApplyDateFilter,
  dateFilterBusy,
  expandedRouteIds,
  setExpandedRouteIds,
  getStopIds,
  saveRouteOrder,
  toggleRouteUrgency,
  moveRouteStop,
  onSelectRoute,
}) {
  const [now, setNow] = useState(() => new Date());
  const [deliveryFilter, setDeliveryFilter] = useState("all");
  const allRoutes = routeRows.filter(
    (route) => route.route_status !== "cancelada" || (route.remitos ?? []).length > 0,
  );
  const deliveryCounts = getDeliveryStatusCounts(allRoutes);
  const totalDeliveries = Object.values(deliveryCounts).reduce((total, count) => total + count, 0);
  const deliveredPercent = totalDeliveries
    ? Math.round((deliveryCounts.delivered / totalDeliveries) * 100)
    : 0;
  const chartCircumference = 2 * Math.PI * 42;
  const chartSegments = [
    { key: "delivered", color: "#16a34a" },
    { key: "partial", color: "#ca8a04" },
    { key: "rejected", color: "#dc2626" },
    { key: "pending", color: "#eab308" },
  ];
  let chartOffset = 0;
  const filteredRoutes = deliveryFilter === "all"
    ? allRoutes
    : allRoutes.filter((route) => {
      const counts = getRouteDeliveryCounts(route);
      return counts[deliveryFilter] > 0;
    });
  const blockedRouteCount = allRoutes.filter(
    (route) => route.route_status === "bloqueada",
  ).length;
  const completedRouteCount = allRoutes.filter(
    (route) => route.route_status === "completada",
  ).length;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <section className="section-view route-monitor-view">
      <div className="page-heading">
        <div>
          <div className="eyebrow">SEGUIMIENTO OPERATIVO</div>
          <h1>Monitor de rutas</h1>
          <p>Encontrá el estado de cada viaje y abrí el detalle solo cuando lo necesites.</p>
        </div>
        <div className="route-monitor-header-actions">
          <div className="route-monitor-clock" aria-label={`Hora local ${new Intl.DateTimeFormat("es-AR", { timeStyle: "medium" }).format(now)}`}>
            <span className="route-monitor-live-dot" />
            <span><strong>{new Intl.DateTimeFormat("es-AR", { timeStyle: "medium" }).format(now)}</strong><small>Hora local</small></span>
          </div>
          <button className="button button-secondary" type="button" onClick={() => openSection("route-monitor")}>Actualizar</button>
          <button className="button button-primary route-monitor-create-button" type="button" onClick={() => openSection("routes")}>+ Nueva hoja</button>
        </div>
      </div>
      <section className="route-monitor-overview" aria-label="Resumen de entregas del período">
        <div className="card route-monitor-chart-card">
          <div>
            <span className="route-monitor-overview-kicker">EFECTIVIDAD DE ENTREGA</span>
            <h2>Rendimiento del período</h2>
            <p>{totalDeliveries} remitos en {allRoutes.length} hojas de ruta</p>
          </div>
          <div className="route-monitor-chart-layout">
            <div className="route-monitor-donut" role="img" aria-label={`${deliveredPercent}% de entregas conformes`}>
              <svg viewBox="0 0 100 100" aria-hidden="true">
                <circle className="route-monitor-donut-track" cx="50" cy="50" r="42" />
                <g transform="rotate(-90 50 50)">
                  {chartSegments.map((segment) => {
                    const count = deliveryCounts[segment.key];
                    const segmentLength = totalDeliveries
                      ? (count / totalDeliveries) * chartCircumference
                      : 0;
                    const currentOffset = chartOffset;
                    chartOffset += segmentLength;
                    return count > 0 ? (
                      <circle
                        key={segment.key}
                        className="route-monitor-donut-segment"
                        cx="50"
                        cy="50"
                        r="42"
                        stroke={segment.color}
                        strokeDasharray={`${segmentLength} ${chartCircumference - segmentLength}`}
                        strokeDashoffset={-currentOffset}
                      />
                    ) : null;
                  })}
                </g>
              </svg>
              <span><strong>{deliveredPercent}%</strong><small>conformes</small></span>
            </div>
            <div className="route-monitor-chart-legend">
              {chartSegments.map((segment) => (
                <button
                  type="button"
                  key={segment.key}
                  className={`route-monitor-chart-key route-monitor-chart-key-${segment.key} ${deliveryFilter === segment.key ? "selected" : ""}`}
                  onClick={() => setDeliveryFilter((current) => current === segment.key ? "all" : segment.key)}
                  aria-pressed={deliveryFilter === segment.key}
                >
                  <i style={{ backgroundColor: segment.color }} />
                  <span>{deliveryStatusLabels[segment.key]}</span>
                  <strong>{deliveryCounts[segment.key]}</strong>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="card route-monitor-summary-card">
          <span className="route-monitor-overview-kicker">ESTADO DE LA OPERACIÓN</span>
          <h2>Hojas de ruta</h2>
          <div className="route-monitor-summary-stats">
            <div><strong>{allRoutes.length}</strong><span>En el período</span></div>
            <div><strong>{blockedRouteCount}</strong><span>Bloqueadas</span></div>
            <div><strong>{completedRouteCount}</strong><span>Completadas</span></div>
            <div><strong>{deliveryCounts.pending}</strong><span>Por entregar</span></div>
          </div>
          <p>Última actualización <strong>{new Intl.DateTimeFormat("es-AR", { timeStyle: "short" }).format(now)}</strong></p>
        </div>
      </section>
      <section className="card operations-table-card">
        <div className="card-heading">
          <div className="icon-tile slate">⌁</div>
          <div><h2>Organización de paradas</h2><p>Consultá todas las hojas del período y organizá las paradas que siguen pendientes.</p></div>
          <strong className="table-count">{allRoutes.length} rutas</strong>
        </div>
        <div className="date-filter-row">
          <ArgentineDateInput
            label="Desde"
            value={routeDates.from}
            onChange={(from) => {
              const nextDates = { ...routeDates, from };
              setRouteDates(nextDates);
              if (from && nextDates.to) void onApplyDateFilter(nextDates);
            }}
          />
          <ArgentineDateInput
            label="Hasta"
            value={routeDates.to}
            onChange={(to) => {
              const nextDates = { ...routeDates, to };
              setRouteDates(nextDates);
              if (nextDates.from && to) void onApplyDateFilter(nextDates);
            }}
          />
          <button
            className="button button-secondary"
            type="button"
            onClick={() => void onApplyDateFilter(routeDates)}
            disabled={
              dateFilterBusy ||
              !routeDates.from ||
              !routeDates.to ||
              routeDates.from > routeDates.to
            }
          >
            {dateFilterBusy ? "Filtrando..." : "Filtrar rutas"}
          </button>
        </div>
        {allRoutes.length > 0 && (
          <div className="route-monitor-table-wrap">
            <div className="route-monitor-table-heading">
              <div><h3>Rutas del período</h3><span>{filteredRoutes.length} de {allRoutes.length} hojas · seleccioná una fila para ver el detalle</span></div>
              {deliveryFilter !== "all" && (
                <button className="route-monitor-clear-filter" type="button" onClick={() => setDeliveryFilter("all")}>
                  Limpiar filtro: {deliveryStatusLabels[deliveryFilter]} ×
                </button>
              )}
            </div>
            <div className="table-scroll">
              <table className="data-table route-monitor-table">
                <thead>
                  <tr>
                    <th>HOJA DE RUTA</th>
                    <th>CHOFER / UNIDAD</th>
                    <th>ESTADO</th>
                    <th>REMITOS</th>
                    <th>PROGRESO</th>
                    <th>ÚLTIMA RENDICIÓN</th>
                    <th><span className="sr-only">Acciones</span></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRoutes.length > 0 ? filteredRoutes.map((route) => {
                    const counts = getRouteDeliveryCounts(route);
                    const routeTotal = (route.remitos ?? []).length;
                    const routeCompleted = counts.delivered + counts.partial + counts.rejected;
                    const getPercent = (count) => routeTotal ? `${(count / routeTotal) * 100}%` : "0%";
                    const routeStatus = getRouteStatus(route.route_status);
                    return (
                      <tr
                        key={route.route_id}
                        className="route-monitor-table-row"
                        tabIndex={0}
                        onClick={() => onSelectRoute(route)}
                        onDoubleClick={() => onSelectRoute(route)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelectRoute(route);
                          }
                        }}
                        aria-label={`Abrir detalle de la hoja de ruta ${route.route_code}`}
                      >
                        <td><strong>{route.route_code}</strong><small>{formatArgentineDate(route.scheduled_date)} · {String(route.scheduled_time ?? "—").slice(0, 5)}</small></td>
                        <td><strong>{route.driver_name ?? "Sin chofer"}</strong><small>{route.plate ?? "Unidad sin asignar"}</small></td>
                        <td><span className={`status-tag ${routeStatus.className}`}>{routeStatus.label}</span></td>
                        <td>
                          <strong>{routeTotal}</strong>
                          <small>
                            {counts.delivered} entregados · {counts.partial} parciales · {counts.rejected} con novedad · {counts.pending} pendientes
                          </small>
                        </td>
                        <td>
                          <div className="route-monitor-progress" aria-label={`${routeCompleted} de ${routeTotal} remitos rendidos`}>
                            {[
                              ["delivered", counts.delivered],
                              ["partial", counts.partial],
                              ["rejected", counts.rejected],
                              ["pending", counts.pending],
                            ].map(([tone, count]) => count > 0 && (
                              <span key={tone} className={tone} style={{ width: getPercent(count) }} />
                            ))}
                          </div>
                          <small>{routeTotal ? Math.round((routeCompleted / routeTotal) * 100) : 0}% completado</small>
                        </td>
                        <td>{getLatestDeliveryUpdate(route)}</td>
                        <td><button className="route-monitor-open-detail" type="button" onClick={(event) => { event.stopPropagation(); onSelectRoute(route); }}>Ver detalle <span aria-hidden="true">→</span></button></td>
                      </tr>
                    );
                  }) : (
                    <tr><td className="table-empty" colSpan="7">No hay hojas con remitos en estado «{deliveryStatusLabels[deliveryFilter].toLowerCase()}».</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {filteredRoutes.length > 0 ? (
          <div className="route-monitor-list">
            {filteredRoutes.map((route) => {
              const routeRemitos = route.remitos ?? [];
              const canOrganizeStops = ["planificada", "en_curso"].includes(route.route_status);
              const pendingStops = routeRemitos.filter(
                (remito) => !["entregado", "rechazado", "parcial"].includes(remito.status),
              );
              const displayStops = canOrganizeStops ? pendingStops : routeRemitos;
              const sortedStops = [...displayStops].sort(
                (left, right) =>
                  (left.stop_order ?? Number.MAX_SAFE_INTEGER) -
                    (right.stop_order ?? Number.MAX_SAFE_INTEGER) ||
                  String(left.remito_number).localeCompare(String(right.remito_number), "es"),
              );
              const stopIds = canOrganizeStops
                ? getStopIds(route)
                : sortedStops.map((remito) => remito.id);
              const routeStatus = getRouteStatus(route.route_status);
              const counts = getRouteDeliveryCounts(route);
              const isExpanded = expandedRouteIds.includes(route.route_id);
              return (
                <article
                  className={`route-monitor-card route-monitor-card-clickable ${route.route_status === "en_curso" ? "route-monitor-card-in-progress" : route.route_status === "planificada" ? "route-monitor-card-planned" : ""}`}
                  key={route.route_id}
                  role="group"
                  tabIndex={0}
                  aria-label={`Abrir detalle de la hoja de ruta ${route.route_code}`}
                  onClick={(event) => {
                    if (event.target.closest("button, a, input, select, label")) return;
                    onSelectRoute(route);
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelectRoute(route);
                    }
                  }}
                >
                  <div className="route-monitor-card-heading">
                    <div><span className="route-monitor-label">HOJA DE RUTA</span><h3>{route.route_code}</h3></div>
                    <span className={`status-tag ${routeStatus.className}`}>{routeStatus.label}</span>
                  </div>
                  <div className="route-monitor-facts">
                    <div><small>Fecha y hora</small><strong>{formatArgentineDate(route.scheduled_date)} · {String(route.scheduled_time ?? "—").slice(0, 5)}</strong></div>
                    <div><small>Unidad</small><strong>{route.plate ?? "Sin asignar"}</strong></div>
                    <div><small>Chofer</small><strong>{route.driver_name ?? "Sin asignar"}</strong></div>
                    <div><small>Paradas</small><strong>{routeRemitos.length} · {pendingStops.length} pendientes</strong></div>
                  </div>
                  <small className="route-monitor-delivery-summary">
                    {counts.delivered} entregados · {counts.partial} parciales · {counts.rejected} con novedad · {counts.pending} pendientes
                  </small>
                  <button
                    className="route-monitor-toggle"
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedRouteIds((current) =>
                      isExpanded
                        ? current.filter((id) => id !== route.route_id)
                        : [...current, route.route_id],
                    )}
                  >
                    {displayStops.length === 0
                      ? "Sin remitos en esta hoja"
                      : `${isExpanded ? "Ocultar" : "Ver"} ${canOrganizeStops ? "paradas pendientes" : "remitos"}${canOrganizeStops ? " y organizar orden" : ""}`}
                    {displayStops.length > 0 && <span>{isExpanded ? "−" : "+"}</span>}
                  </button>
                  {isExpanded && displayStops.length > 0 && (
                    <div className="route-monitor-details">
                      <div className="route-stops-heading">
                        <strong>Paradas de {route.route_code}</strong>
                        {canOrganizeStops && pendingStops.length > 0 && <div>
                          <button className="button button-secondary" type="button" onClick={() => saveRouteOrder(route, "automatic")}>Ordenar automáticamente</button>
                          <button className="button button-primary" type="button" onClick={() => saveRouteOrder(route, "manual")}>Guardar orden manual</button>
                        </div>}
                      </div>
                      <ol className="route-stop-list">
                        {stopIds.map((stopId, index) => {
                          const stop = displayStops.find((item) => item.id === stopId);
                          if (!stop) return null;
                          const stopStatus = deliveryStatusLabels[
                            Object.entries(deliveryStatusKeys).find(([, values]) =>
                              values.has(String(stop.status ?? "").toLowerCase()),
                            )?.[0] ?? "pending"
                          ];
                          return (
                            <li key={stop.id}>
                              <span className="route-stop-number">{index + 1}</span>
                              <div className="route-stop-details">
                                <strong>{stop.client_name} · Remito {stop.remito_number}</strong>
                                {!canOrganizeStops && <small>Estado: {stopStatus}</small>}
                                <span>{stop.address}</span>
                                <small>
                                  Recepción: {formatReceivingWindows(stop)}
                                  {stop.receives_in_transit === false ? " · No recibe mercadería en tránsito" : ""}
                                </small>
                                <small>
                                  {formatWeight(Number(stop.weight_kg ?? 0))} kg · {stop.packages_count ?? 0} bultos · {stop.pallets_count ?? 0} pallets · {formatWeight(Number(stop.volume_m3 ?? 0))} m³
                                </small>
                              </div>
                              {canOrganizeStops && <>
                                <label className="urgent-stop">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(stop.route_urgent)}
                                    onChange={(event) => toggleRouteUrgency(route, stop.id, event.target.checked)}
                                  />
                                  Excepción urgente
                                </label>
                                <div className="stop-order-actions">
                                  <button type="button" aria-label="Mover parada hacia arriba" disabled={index === 0} onClick={() => moveRouteStop(route, index, -1)}>↑</button>
                                  <button type="button" aria-label="Mover parada hacia abajo" disabled={index === stopIds.length - 1} onClick={() => moveRouteStop(route, index, 1)}>↓</button>
                                </div>
                              </>}
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <div className="table-empty">
            {allRoutes.length === 0
              ? "No hay hojas de ruta en el período seleccionado."
              : `No hay rutas con remitos en estado «${deliveryStatusLabels[deliveryFilter].toLowerCase()}».`}
          </div>
        )}
      </section>
    </section>
  );
}
