import { formatReceivingWindows, formatWeight } from "../utils/dashboardUtils.js";

export default function DriverDeliveriesView({
  driverRoutes,
  openSection,
  deliveryFeedback,
  error,
  setError,
  deliveryDrafts,
  setDeliveryDrafts,
  deliveryBusyId,
  submitDeliveryResult,
}) {
  return (
    <section className="section-view">
      <div className="page-heading">
        <div><div className="eyebrow">JORNADA DE REPARTO</div><h1>Mis entregas</h1><p>Consultá las rutas asignadas para hoy y registrá el resultado de cada remito.</p></div>
        <button className="button button-secondary" type="button" onClick={() => openSection("driver")}>Actualizar rutas</button>
      </div>
      {deliveryFeedback && <div className="success-banner" role="status">{deliveryFeedback}</div>}
      {error && <div className="error-banner" role="alert"><span>!</span>{error}<button type="button" onClick={() => setError("")} aria-label="Cerrar">×</button></div>}
      {driverRoutes.length > 0 ? driverRoutes.map((route) => {
        const pendingStops = (route.remitos ?? []).filter(
          (remito) => !["entregado", "rechazado", "parcial"].includes(remito.status),
        );
        return (
          <section className="card operations-table-card driver-route-card" key={route.route_id}>
            <div className="card-heading">
              <div className="icon-tile indigo">⌁</div>
              <div><h2>{route.route_code}</h2><p>{route.origin_warehouse_name || "Origen no especificado"} · {String(route.scheduled_time ?? "").slice(0, 5)} · {route.carrier_company || "Transporte propio"}</p></div>
              <span className="status-tag">{route.route_status}</span>
            </div>
            {pendingStops.length > 0 ? pendingStops.map((remito) => {
              const draft = deliveryDrafts[remito.id] ?? {};
              return (
                <article className="driver-stop" key={remito.id}>
                  <div className="driver-stop-heading">
                    <div><strong>Remito {remito.remito_number}</strong><span>{remito.client_name}{remito.client_warehouse_name ? ` · ${remito.client_warehouse_name}` : ""}</span></div>
                    <span>{remito.address}</span>
                  </div>
                  <div className="driver-stop-details">
                    {(remito.receiving_start || remito.receiving_start_2) && <span>Recepción: {formatReceivingWindows(remito)}</span>}
                    {remito.receives_in_transit === false && <strong>No recibe mercadería en tránsito</strong>}
                    <span>{formatWeight(Number(remito.weight_kg ?? 0))} kg</span>
                  </div>
                  <div className="driver-result-form">
                    <label>Resultado
                      <select
                        value={draft.status ?? ""}
                        onChange={(event) => setDeliveryDrafts((current) => ({
                          ...current,
                          [remito.id]: { ...current[remito.id], status: event.target.value },
                        }))}
                      >
                        <option value="">Seleccionar resultado</option>
                        <option value="entregado_conforme">Entregado completo</option>
                        <option value="entrega_parcial">Entrega parcial</option>
                        <option value="rechazado_total">No entregado</option>
                      </select>
                    </label>
                    {draft.status && draft.status !== "entregado_conforme" && (
                      <label>Motivo
                        <input
                          type="text"
                          maxLength={1000}
                          value={draft.reason ?? ""}
                          onChange={(event) => setDeliveryDrafts((current) => ({
                            ...current,
                            [remito.id]: { ...current[remito.id], reason: event.target.value },
                          }))}
                          placeholder="Indicá el motivo"
                        />
                      </label>
                    )}
                    <button
                      className="button button-primary"
                      type="button"
                      disabled={deliveryBusyId === remito.id}
                      onClick={() => submitDeliveryResult(route, remito)}
                    >
                      {deliveryBusyId === remito.id ? "Guardando..." : "Registrar resultado"}
                    </button>
                  </div>
                </article>
              );
            }) : <div className="table-empty">Todos los remitos de esta ruta ya tienen un resultado.</div>}
          </section>
        );
      }) : <div className="card table-empty">No tenés rutas pendientes asignadas para hoy.</div>}
    </section>
  );
}
