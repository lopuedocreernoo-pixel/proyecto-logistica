import { useEffect, useState } from "react";
import { formatArgentineDateTime } from "../utils/dashboardUtils.js";

function formatStatus(status) {
  return {
    planificada: "Planificada",
    en_curso: "En camino",
    completada: "Completada",
    cancelada: "Cancelada",
  }[status] ?? status ?? "Sin estado";
}

export default function TrackingPage({ token }) {
  const [tracking, setTracking] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let timer;
    const loadTracking = async () => {
      try {
        const response = await fetch(`/api/tracking/${encodeURIComponent(token)}`, {
          cache: "no-store",
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          if (active) setTracking(null);
          throw new Error(body.error || "No se pudo consultar el seguimiento.");
        }
        if (active) {
          setTracking(body);
          setError("");
        }
      } catch (requestError) {
        if (active) setError(requestError.message || "No se pudo consultar el seguimiento.");
      } finally {
        if (active) timer = window.setTimeout(loadTracking, 30000);
      }
    };
    void loadTracking();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [token]);

  const latitude = Number(tracking?.latitude);
  const longitude = Number(tracking?.longitude);
  const hasPosition = Number.isFinite(latitude) && Number.isFinite(longitude);
  const mapUrl = hasPosition
    ? `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=15/${latitude}/${longitude}`
    : "";

  return (
    <main className="customer-public-page">
      <section className="customer-public-card">
        <div className="eyebrow">SEGUIMIENTO DE ENTREGA</div>
        <h1>Tu pedido en camino</h1>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {!tracking && !error && <p className="table-empty">Cargando el seguimiento...</p>}
        {tracking && (
          <>
            <div className="tracking-status">
              <span className="tracking-live-dot" />
              <strong>{formatStatus(tracking.route_status)}</strong>
              <span>{tracking.route_code}</span>
            </div>
            <h2>{tracking.client_name}</h2>
            <p>La ubicación se actualiza automáticamente mientras el chofer comparte su recorrido.</p>
            {hasPosition ? (
              <div className="tracking-location">
                <div>
                  <strong>Última ubicación disponible</strong>
                  <small>
                    {tracking.location_updated_at
                      ? formatArgentineDateTime(tracking.location_updated_at)
                      : "Actualización pendiente"}
                  </small>
                </div>
                <a className="button button-primary" href={mapUrl} target="_blank" rel="noreferrer">
                  Ver ubicación en el mapa
                </a>
              </div>
            ) : (
              <div className="tracking-location-pending">
                Todavía no hay una ubicación disponible. Volvé a consultar en unos minutos.
              </div>
            )}
            <section className="tracking-deliveries">
              <h3>Remitos de esta entrega</h3>
              {tracking.deliveries?.length ? (
                <ul>
                  {tracking.deliveries.map((delivery) => (
                    <li key={`${delivery.remito_number}-${delivery.stop_order ?? ""}`}>
                      <strong>Remito {delivery.remito_number}</strong>
                      <span>{delivery.address || "Destino a confirmar"}</span>
                    </li>
                  ))}
                </ul>
              ) : <p>No hay remitos asociados a este enlace.</p>}
            </section>
          </>
        )}
        <small className="tracking-refresh-note">Esta página se actualiza cada 30 segundos.</small>
      </section>
    </main>
  );
}
