import { useCallback, useEffect, useState } from "react";
import { formatArgentineDateTime } from "../utils/dashboardUtils.js";

async function readJson(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Error del servidor (${response.status}).`);
  return body;
}

export default function CustomerPortalPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [client, setClient] = useState(null);
  const [deliveries, setDeliveries] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [downloading, setDownloading] = useState("");

  const loadDeliveries = useCallback(async (accessToken) => {
    const response = await fetch("/api/client-portal/deliveries", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    const result = await readJson(response);
    setDeliveries(result.deliveries ?? []);
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    void loadDeliveries(token).catch((requestError) => {
      setError(requestError.message || "No se pudieron cargar los comprobantes.");
      setToken("");
    });
    return undefined;
  }, [loadDeliveries, token]);

  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/client-portal/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const result = await readJson(response);
      setClient(result.client);
      setPassword("");
      setToken(result.token);
    } catch (requestError) {
      setError(requestError.message || "No se pudo iniciar sesión.");
    } finally {
      setBusy(false);
    }
  }

  async function downloadEvidence(delivery) {
    setDownloading(delivery.remito_number);
    setError("");
    try {
      const response = await fetch(delivery.pdf_url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "No se pudo descargar el comprobante.");
      }
      const file = await response.blob();
      const objectUrl = URL.createObjectURL(file);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = `REM-${delivery.remito_number}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (requestError) {
      setError(requestError.message || "No se pudo descargar el comprobante.");
    } finally {
      setDownloading("");
    }
  }

  if (!token) {
    return (
      <main className="customer-public-page">
        <section className="customer-public-card customer-portal-login">
          <div className="eyebrow">PORTAL DE CLIENTES</div>
          <h1>Comprobantes de entrega</h1>
          <p>Ingresá con las credenciales que te proporcionó tu proveedor.</p>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <form className="clients-form" onSubmit={signIn}>
            <label>Correo electrónico<input autoComplete="email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label>Contraseña<input autoComplete="current-password" type="password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
            <button className="button button-primary" type="submit" disabled={busy}>{busy ? "Ingresando..." : "Ingresar al portal"}</button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="customer-public-page customer-portal-page">
      <section className="customer-public-card">
        <div className="page-heading">
          <div>
            <div className="eyebrow">PORTAL DE CLIENTES</div>
            <h1>Comprobantes de entrega</h1>
            <p>{client?.name}</p>
          </div>
          <button className="button button-secondary" type="button" onClick={() => { setToken(""); setClient(null); setDeliveries([]); }}>
            Cerrar sesión
          </button>
        </div>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <div className="table-scroll">
          <table className="data-table">
            <thead><tr><th>REMITO</th><th>DESTINO</th><th>FECHA</th><th>COMPROBANTE</th></tr></thead>
            <tbody>
              {deliveries.map((delivery) => (
                <tr key={`${delivery.remito_number}-${delivery.delivered_at}`}>
                  <td><strong>{delivery.remito_number}</strong></td>
                  <td>{delivery.destination || "—"}</td>
                  <td>{delivery.delivered_at ? formatArgentineDateTime(delivery.delivered_at) : "—"}</td>
                  <td><button className="button button-secondary" type="button" disabled={Boolean(downloading)} onClick={() => void downloadEvidence(delivery)}>{downloading === delivery.remito_number ? "Descargando..." : "Descargar PDF"}</button></td>
                </tr>
              ))}
              {!deliveries.length && <tr><td className="table-empty" colSpan="4">Todavía no hay comprobantes disponibles.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
