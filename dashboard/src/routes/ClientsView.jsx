import { useCallback, useEffect, useRef, useState } from "react";

const emptyForm = {
  client_name: "",
  tax_id: "",
  receiving_start: "",
  receiving_end: "",
  receiving_start_2: "",
  receiving_end_2: "",
  receives_in_transit: true,
  dispatch_control_mode: "control_unico",
};

async function readJson(response) {
  if (response.status === 401) {
    window.dispatchEvent(new Event("trackflow:unauthorized"));
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error || `Error del servidor (${response.status}).`);
  }
  return body;
}

export default function ClientsView({ authToken }) {
  const formCardRef = useRef(null);
  const [clients, setClients] = useState([]);
  const [branches, setBranches] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branchSavingId, setBranchSavingId] = useState("");
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationForm, setNotificationForm] = useState({
    phone: "",
    channel: "whatsapp",
    opted_in: false,
  });
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalSaving, setPortalSaving] = useState(false);
  const [portalAccount, setPortalAccount] = useState(null);
  const [portalForm, setPortalForm] = useState({
    email: "",
    password: "",
    is_active: true,
  });
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  const request = useCallback(async (path, options = {}) => {
    const response = await fetch(path, {
      ...options,
      headers: {
        Authorization: "Bearer " + authToken,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers ?? {}),
      },
    });
    return readJson(response);
  }, [authToken]);

  const loadClients = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await request("/api/clients/directory");
      setClients(result.clients ?? []);
    } catch (requestError) {
      setError(requestError.message || "No se pudieron cargar los clientes.");
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void loadClients();
  }, [loadClients]);

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function beginEdit(client) {
    setEditingId(client.client_id);
    setNotificationForm({
      phone: client.notification_phone ?? "",
      channel: client.notification_channel ?? "whatsapp",
      opted_in: Boolean(client.notification_opt_in),
    });
    setPortalAccount(null);
    setPortalForm({ email: "", password: "", is_active: true });
    setPortalLoading(true);
    request(`/api/clients/${client.client_id}/portal-account`)
      .then((result) => {
        setPortalAccount(result.account ?? null);
        setPortalForm({
          email: result.account?.email ?? "",
          password: "",
          is_active: result.account?.is_active ?? true,
        });
      })
      .catch((requestError) => {
        setError(requestError.message || "No se pudo consultar el acceso al portal POD.");
      })
      .finally(() => setPortalLoading(false));
    setForm({
      client_name: client.client_name ?? "",
      tax_id: client.tax_id ?? "",
      receiving_start: String(client.receiving_start ?? "").slice(0, 5),
      receiving_end: String(client.receiving_end ?? "").slice(0, 5),
      receiving_start_2: String(client.receiving_start_2 ?? "").slice(0, 5),
      receiving_end_2: String(client.receiving_end_2 ?? "").slice(0, 5),
      receives_in_transit: Boolean(client.receives_in_transit),
      dispatch_control_mode: client.dispatch_control_mode ?? "control_unico",
    });
    setBranches([]);
    setBranchesLoading(true);
    setError("");
    setFeedback("");
    request("/api/clients")
      .then((result) => {
        setBranches((result.clients ?? [])
          .filter((item) => item.client_id === client.client_id && item.client_warehouse_id)
          .map((item) => ({
            ...item,
            receiving_start: String(item.effective_receiving_start ?? "").slice(0, 5),
            receiving_end: String(item.effective_receiving_end ?? "").slice(0, 5),
            receiving_start_2: String(item.effective_receiving_start_2 ?? "").slice(0, 5),
            receiving_end_2: String(item.effective_receiving_end_2 ?? "").slice(0, 5),
            receives_in_transit: Boolean(item.effective_receives_in_transit),
          })));
      })
      .catch((requestError) => {
        setError(requestError.message || "No se pudieron cargar las sucursales del cliente.");
      })
      .finally(() => setBranchesLoading(false));
    formCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function resetForm() {
    setEditingId("");
    setForm(emptyForm);
    setBranches([]);
    setPortalAccount(null);
    setPortalForm({ email: "", password: "", is_active: true });
  }

  async function saveNotificationPreferences(event) {
    event.preventDefault();
    setNotificationSaving(true);
    setError("");
    setFeedback("");
    try {
      await request(`/api/clients/${editingId}/notifications`, {
        method: "PATCH",
        body: JSON.stringify({
          ...notificationForm,
          phone: notificationForm.phone.trim() || null,
        }),
      });
      setFeedback("Preferencias de tracking del cliente guardadas.");
      await loadClients();
    } catch (requestError) {
      setError(requestError.message || "No se pudieron guardar las preferencias de tracking.");
    } finally {
      setNotificationSaving(false);
    }
  }

  async function savePortalAccount(event) {
    event.preventDefault();
    setPortalSaving(true);
    setError("");
    setFeedback("");
    try {
      const result = await request(`/api/clients/${editingId}/portal-account`, {
        method: "PUT",
        body: JSON.stringify({
          ...portalForm,
          email: portalForm.email.trim(),
          ...(portalForm.password ? {} : { password: undefined }),
        }),
      });
      setPortalAccount(result.account);
      setPortalForm((current) => ({ ...current, password: "" }));
      setFeedback("Acceso al portal POD guardado correctamente.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar el acceso al portal POD.");
    } finally {
      setPortalSaving(false);
    }
  }

  async function saveClient(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setFeedback("");
    try {
      await request(
        editingId ? `/api/clients/${editingId}` : "/api/clients",
        {
          method: editingId ? "PATCH" : "POST",
          body: JSON.stringify({
            ...form,
            client_name: form.client_name.trim(),
            tax_id: form.tax_id.trim() || null,
            receiving_start: form.receiving_start || null,
            receiving_end: form.receiving_end || null,
            receiving_start_2: form.receiving_start_2 || null,
            receiving_end_2: form.receiving_end_2 || null,
          }),
        },
      );
      setFeedback(editingId ? "Cliente actualizado correctamente." : "Cliente creado correctamente.");
      resetForm();
      await loadClients();
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar el cliente.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteClient(client) {
    if (!window.confirm(`¿Eliminar al cliente "${client.client_name}"? Esta acción no se puede deshacer.`)) {
      return;
    }
    setError("");
    setFeedback("");
    try {
      await request(`/api/clients/${client.client_id}`, { method: "DELETE" });
      if (editingId === client.client_id) resetForm();
      setFeedback(`Se eliminó el cliente ${client.client_name}.`);
      await loadClients();
    } catch (requestError) {
      setError(requestError.message || "No se pudo eliminar el cliente.");
    }
  }

  function updateBranch(branchId, field, value) {
    setBranches((current) => current.map((branch) => (
      branch.client_warehouse_id === branchId ? { ...branch, [field]: value } : branch
    )));
  }

  async function saveBranchReception(branch) {
    setBranchSavingId(branch.client_warehouse_id);
    setError("");
    setFeedback("");
    try {
      await request(`/api/clients/${branch.client_id}/reception`, {
        method: "PATCH",
        body: JSON.stringify({
          client_warehouse_id: branch.client_warehouse_id,
          receiving_start: branch.receiving_start || null,
          receiving_end: branch.receiving_end || null,
          receiving_start_2: branch.receiving_start_2 || null,
          receiving_end_2: branch.receiving_end_2 || null,
          receives_in_transit: branch.receives_in_transit,
        }),
      });
      setFeedback(`Horarios guardados para ${branch.branch_name || branch.address || "la sucursal"}.`);
    } catch (requestError) {
      setError(requestError.message || "No se pudieron guardar los horarios de la sucursal.");
    } finally {
      setBranchSavingId("");
    }
  }

  const filteredClients = clients.filter((client) => (
    `${client.client_name} ${client.tax_id ?? ""}`.toLowerCase().includes(search.trim().toLowerCase())
  ));

  return (
    <section className="section-view clients-view">
      <div className="page-heading">
        <div>
          <div className="eyebrow">MAESTRO DE CLIENTES</div>
          <h1>Clientes y recepción</h1>
          <p>Administrá clientes y sus ventanas de recepción, usadas para ordenar automáticamente las paradas.</p>
        </div>
        <button className="button button-secondary" type="button" onClick={() => void loadClients()} disabled={loading}>
          Actualizar
        </button>
      </div>

      {feedback && <div className="success-banner" role="status">{feedback}</div>}
      {error && <div className="error-banner" role="alert">{error}</div>}

      <div className="clients-layout">
        <section className="card clients-form-card" ref={formCardRef}>
          <div className="card-heading">
            <div className="icon-tile indigo">{editingId ? "✎" : "+"}</div>
            <div>
              <h2>{editingId ? "Editar cliente" : "Nuevo cliente"}</h2>
              <p>Las ventanas se aplican al ruteo automático para todas sus paradas sin horario propio de sucursal.</p>
            </div>
          </div>
          <form className="clients-form" onSubmit={saveClient}>
            <label>
              Razón social / nombre
              <input
                autoComplete="organization"
                maxLength={255}
                required
                value={form.client_name}
                onChange={(event) => updateForm("client_name", event.target.value)}
                placeholder="Ej. Distribuidora del Sur"
              />
            </label>
            <label>
              CUIT (opcional)
              <input
                maxLength={50}
                value={form.tax_id}
                onChange={(event) => updateForm("tax_id", event.target.value)}
                placeholder="30-12345678-9"
              />
            </label>

            <div className="clients-schedule">
              <div className="clients-schedule-heading">
                <strong>Ventanas de recepción</strong>
                <span>El segundo turno es opcional</span>
              </div>
              <div className="clients-time-row">
                <span>Turno 1</span>
                <label>Desde<input aria-label="Turno 1 desde" type="time" value={form.receiving_start} onChange={(event) => updateForm("receiving_start", event.target.value)} /></label>
                <label>Hasta<input aria-label="Turno 1 hasta" type="time" value={form.receiving_end} onChange={(event) => updateForm("receiving_end", event.target.value)} /></label>
              </div>
              <div className="clients-time-row">
                <span>Turno 2</span>
                <label>Desde<input aria-label="Turno 2 desde" type="time" value={form.receiving_start_2} onChange={(event) => updateForm("receiving_start_2", event.target.value)} /></label>
                <label>Hasta<input aria-label="Turno 2 hasta" type="time" value={form.receiving_end_2} onChange={(event) => updateForm("receiving_end_2", event.target.value)} /></label>
              </div>
            </div>

            <label className="clients-select-label">
              Modalidad de control de carga
              <select value={form.dispatch_control_mode} onChange={(event) => updateForm("dispatch_control_mode", event.target.value)}>
                <option value="control_unico">Control único</option>
                <option value="doble_control">Doble control</option>
              </select>
            </label>
            <label className="clients-transit-toggle">
              <input
                type="checkbox"
                checked={form.receives_in_transit}
                onChange={(event) => updateForm("receives_in_transit", event.target.checked)}
              />
              <span><strong>Recibe mercadería en tránsito</strong><small>Este criterio también influye en el orden automático de las paradas.</small></span>
            </label>
            <div className="clients-form-actions">
              <button className="button button-primary" type="submit" disabled={saving}>
                {saving ? "Guardando..." : editingId ? "Guardar cambios" : "Crear cliente"}
              </button>
              {editingId && <button className="button button-secondary" type="button" onClick={resetForm} disabled={saving}>Cancelar</button>}
            </div>
          </form>
          {editingId && (
            <section className="client-branch-details" aria-label="Horarios por sucursal">
              <div className="clients-schedule-heading">
                <strong>Horarios por sucursal</strong>
                <span>Las sucursales pueden usar horarios propios</span>
              </div>
              {branchesLoading ? <div className="table-empty">Cargando sucursales…</div> : (
                branches.length ? branches.map((branch) => (
                  <div className="client-branch-schedule" key={branch.client_warehouse_id}>
                    <strong>{branch.branch_name || branch.address || "Sucursal"}</strong>
                    <div className="clients-time-row">
                      <span>Turno 1</span>
                      <label>Desde<input aria-label={`${branch.branch_name || "Sucursal"} turno 1 desde`} type="time" value={branch.receiving_start} onChange={(event) => updateBranch(branch.client_warehouse_id, "receiving_start", event.target.value)} /></label>
                      <label>Hasta<input aria-label={`${branch.branch_name || "Sucursal"} turno 1 hasta`} type="time" value={branch.receiving_end} onChange={(event) => updateBranch(branch.client_warehouse_id, "receiving_end", event.target.value)} /></label>
                    </div>
                    <div className="clients-time-row">
                      <span>Turno 2</span>
                      <label>Desde<input aria-label={`${branch.branch_name || "Sucursal"} turno 2 desde`} type="time" value={branch.receiving_start_2} onChange={(event) => updateBranch(branch.client_warehouse_id, "receiving_start_2", event.target.value)} /></label>
                      <label>Hasta<input aria-label={`${branch.branch_name || "Sucursal"} turno 2 hasta`} type="time" value={branch.receiving_end_2} onChange={(event) => updateBranch(branch.client_warehouse_id, "receiving_end_2", event.target.value)} /></label>
                    </div>
                    <label className="clients-transit-toggle">
                      <input type="checkbox" checked={branch.receives_in_transit} onChange={(event) => updateBranch(branch.client_warehouse_id, "receives_in_transit", event.target.checked)} />
                      <span><strong>Recibe mercadería en tránsito</strong></span>
                    </label>
                    <button className="button button-secondary" type="button" disabled={branchSavingId === branch.client_warehouse_id} onClick={() => void saveBranchReception(branch)}>
                      {branchSavingId === branch.client_warehouse_id ? "Guardando…" : "Guardar horario de sucursal"}
                    </button>
                  </div>
                )) : <p className="table-empty">Este cliente todavía no tiene sucursales registradas.</p>
              )}
            </section>
          )}
          {editingId && (
            <section className="client-branch-details client-access-details" aria-label="Tracking y portal POD">
              <form className="clients-form" onSubmit={saveNotificationPreferences}>
                <div className="clients-schedule-heading">
                  <strong>Tracking y avisos al cliente</strong>
                  <span>El contacto debe haber autorizado los mensajes</span>
                </div>
                <label>
                  Teléfono internacional
                  <input
                    type="tel"
                    value={notificationForm.phone}
                    onChange={(event) => setNotificationForm((current) => ({ ...current, phone: event.target.value }))}
                    placeholder="+5491112345678"
                    pattern="\\+[1-9][0-9]{7,14}"
                  />
                </label>
                <label className="clients-select-label">
                  Canal de notificación
                  <select value={notificationForm.channel} onChange={(event) => setNotificationForm((current) => ({ ...current, channel: event.target.value }))}>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="sms">SMS</option>
                  </select>
                </label>
                <label className="clients-transit-toggle">
                  <input
                    type="checkbox"
                    checked={notificationForm.opted_in}
                    onChange={(event) => setNotificationForm((current) => ({ ...current, opted_in: event.target.checked }))}
                  />
                  <span><strong>Consentimiento registrado</strong><small>Sin consentimiento activo no se envían notificaciones.</small></span>
                </label>
                <button className="button button-secondary" type="submit" disabled={notificationSaving}>
                  {notificationSaving ? "Guardando..." : "Guardar preferencias"}
                </button>
              </form>

              <form className="clients-form portal-account-form" onSubmit={savePortalAccount}>
                <div className="clients-schedule-heading">
                  <strong>Acceso al portal de comprobantes (POD)</strong>
                  <span>{portalAccount ? "Actualizá el correo o la contraseña cuando sea necesario." : "Creá credenciales para que el cliente descargue sus remitos firmados."}</span>
                </div>
                {portalLoading ? <div className="table-empty">Consultando acceso...</div> : (
                  <>
                    <label>
                      Correo del cliente
                      <input type="email" autoComplete="email" maxLength={255} required value={portalForm.email} onChange={(event) => setPortalForm((current) => ({ ...current, email: event.target.value }))} />
                    </label>
                    <label>
                      {portalAccount ? "Nueva contraseña (opcional)" : "Contraseña inicial"}
                      <input
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={72}
                        required={!portalAccount}
                        value={portalForm.password}
                        onChange={(event) => setPortalForm((current) => ({ ...current, password: event.target.value }))}
                      />
                    </label>
                    <label className="clients-transit-toggle">
                      <input type="checkbox" checked={portalForm.is_active} onChange={(event) => setPortalForm((current) => ({ ...current, is_active: event.target.checked }))} />
                      <span><strong>Acceso activo</strong></span>
                    </label>
                    <button className="button button-secondary" type="submit" disabled={portalSaving}>
                      {portalSaving ? "Guardando..." : portalAccount ? "Actualizar acceso POD" : "Crear acceso POD"}
                    </button>
                  </>
                )}
              </form>
            </section>
          )}
        </section>

        <section className="card operations-table-card clients-directory-card">
          <div className="card-heading">
            <div className="icon-tile slate">▤</div>
            <div><h2>Directorio de clientes</h2><p>{clients.length} clientes registrados · los horarios se usan al ordenar rutas automáticamente.</p></div>
            <strong className="table-count">{clients.length} clientes</strong>
          </div>
          <div className="clients-directory-toolbar">
            <label>
              Buscar
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nombre o CUIT" />
            </label>
          </div>
          {loading ? <div className="table-empty">Cargando clientes…</div> : (
            <div className="table-scroll">
              <table className="data-table clients-table">
                <thead><tr><th>CLIENTE</th><th>RECEPCIÓN</th><th>REMITOS</th><th>SUCURSALES</th><th>ACCIONES</th></tr></thead>
                <tbody>
                  {filteredClients.map((client) => (
                    <tr key={client.client_id}>
                      <td><strong>{client.client_name}</strong><small>{client.tax_id || "CUIT no informado"}</small></td>
                      <td>
                        <strong>{client.receiving_start && client.receiving_end ? `${client.receiving_start.slice(0, 5)}–${client.receiving_end.slice(0, 5)}` : "Sin horario general"}</strong>
                        {client.receiving_start_2 && client.receiving_end_2 && <small>{client.receiving_start_2.slice(0, 5)}–{client.receiving_end_2.slice(0, 5)}</small>}
                      </td>
                      <td>{client.remitos_count}</td>
                      <td>{client.branches_count}</td>
                      <td className="clients-actions">
                        <button className="button button-secondary" type="button" onClick={() => beginEdit(client)}>Editar</button>
                        <button className="fleet-trash-button" type="button" aria-label={`Eliminar cliente ${client.client_name}`} onClick={() => void deleteClient(client)}>Eliminar</button>
                      </td>
                    </tr>
                  ))}
                  {filteredClients.length === 0 && (
                    <tr><td className="table-empty" colSpan="5">{clients.length ? "No hay clientes que coincidan con la búsqueda." : "Todavía no hay clientes registrados."}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
