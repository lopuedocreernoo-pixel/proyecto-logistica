import { useEffect, useMemo, useRef, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Polyline,
  Popup,
  TileLayer,
  useMap,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import {
  formatArgentineDate,
  formatArgentineDateTime,
  formatWeight,
} from "../utils/dashboardUtils.js";

const deliveryStatusStyles = {
  entregado: { label: "Entregado", tone: "delivered", color: "#12b76a" },
  entregado_conforme: { label: "Entregado", tone: "delivered", color: "#12b76a" },
  parcial: { label: "Parcial", tone: "partial", color: "#f79009" },
  entrega_parcial: { label: "Parcial", tone: "partial", color: "#f79009" },
  rechazado: { label: "No entregado", tone: "rejected", color: "#f04438" },
  rechazado_total: { label: "No entregado", tone: "rejected", color: "#f04438" },
};
const administrativeDeliveryOptions = [
  { value: "entregado_conforme", label: "ENTREGADO", tone: "delivered" },
  { value: "rechazado_total", label: "NO ENTREGADO", tone: "rejected" },
  { value: "entrega_parcial", label: "ENTREGA PARCIAL", tone: "partial" },
];
const administrativeDeliveryReasons = {
  rechazado_total: [
    "Cliente cerrado",
    "Domicilio incorrecto",
    "Rechazo del cliente",
    "Unidad con desperfecto",
    "Otro motivo",
  ],
  entrega_parcial: [
    "Faltante de mercadería",
    "Mercadería dañada",
    "Recepción parcial autorizada",
    "Otro motivo",
  ],
};

function getCoordinates(latitude, longitude) {
  if (
    latitude === null ||
    latitude === undefined ||
    latitude === "" ||
    longitude === null ||
    longitude === undefined ||
    longitude === ""
  ) {
    return null;
  }
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180 ||
    (lat === 0 && lng === 0)
  ) {
    return null;
  }
  return [lat, lng];
}

function FitRouteBounds({ positions }) {
  const map = useMap();
  useEffect(() => {
    if (positions.length === 1) {
      map.setView(positions[0], 13);
    } else if (positions.length > 1) {
      map.fitBounds(positions, { padding: [36, 36], maxZoom: 14 });
    }
  }, [map, positions]);
  return null;
}

function getStatus(remito) {
  const normalized = String(remito.status ?? "").toLowerCase();
  return deliveryStatusStyles[normalized] ?? {
    label: "Pendiente",
    tone: "pending",
    color: "#98a2b3",
  };
}

function formatDeliveryTime(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return formatArgentineDateTime(date);
}

function getAuthorizationHeaders(authToken) {
  return { Authorization: ["Bearer", authToken].join(" ") };
}

export default function RouteDetailModal({
  route,
  authToken,
  canAdminister = false,
  canOperateRoute = false,
  onRouteUpdated,
  onClose,
}) {
  const dialogRef = useRef(null);
  const [expandedRemitos, setExpandedRemitos] = useState([]);
  const [evidenceError, setEvidenceError] = useState("");
  const [closureReason, setClosureReason] = useState("");
  const [closureFiles, setClosureFiles] = useState([]);
  const [closureDeliveryResults, setClosureDeliveryResults] = useState({});
  const [adminActionBusy, setAdminActionBusy] = useState(false);
  const [adminActionError, setAdminActionError] = useState("");
  const [closureImagePreviews, setClosureImagePreviews] = useState({});
  const [closureImagePreviewErrors, setClosureImagePreviewErrors] = useState({});
  const closureAttachments = route.administrative_closure?.attachments ?? [];

  const remitos = useMemo(
    () => [...(route.remitos ?? [])].sort((left, right) => {
      const leftOrder = Number(left.stop_order);
      const rightOrder = Number(right.stop_order);
      if (Number.isFinite(leftOrder) && Number.isFinite(rightOrder)) {
        return leftOrder - rightOrder;
      }
      if (Number.isFinite(leftOrder)) return -1;
      if (Number.isFinite(rightOrder)) return 1;
      return String(left.remito_number).localeCompare(String(right.remito_number), "es");
    }),
    [route.remitos],
  );
  const stops = useMemo(() => remitos.map((remito, index) => ({
    remito,
    sequence: index + 1,
    position: getCoordinates(remito.latitude, remito.longitude),
    status: getStatus(remito),
  })), [remitos]);
  const originPosition = getCoordinates(route.origin_latitude, route.origin_longitude);
  const mapPoints = useMemo(() => [
    ...(originPosition ? [originPosition] : []),
    ...stops.flatMap((stop) => stop.position ? [stop.position] : []),
  ], [originPosition?.[0], originPosition?.[1], stops]);
  const delivered = stops.filter((stop) => stop.status.tone === "delivered").length;
  const rejected = stops.filter((stop) => stop.status.tone === "rejected").length;
  const partial = stops.filter((stop) => stop.status.tone === "partial").length;
  const completed = delivered + rejected + partial;
  const deliveredWeight = remitos.reduce((total, remito) => (
    ["entregado", "entregado_conforme"].includes(String(remito.status).toLowerCase())
      ? total + Number(remito.weight_kg ?? 0)
      : total
  ), 0);
  const totalWeight = remitos.reduce(
    (total, remito) => total + Number(remito.weight_kg ?? 0),
    0,
  );
  const completionPercent = remitos.length
    ? Math.round((completed / remitos.length) * 100)
    : 0;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const objectUrls = [];
    const imageAttachments = closureAttachments.filter(
      (attachment) =>
        attachment.content_type === "image/jpeg" ||
        attachment.content_type === "image/png",
    );
    setClosureImagePreviews({});
    setClosureImagePreviewErrors({});

    void Promise.all(imageAttachments.map(async (attachment) => {
      try {
        const response = await fetch(
          `/api/routes/${encodeURIComponent(route.route_id)}/closure-files/${encodeURIComponent(attachment.id)}`,
          { headers: getAuthorizationHeaders(authToken) },
        );
        if (!response.ok) {
          throw new Error(`No se pudo cargar la vista previa (${response.status}).`);
        }
        const objectUrl = URL.createObjectURL(await response.blob());
        objectUrls.push(objectUrl);
        return { id: attachment.id, objectUrl };
      } catch (error) {
        return {
          id: attachment.id,
          error: error.message || "No se pudo cargar la vista previa.",
        };
      }
    })).then((results) => {
      if (!active) {
        objectUrls.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
        return;
      }
      setClosureImagePreviews(Object.fromEntries(
        results
          .filter((result) => result.objectUrl)
          .map(({ id, objectUrl }) => [id, objectUrl]),
      ));
      setClosureImagePreviewErrors(Object.fromEntries(
        results
          .filter((result) => result.error)
          .map(({ id, error }) => [id, error]),
      ));
    });

    return () => {
      active = false;
      objectUrls.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
    };
  }, [authToken, route.route_id, route.administrative_closure?.id]);

  function closeDialog() {
    dialogRef.current?.close();
    onClose();
  }

  async function downloadEvidence(remito) {
    setEvidenceError("");
    try {
      const response = await fetch(remito.pdf_url, {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!response.ok) {
        throw new Error(
          response.status === 404
            ? "El comprobante no está disponible en el almacenamiento."
            : `No se pudo obtener el comprobante (${response.status}).`,
        );
      }
      const blobUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = remito.pdf_url.split("/").pop() || `REM-${remito.remito_number}.pdf`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (error) {
      setEvidenceError(error.message || "No se pudo descargar el comprobante.");
    }
  }

  async function downloadClosureAttachment(attachment) {
    setAdminActionError("");
    try {
      const response = await fetch(
        `/api/routes/${encodeURIComponent(route.route_id)}/closure-files/${encodeURIComponent(attachment.id)}`,
        { headers: getAuthorizationHeaders(authToken) },
      );
      if (!response.ok) {
        throw new Error(
          response.status === 404
            ? "El archivo del cierre no está disponible."
            : `No se pudo obtener el archivo (${response.status}).`,
        );
      }
      const blobUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = attachment.original_filename || "adjunto-cierre";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (error) {
      setAdminActionError(error.message || "No se pudo descargar el archivo.");
    }
  }

  async function submitAdministrativeClose(event) {
    event.preventDefault();
    setAdminActionError("");
    const reason = closureReason.trim();
    const totalBytes = closureFiles.reduce((total, file) => total + file.size, 0);
    if (!reason) {
      setAdminActionError("Describí el motivo del cierre.");
      return;
    }
    if (closureFiles.length === 0) {
      setAdminActionError("Adjuntá al menos una foto o documento.");
      return;
    }
    const results = remitos
      .filter((remito) => !["entregado", "parcial", "rechazado"].includes(remito.status))
      .map((remito) => ({
        remito_id: remito.id,
        ...(closureDeliveryResults[remito.id] ?? {}),
      }));
    if (results.some((result) => !result.status)) {
      setAdminActionError("Elegí un resultado para cada remito pendiente.");
      return;
    }
    if (results.some(
      (result) => result.status !== "entregado_conforme" && !result.reason_code,
    )) {
      setAdminActionError("Seleccioná el motivo de cada entrega parcial o no entregada.");
      return;
    }
    if (results.some(
      (result) => result.reason_code === "Otro motivo" && !result.custom_reason?.trim(),
    )) {
      setAdminActionError("Describí brevemente cada motivo seleccionado como «Otro motivo».");
      return;
    }
    if (
      closureFiles.length > 5 ||
      totalBytes > 25 * 1024 * 1024 ||
      closureFiles.some((file) => file.size > 10 * 1024 * 1024)
    ) {
      setAdminActionError("Adjuntá hasta 5 archivos, de 10 MiB cada uno y 25 MiB en total.");
      return;
    }

    const body = new FormData();
    body.append("reason", reason);
    body.append("results", JSON.stringify(results));
    for (const file of closureFiles) body.append("files", file);

    setAdminActionBusy(true);
    try {
      const response = await fetch(
        `/api/routes/${encodeURIComponent(route.route_id)}/close`,
        {
          method: "POST",
          headers: getAuthorizationHeaders(authToken),
          body,
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || "No se pudo cerrar el viaje.");
      }
      setClosureReason("");
      setClosureFiles([]);
      setClosureDeliveryResults({});
      await onRouteUpdated?.(route.route_id);
    } catch (error) {
      setAdminActionError(error.message || "No se pudo cerrar el viaje.");
    } finally {
      setAdminActionBusy(false);
    }
  }

  async function removeRemito(remito) {
    if (!window.confirm(
      `¿Quitar el remito ${remito.remito_number} de esta ruta? Volverá a pendientes.`,
    )) return;
    setAdminActionBusy(true);
    setAdminActionError("");
    try {
      const response = await fetch(
        `/api/routes/${encodeURIComponent(route.route_id)}/remitos/${encodeURIComponent(remito.id)}`,
        {
          method: "DELETE",
          headers: getAuthorizationHeaders(authToken),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || "No se pudo quitar el remito.");
      }
      await onRouteUpdated?.(route.route_id);
    } catch (error) {
      setAdminActionError(error.message || "No se pudo quitar el remito.");
    } finally {
      setAdminActionBusy(false);
    }
  }

  async function deletePlannedRoute() {
    if (!window.confirm(
      `¿Eliminar la hoja ${route.route_code}? Todos sus remitos volverán a pendientes.`,
    )) return;
    setAdminActionBusy(true);
    setAdminActionError("");
    try {
      const response = await fetch(
        `/api/routes/${encodeURIComponent(route.route_id)}`,
        {
          method: "DELETE",
          headers: getAuthorizationHeaders(authToken),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || "No se pudo eliminar la hoja de ruta.");
      }
      await onRouteUpdated?.(route.route_id);
    } catch (error) {
      setAdminActionError(error.message || "No se pudo eliminar la hoja de ruta.");
    } finally {
      setAdminActionBusy(false);
    }
  }

  const isAdministrativelyClosed = route.route_status === "completada"
    && Boolean(route.administrative_closure);
  const canRemovePlannedItems = canAdminister
    && route.route_status === "planificada";
  const canCloseRoute = (canAdminister || canOperateRoute)
    && ["planificada", "en_curso"].includes(route.route_status);
  const unresolvedRemitos = remitos.filter(
    (remito) => !["entregado", "parcial", "rechazado"].includes(remito.status),
  );

  return (
    <dialog
      ref={dialogRef}
      className="route-detail-dialog"
      aria-labelledby="route-detail-title"
      onCancel={(event) => {
        event.preventDefault();
        closeDialog();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) closeDialog();
      }}
    >
      <div className="route-detail-shell">
        <header className="route-detail-header">
          <div>
            <span className="eyebrow">DETALLE DE VIAJE</span>
            <h2 id="route-detail-title">Hoja de ruta {route.route_code}</h2>
            <p>Empresa: {route.carrier_company || "Sin transportista"} · Chofer: {route.driver_name || "Sin asignar"} · Camión: {route.plate || "Sin patente"}</p>
          </div>
          <button
            className="route-detail-close"
            type="button"
            aria-label="Cerrar detalle de ruta"
            onClick={closeDialog}
          >
            ×
          </button>
        </header>

        <div className="route-detail-trip-facts">
          <span><small>Salida</small><strong>{route.scheduled_time ? `${String(route.scheduled_time).slice(0, 5)} hs` : "No informada"} · {formatArgentineDate(route.scheduled_date)}</strong></span>
          <span><small>Estado</small><strong>{isAdministrativelyClosed ? "Finalizada administrativamente" : String(route.route_status ?? "planificada").replaceAll("_", " ")}</strong></span>
          <span><small>Progreso</small><strong>{completed} de {remitos.length} · {completionPercent}%</strong></span>
        </div>

        <div className="route-detail-content">
          <section className="route-detail-map-column" aria-label="Mapa y secuencia de paradas">
            <div className="route-detail-section-heading">
              <div><h3>Recorrido</h3><span>Secuencia planificada · conectores rectos, sin navegación vial</span></div>
              <span className="route-detail-stop-count">{remitos.length} paradas</span>
            </div>
            {mapPoints.length > 0 ? (
              <MapContainer
                className="route-detail-map"
                center={mapPoints[0]}
                zoom={11}
                scrollWheelZoom
              >
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />
                <FitRouteBounds positions={mapPoints} />
                {mapPoints.length > 1 && <Polyline positions={mapPoints} pathOptions={{ color: "#5148c8", weight: 4, opacity: 0.78 }} />}
                {originPosition && (
                  <CircleMarker center={originPosition} radius={9} pathOptions={{ color: "#344054", fillColor: "#667085", fillOpacity: 1 }}>
                    <Popup><strong>Depósito de salida</strong><br />{route.origin_warehouse_name || "Origen de la ruta"}</Popup>
                  </CircleMarker>
                )}
                {stops.filter((stop) => stop.position).map((stop) => (
                  <CircleMarker
                    key={stop.remito.id}
                    center={stop.position}
                    radius={9}
                    pathOptions={{ color: "#fff", weight: 2, fillColor: stop.status.color, fillOpacity: 1 }}
                  >
                    <Popup>
                      <strong>{stop.sequence}. {stop.remito.client_name}</strong><br />
                      {stop.remito.remito_number} · {stop.status.label}
                      {stop.remito.delivered_at && <><br />{formatDeliveryTime(stop.remito.delivered_at)}</>}
                      {(stop.remito.delivery_latitude || stop.remito.delivery_longitude) && (
                        <><br />GPS: {stop.remito.delivery_latitude}, {stop.remito.delivery_longitude}</>
                      )}
                    </Popup>
                  </CircleMarker>
                ))}
              </MapContainer>
            ) : (
              <div className="route-detail-map-empty">
                <span aria-hidden="true">⌖</span>
                <strong>Sin coordenadas para dibujar el recorrido</strong>
                <p>La ruta y sus paradas se muestran en la lista. El mapa se completará cuando los domicilios tengan coordenadas GPS.</p>
              </div>
            )}
            <div className="route-detail-map-legend">
              <span><i className="delivered" /> Entregado</span>
              <span><i className="rejected" /> No entregado</span>
              <span><i className="partial" /> Parcial</span>
              <span><i className="pending" /> Pendiente</span>
            </div>
            {stops.some((stop) => !stop.position) && mapPoints.length > 0 && (
              <p className="route-detail-map-note">Algunas paradas todavía no tienen coordenadas y no aparecen en el mapa.</p>
            )}
          </section>

          <aside className="route-detail-summary" aria-label="Resumen de entregas">
            {isAdministrativelyClosed && (
              <section className="route-admin-closure">
                <h3>Cierre administrativo</h3>
                <p>{route.administrative_closure.reason}</p>
                <small>
                  Cerrado por {route.administrative_closure.closed_by_name || "Administrador"}
                  {" · "}
                  {formatDeliveryTime(route.administrative_closure.closed_at)}
                </small>
                <strong>Resultados de entrega y adjuntos registrados.</strong>
                <div className="route-admin-closure-files">
                  {(route.administrative_closure.attachments ?? []).map((attachment) => (
                    <button
                      className="route-detail-evidence-button"
                      key={attachment.id}
                      type="button"
                      onClick={() => downloadClosureAttachment(attachment)}
                    >
                      Descargar {attachment.original_filename}
                    </button>
                  ))}
                </div>
              </section>
            )}
            {canAdminister && route.route_status === "planificada" && (
              <section className="route-admin-actions">
                <h3>Administrar hoja programada</h3>
                <p>Al quitar un remito o eliminar la hoja, la carga vuelve a pendientes.</p>
                <button
                  className="route-admin-delete-button"
                  type="button"
                  disabled={adminActionBusy}
                  onClick={deletePlannedRoute}
                >
                  {adminActionBusy ? "Procesando..." : "Eliminar hoja y devolver remitos"}
                </button>
              </section>
            )}
            {canCloseRoute && (
              <form className="route-admin-actions" onSubmit={submitAdministrativeClose}>
                <h3>Cierre administrativo del viaje</h3>
                <p>
                  Registrá el resultado de cada remito como alternativa al chofer.
                  Adjuntá al menos un comprobante para cerrar el viaje.
                </p>
                <small>
                  {remitos.length === 0
                    ? "Esta hoja no tiene remitos asignados; agregá remitos para registrar resultados."
                    : unresolvedRemitos.length === 0
                      ? "Todos los remitos de esta ruta ya tienen un resultado."
                      : "Elegí el resultado en los controles que aparecen junto a cada remito."}
                </small>
                <label>
                  Motivo del cierre (obligatorio)
                  <textarea
                    value={closureReason}
                    onChange={(event) => setClosureReason(event.target.value)}
                    maxLength={2000}
                    rows={3}
                    required
                    disabled={adminActionBusy}
                  />
                </label>
                <small>Este motivo es para el cierre del viaje; no reemplaza el resultado de cada remito.</small>
                <label>
                  Fotos o documentos (PDF, JPG, PNG; hasta 5 archivos / 25 MiB)
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                    multiple
                    disabled={adminActionBusy}
                    onChange={(event) => setClosureFiles([...event.target.files])}
                  />
                </label>
                {closureFiles.length > 0 && (
                  <small>{closureFiles.map((file) => file.name).join(" · ")}</small>
                )}
                <button
                  className="route-admin-close-button"
                  type="submit"
                  disabled={adminActionBusy}
                >
                  {adminActionBusy ? "Cerrando viaje..." : "Cerrar viaje con adjuntos"}
                </button>
              </form>
            )}
            {adminActionError && (
              <p className="route-detail-evidence-error" role="alert">{adminActionError}</p>
            )}
            <section className="route-detail-metrics">
              <div className="route-detail-section-heading"><div><h3>Resumen de entregas</h3><span>{completed} completadas de {remitos.length}</span></div></div>
              <div className="route-detail-progress"><span style={{ width: `${completionPercent}%` }} /></div>
              <div className="route-detail-status-pills">
                <span className="delivered"><i /> Entregados <strong>{delivered}</strong></span>
                <span className="rejected"><i /> No entregados <strong>{rejected}</strong></span>
                <span className="partial"><i /> Parciales <strong>{partial}</strong></span>
                <span className="pending"><i /> Pendientes <strong>{remitos.length - completed}</strong></span>
              </div>
              <div className="route-detail-weight">
                <span>Peso en entregas completas<strong>{formatWeight(deliveredWeight)} kg</strong></span>
                <span>Peso total<strong>{formatWeight(totalWeight)} kg</strong></span>
              </div>
            </section>

            <section className="route-detail-remitos">
              <div className="route-detail-section-heading"><div><h3>Remitos de la ruta</h3><span>Ordenados por secuencia de entrega</span></div></div>
              <div className="route-detail-remito-list">
                {stops.length === 0 && (
                  <div className="route-detail-map-empty">
                    <strong>Esta hoja no tiene remitos asignados</strong>
                    <p>Asigná remitos a la ruta para poder registrar sus resultados.</p>
                  </div>
                )}
                {stops.map((stop) => {
                  const remito = stop.remito;
                  const expanded = expandedRemitos.includes(remito.id);
                  const result = closureDeliveryResults[remito.id] ?? {};
                  const availableReasons = administrativeDeliveryReasons[result.status];
                  const canRegisterResult = canCloseRoute &&
                    !["entregado", "parcial", "rechazado"].includes(remito.status);
                  return (
                    <article className={`route-detail-remito ${stop.status.tone}`} key={remito.id}>
                      <button
                        type="button"
                        className="route-detail-remito-toggle"
                        aria-expanded={expanded}
                        onClick={() => setExpandedRemitos((current) => (
                          expanded
                            ? current.filter((id) => id !== remito.id)
                            : [...current, remito.id]
                        ))}
                      >
                        <span className="route-detail-sequence">{stop.sequence}</span>
                        <span className="route-detail-remito-title">
                          <strong>Remito #{remito.remito_number}</strong>
                          <small>{remito.client_name}{remito.client_warehouse_name ? ` · ${remito.client_warehouse_name}` : ""}</small>
                        </span>
                        <span className={`route-detail-status ${stop.status.tone}`}>{stop.status.label}</span>
                        <span className="route-detail-chevron">{expanded ? "−" : "+"}</span>
                      </button>
                      {canRemovePlannedItems && (
                        <div className="route-detail-remito-actions">
                          <button
                            className="route-admin-remove-remito"
                            type="button"
                            disabled={adminActionBusy}
                            onClick={() => removeRemito(remito)}
                          >
                            Quitar remito y devolver a pendientes
                          </button>
                        </div>
                      )}
                      {canRegisterResult && (
                        <div className="route-admin-result">
                          <div className="route-admin-result-options" role="group" aria-label={`Resultado del remito ${remito.remito_number}`}>
                            {administrativeDeliveryOptions.map((option) => (
                              <button
                                className={`route-admin-result-button ${option.tone}${result.status === option.value ? " selected" : ""}`}
                                key={option.value}
                                type="button"
                                aria-pressed={result.status === option.value}
                                disabled={adminActionBusy}
                                onClick={() => setClosureDeliveryResults((current) => ({
                                  ...current,
                                  [remito.id]: {
                                    status: option.value,
                                    ...(option.value === "entregado_conforme"
                                      ? {}
                                      : { reason_code: "" }),
                                  },
                                }))}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                          {availableReasons && (
                            <label>
                              Motivo tipificado
                              <select
                                value={result.reason_code ?? ""}
                                required
                                disabled={adminActionBusy}
                                onChange={(event) => setClosureDeliveryResults((current) => ({
                                  ...current,
                                  [remito.id]: {
                                    status: current[remito.id]?.status,
                                    reason_code: event.target.value,
                                    ...(event.target.value === "Otro motivo"
                                      ? { custom_reason: current[remito.id]?.custom_reason ?? "" }
                                      : {}),
                                  },
                                }))}
                              >
                                <option value="">Seleccionar motivo</option>
                                {availableReasons.map((reason) => (
                                  <option key={reason} value={reason}>{reason}</option>
                                ))}
                              </select>
                            </label>
                          )}
                          {result.reason_code === "Otro motivo" && (
                            <label>
                              Detalle del motivo
                              <textarea
                                value={result.custom_reason ?? ""}
                                maxLength={2000}
                                required
                                rows={2}
                                disabled={adminActionBusy}
                                onChange={(event) => setClosureDeliveryResults((current) => ({
                                  ...current,
                                  [remito.id]: {
                                    ...current[remito.id],
                                    custom_reason: event.target.value,
                                  },
                                }))}
                              />
                            </label>
                          )}
                        </div>
                      )}
                      {expanded && (
                        <div className="route-detail-remito-body">
                          <p>{remito.address}</p>
                          <div className="route-detail-delivery-facts">
                            <span>Rendición<strong>{formatDeliveryTime(remito.delivered_at) || "Pendiente"}</strong></span>
                            <span>Peso<strong>{formatWeight(Number(remito.weight_kg ?? 0))} kg</strong></span>
                          </div>
                          {(remito.reason_code || remito.custom_reason || remito.notes) && (
                            <p className="route-detail-reason">
                              {remito.reason_code && <strong>Motivo: {remito.reason_code}</strong>}
                              {remito.custom_reason && <span>{remito.custom_reason}</span>}
                              {remito.notes && <span>{remito.notes}</span>}
                            </p>
                          )}
                          {remito.administrative_closure_reason && (
                            <p className="route-detail-reason">
                              <strong>
                                Cierre manual registrado por {remito.administrative_closure_by_name || "Administrador"}
                              </strong>
                              <span>{remito.administrative_closure_reason}</span>
                            </p>
                          )}
                          {remito.recorded_by_name && !remito.administrative_closure_reason && (
                            <p className="route-detail-audit">
                              Registrado por {remito.recorded_by_name}
                            </p>
                          )}
                          {(remito.delivery_latitude || remito.delivery_longitude) && (
                            <p className="route-detail-gps">GPS registrado: {remito.delivery_latitude ?? "—"}, {remito.delivery_longitude ?? "—"}</p>
                          )}
                          {remito.pdf_url ? (
                            <button className="route-detail-evidence-button" type="button" onClick={() => downloadEvidence(remito)}>
                              Ver / descargar comprobante PDF
                            </button>
                          ) : remito.status !== "pendiente" && !["pendiente", "asignado"].includes(remito.status) ? (
                            <span className="route-detail-evidence-unavailable">No hay comprobante PDF asociado.</span>
                          ) : null}
                          {closureAttachments.length > 0 && (
                            <section className="route-remito-closure-evidence">
                              <strong>Archivos del cierre del viaje</strong>
                              <div className="route-remito-closure-files">
                                {closureAttachments.map((attachment) => {
                                  const previewUrl = closureImagePreviews[attachment.id];
                                  const previewError = closureImagePreviewErrors[attachment.id];
                                  const isImage = attachment.content_type === "image/jpeg" ||
                                    attachment.content_type === "image/png";
                                  return (
                                    <article className="route-remito-closure-file" key={attachment.id}>
                                      {isImage && (
                                        previewUrl ? (
                                          <img
                                            src={previewUrl}
                                            alt={`Foto adjunta al cierre: ${attachment.original_filename}`}
                                          />
                                        ) : (
                                          <small>
                                            {previewError || "Cargando vista previa de la foto..."}
                                          </small>
                                        )
                                      )}
                                      <div>
                                        <span>{attachment.original_filename}</span>
                                        <button
                                          className="route-detail-evidence-button"
                                          type="button"
                                          onClick={() => downloadClosureAttachment(attachment)}
                                        >
                                          Descargar
                                        </button>
                                      </div>
                                    </article>
                                  );
                                })}
                              </div>
                            </section>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
              {evidenceError && <p className="route-detail-evidence-error" role="alert">{evidenceError}</p>}
            </section>
          </aside>
        </div>
      </div>
    </dialog>
  );
}
