import { useCallback, useEffect, useState } from "react";
import { formatReportDate, formatReportDateFilename } from "../utils/dashboardUtils.js";
import { ArgentineDateInput } from "../components/DashboardWidgets.jsx";

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getAuthorizationHeaders(authToken) {
  return { Authorization: "B" + "earer " + authToken };
}

export default function DockDwellReport({ authToken }) {
  const [dates, setDates] = useState({ from: today(), to: today() });
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [error, setError] = useState("");

  const loadReport = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams(dates);
      const response = await fetch(`/api/reports/dock-dwell?${query}`, {
        headers: getAuthorizationHeaders(authToken),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Error del servidor (${response.status}).`);
      setReport(body);
    } catch (requestError) {
      setError(requestError.message || "No se pudo cargar el ranking de estadías.");
    } finally {
      setBusy(false);
    }
  }, [authToken, dates]);

  const downloadExcel = async () => {
    setDownloadBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({
        from: formatReportDate(dates.from),
        to: formatReportDate(dates.to),
      });
      const response = await fetch(`/api/reports/dock-dwell.xlsx?${query}`, {
        headers: getAuthorizationHeaders(authToken),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `Error del servidor (${response.status}).`);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `reporte-demora-darsena-${formatReportDateFilename(dates.from)}-${formatReportDateFilename(dates.to)}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setError(requestError.message || "No se pudo descargar el Excel.");
    } finally {
      setDownloadBusy(false);
    }
  };

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  return (
    <section className="card dock-dwell-card">
      <div className="card-heading">
        <div className="icon-tile indigo">◷</div>
        <div>
          <h2>Ranking de demora en dársena</h2>
          <p>Promedio de permanencia calculado con llegada y salida GPS registradas en las rutas.</p>
        </div>
      </div>
      <form className="dock-dwell-filters" onSubmit={(event) => { event.preventDefault(); void loadReport(); }}>
        <ArgentineDateInput label="Desde" value={dates.from} onChange={(from) => setDates((current) => ({ ...current, from }))} />
        <ArgentineDateInput label="Hasta" value={dates.to} onChange={(to) => setDates((current) => ({ ...current, to }))} />
        <button className="button button-secondary" type="submit" disabled={busy}>{busy ? "Actualizando..." : "Actualizar"}</button>
        <button className="button button-primary" type="button" onClick={downloadExcel} disabled={downloadBusy || !dates.from || !dates.to || dates.from > dates.to}>
          {downloadBusy ? "Preparando Excel..." : "Descargar Excel"}
        </button>
        {report && <span>Alerta desde {report.alert_threshold_minutes} minutos de demora promedio.</span>}
      </form>
      {error && <div className="error-banner" role="alert">{error}</div>}
      <div className="table-scroll">
        <table className="data-table">
          <thead><tr><th>CLIENTE</th><th>SUCURSAL / DESTINO</th><th>VISITAS</th><th>DEMORA PROMEDIO</th><th>MÁXIMA</th><th>ALERTA</th></tr></thead>
          <tbody>
            {(report?.rankings ?? []).map((row, index) => (
              <tr key={`${row.client_name}-${row.warehouse_name}-${index}`}>
                <td><strong>{row.client_name}</strong></td>
                <td>{row.warehouse_name}</td>
                <td>{row.completed_visits}</td>
                <td>{row.average_dwell_minutes} min</td>
                <td>{row.maximum_dwell_minutes} min</td>
                <td><span className={row.alert ? "dock-dwell-alert" : "dock-dwell-ok"}>{row.alert ? "Demora alta" : "Normal"}</span></td>
              </tr>
            ))}
            {!busy && !error && !(report?.rankings?.length) && <tr><td className="table-empty" colSpan="6">No hay estadías completas en este período.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}
