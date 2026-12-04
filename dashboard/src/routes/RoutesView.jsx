import { Fragment, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import LoginPage from "./LoginPage.jsx";
import RouteMonitorView from "./RouteMonitorView.jsx";
import DashboardOverview from "./DashboardOverview.jsx";
import DriverDeliveriesView from "./DriverDeliveriesView.jsx";
import RouteDetailModal from "../components/RouteDetailModal.jsx";
import {
  ArgentineDateInput,
  ControlAnswerInput,
  LegalDocumentCheck,
  ValidationCard,
} from "../components/DashboardWidgets.jsx";
import {
  formatArgentineDate,
  formatArgentineDateTime,
  formatLocalIsoDate,
  formatReceivingWindows,
  formatReportDate,
  formatReportDateFilename,
  formatWeight,
  getDashboardDateRange,
  getLocalDateValue,
  getLocalTimeValue,
  getRecentDateRange,
  getVehicleTypeKey,
  hasValidVehicleTypeCapacities,
} from "../utils/dashboardUtils.js";

const routeDatesStorageKey = "trackflow_route_dates";
const sectionStorageKey = "trackflow_section";

function isValidDateValue(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T12:00:00`);
  return !Number.isNaN(parsed.getTime()) && formatLocalIsoDate(parsed) === value;
}

function getInitialRouteDates() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(routeDatesStorageKey) ?? "null");
    if (
      isValidDateValue(saved?.from) &&
      isValidDateValue(saved?.to) &&
      saved.from <= saved.to
    ) {
      return { from: saved.from, to: saved.to };
    }
  } catch {
    // Invalid saved filters are replaced with the default range.
  }
  return getRecentDateRange();
}

function getInitialSection() {
  let savedUser;
  try {
    savedUser = JSON.parse(sessionStorage.getItem("trackflow_user") ?? "null");
  } catch {
    return "routes";
  }
  const role = savedUser?.role;
  const defaultSection =
    role === "chofer"
      ? "driver"
      : role === "operario_deposito"
        ? "dock"
        : role === "admin" || role === "despachante"
          ? "route-monitor"
          : "routes";
  const allowedSections = role === "admin"
    ? [
        "dashboard",
        "routes",
        "route-monitor",
        "dock",
        "fleet",
        "reports",
        "clients",
        "control-settings-units",
        "control-settings-floor",
      ]
    : role === "despachante"
      ? ["dashboard", "routes", "route-monitor", "dock", "fleet", "reports"]
      : role === "operario_deposito"
        ? ["dock"]
        : role === "chofer"
          ? ["driver"]
          : [];
  try {
    const savedSection = sessionStorage.getItem(sectionStorageKey);
    return allowedSections.includes(savedSection) ? savedSection : defaultSection;
  } catch {
    return defaultSection;
  }
}

const initialForm = {
  driverId: "",
  vehicleId: "",
  originWarehouseId: "",
  carrierId: "",
  unitType: "",
  scheduledDate: getLocalDateValue(),
  scheduledTime: getLocalTimeValue(),
  occupancyMode: "volume",
};

const initialReportDates = {
  from: getLocalDateValue(),
  to: getLocalDateValue(),
};

const ClientsView = lazy(() => import("./ClientsView.jsx"));
const DockDwellReport = lazy(() => import("./DockDwellReport.jsx"));

async function readResponse(response, authenticationRequired = false) {
  if (authenticationRequired && response.status === 401) {
    window.dispatchEvent(new Event("trackflow:unauthorized"));
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const blockingErrors = Array.isArray(body.errores_bloqueantes)
      ? body.errores_bloqueantes.filter((item) => typeof item === "string")
      : [];
    const error = new Error(
      [body.error, blockingErrors.join(" ")].filter(Boolean).join(" ") ||
        `Error del servidor (${response.status}).`,
    );
    error.blockingErrors = blockingErrors;
    throw error;
  }
  return body;
}

async function fetchAuthenticated(path, token, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
  });
  return readResponse(response, true);
}

async function importRemitosFile(file, authToken) {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch("/api/remitos/import-excel", {
    method: "POST",
    headers: { Authorization: `Bearer ${authToken}` },
    body,
  });
  return readResponse(response, true);
}

export default function RoutesView() {
  const fileInput = useRef(null);
  const fleetFormRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [authToken, setAuthToken] = useState(
    () => sessionStorage.getItem("trackflow_token") ?? "",
  );
  const [currentUser, setCurrentUser] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem("trackflow_user") ?? "null");
    } catch {
      return null;
    }
  });
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [driverRoutes, setDriverRoutes] = useState([]);
  const [deliveryDrafts, setDeliveryDrafts] = useState({});
  const [deliveryFeedback, setDeliveryFeedback] = useState("");
  const [deliveryBusyId, setDeliveryBusyId] = useState("");
  const [form, setForm] = useState(initialForm);
  const [importResult, setImportResult] = useState(null);
  const [routeResult, setRouteResult] = useState(null);
  const [routeCreationError, setRouteCreationError] = useState([]);
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [error, setError] = useState("");
  const [section, setSection] = useState(getInitialSection);
  const [dashboardKpis, setDashboardKpis] = useState(null);
  const [routeRows, setRouteRows] = useState([]);
  const [routeFilterBusy, setRouteFilterBusy] = useState(false);
  const routeFilterRequestId = useRef(0);
  const [selectedRoute, setSelectedRoute] = useState(null);
  const [pendingRemitos, setPendingRemitos] = useState([]);
  const [selectedRemitoIds, setSelectedRemitoIds] = useState([]);
  const [assignmentFeedback, setAssignmentFeedback] = useState("");
  const [routeDates, setRouteDates] = useState(getInitialRouteDates);
  const [fleetData, setFleetData] = useState({
    vehicles: [],
    drivers: [],
    carriers: [],
    vehicleTypes: [],
    driverProfiles: [],
  });
  const [defaultDriverBusyId, setDefaultDriverBusyId] = useState("");
  const [vehicleTypeCapacityBusy, setVehicleTypeCapacityBusy] = useState("");
  const [vehicleTypeCapacityDrafts, setVehicleTypeCapacityDrafts] = useState({});
  const [editingCarrierId, setEditingCarrierId] = useState("");
  const [editingDriverId, setEditingDriverId] = useState("");
  const [editingVehicleId, setEditingVehicleId] = useState("");
  const [fleetActionBusyId, setFleetActionBusyId] = useState("");
  const [fleetFeedback, setFleetFeedback] = useState("");
  const [fleetTab, setFleetTab] = useState("types");
  const [fleetSearch, setFleetSearch] = useState("");
  const [showDriverForm, setShowDriverForm] = useState(false);
  const [showCarrierForm, setShowCarrierForm] = useState(false);
  const [vehicleTypeForm, setVehicleTypeForm] = useState({
    name: "",
    maxWeight: "",
    maxVolume: "",
    maxPallets: "",
    show: false,
  });
  const [vehicleUnitForm, setVehicleUnitForm] = useState({
    plate: "",
    vehicleTypeKey: "",
    carrierId: "",
    vtvExpirationDate: "",
    insuranceExpirationDate: "",
    show: false,
  });
  const [carrierForm, setCarrierForm] = useState({ name: "", isOwnFleet: false });
  const [driverForm, setDriverForm] = useState({
    name: "",
    dni: "",
    phone: "",
    carrierId: "",
  });
  const [dockPlate, setDockPlate] = useState("");
  const [dockCandidates, setDockCandidates] = useState([]);
  const [dockRemitoDrafts, setDockRemitoDrafts] = useState({});
  const [dockLegalChecks, setDockLegalChecks] = useState({});
  const [dockLegalComments, setDockLegalComments] = useState({});
  const [dockReplacementAssignments, setDockReplacementAssignments] = useState({});
  const [verifiedCargoRemitos, setVerifiedCargoRemitos] = useState({});
  const [loadConditionConfirmed, setLoadConditionConfirmed] = useState({});
  const [dockFeedback, setDockFeedback] = useState("");
  const [dockFeedbackError, setDockFeedbackError] = useState(false);
  const [dockBusy, setDockBusy] = useState(false);
  const [vehicleControlDefinitions, setVehicleControlDefinitions] = useState([]);
  const [vehicleControlValues, setVehicleControlValues] = useState({});
  const [cargoControlDefinitions, setCargoControlDefinitions] = useState([]);
  const [cargoControlValues, setCargoControlValues] = useState({});
  const [dockControlDefinitions, setDockControlDefinitions] = useState([]);
  const [dockControlValues, setDockControlValues] = useState({});
  const [reportDates, setReportDates] = useState(initialReportDates);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportsTab, setReportsTab] = useState("exports");
  const [carrierReportId, setCarrierReportId] = useState("");
  const [nonconformityReportRows, setNonconformityReportRows] = useState([]);
  const [nonconformityReportsBusy, setNonconformityReportsBusy] = useState(false);
  const [nonconformityReportsError, setNonconformityReportsError] = useState("");
  const [routeOrderDrafts, setRouteOrderDrafts] = useState({});
  const [expandedRouteIds, setExpandedRouteIds] = useState([]);
  const [controlDefinitions, setControlDefinitions] = useState([]);
  const [newControl, setNewControl] = useState({
    category: "vehicle",
    label: "",
    value_type: "boolean",
    is_required: true,
  });
  const [configFeedback, setConfigFeedback] = useState("");
  const [kpiDates, setKpiDates] = useState(initialReportDates);
  const [kpiPeriod, setKpiPeriod] = useState("today");
  const [dashboardKpiBusy, setDashboardKpiBusy] = useState(false);

  const loadDashboardKpis = async (dates, token = authToken) => {
    setDashboardKpiBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ from: dates.from, to: dates.to });
      const result = await fetchAuthenticated(`/api/kpis/dashboard?${query}`, token);
      setDashboardKpis(result.kpis);
    } catch (requestError) {
      setError(requestError.message || "No se pudieron cargar los indicadores.");
    } finally {
      setDashboardKpiBusy(false);
    }
  };

  const updateKpiPeriod = async (period) => {
    setKpiPeriod(period);
    const dates = getDashboardDateRange(period);
    if (!dates) return;
    setKpiDates(dates);
    await loadDashboardKpis(dates);
  };

  const applyRouteDateFilter = async (dates) => {
    if (
      !isValidDateValue(dates.from) ||
      !isValidDateValue(dates.to) ||
      dates.from > dates.to
    ) {
      setError("Seleccioná un rango de fechas válido para filtrar las rutas.");
      return;
    }

    const requestId = routeFilterRequestId.current + 1;
    routeFilterRequestId.current = requestId;
    setRouteFilterBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ from: dates.from, to: dates.to });
      const routesResult = await fetchAuthenticated(`/api/routes?${query}`, authToken);
      if (requestId !== routeFilterRequestId.current) return;
      setRouteRows(routesResult.routes ?? []);
      setExpandedRouteIds([]);
    } catch (requestError) {
      if (requestId === routeFilterRequestId.current) {
        setError(requestError.message || "No se pudieron filtrar las rutas.");
      }
    } finally {
      if (requestId === routeFilterRequestId.current) setRouteFilterBusy(false);
    }
  };

  const openSection = async (nextSection, token = authToken) => {
    setSection(nextSection);
    sessionStorage.setItem(sectionStorageKey, nextSection);
    setError("");
    if (!token.trim()) return;

    try {
      if (nextSection === "dashboard") {
        await loadDashboardKpis(kpiDates, token);
      } else if (nextSection === "routes") {
        const [remitosResult, fleetResult] = await Promise.all([
          fetchAuthenticated("/api/remitos/pending", token),
          fetchAuthenticated("/api/fleet", token),
        ]);
        setPendingRemitos(remitosResult.remitos ?? []);
        setFleetData(fleetResult);
      } else if (nextSection === "route-monitor") {
        const routesResult = await fetchAuthenticated(
          `/api/routes?from=${routeDates.from}&to=${routeDates.to}`,
          token,
        );
        setRouteRows(routesResult.routes ?? []);
      } else if (nextSection === "fleet") {
        setFleetData(await fetchAuthenticated("/api/fleet", token));
      } else if (nextSection === "reports") {
        setNonconformityReportsBusy(true);
        setNonconformityReportsError("");
        try {
          const [result, fleet] = await Promise.all([
            fetchAuthenticated("/api/inspections/nonconformity-reports", token),
            fetchAuthenticated("/api/fleet", token),
          ]);
          setNonconformityReportRows(result.reports ?? []);
          setFleetData(fleet);
        } catch (requestError) {
          setNonconformityReportsError(
            requestError.message || "No se pudieron cargar los informes de no conformidad.",
          );
        } finally {
          setNonconformityReportsBusy(false);
        }
      } else if (nextSection === "dock") {
        const [vehicleControls, cargoControls, dockControls, fleet] = await Promise.all([
          fetchAuthenticated("/api/controls?category=vehicle", token),
          fetchAuthenticated("/api/controls?category=cargo", token),
          fetchAuthenticated("/api/controls?category=dock", token),
          fetchAuthenticated("/api/fleet", token),
        ]);
        setFleetData(fleet);
        setVehicleControlDefinitions(vehicleControls.controls ?? []);
        setCargoControlDefinitions(cargoControls.controls ?? []);
        setDockControlDefinitions(dockControls.controls ?? []);
        setDockCandidates([]);
        setDockLegalChecks({});
        setDockLegalComments({});
        setDockReplacementAssignments({});
        setVerifiedCargoRemitos({});
        setLoadConditionConfirmed({});
        setDockFeedback("");
      } else if (nextSection === "driver") {
        const result = await fetchAuthenticated("/api/routes/today", token);
        setDriverRoutes(result.routes ?? []);
      } else if (nextSection === "control-settings-units") {
        const controlsResult = await fetchAuthenticated("/api/controls?category=vehicle", token);
        setControlDefinitions(controlsResult.controls ?? []);
        setNewControl((current) => ({ ...current, category: "vehicle" }));
      } else if (nextSection === "control-settings-floor") {
        const [cargoControls, dockControls] = await Promise.all([
          fetchAuthenticated("/api/controls?category=cargo", token),
          fetchAuthenticated("/api/controls?category=dock", token),
        ]);
        setControlDefinitions([
          ...(cargoControls.controls ?? []),
          ...(dockControls.controls ?? []),
        ]);
        setNewControl((current) =>
          current.category === "vehicle"
            ? { ...current, category: "cargo" }
            : current,
        );
      }
    } catch (requestError) {
      setError(requestError.message || "No se pudo cargar la sección.");
    }
  };

  const refreshRouteAfterAdministration = async (routeId) => {
    try {
      const routesResult = await fetchAuthenticated(
        `/api/routes?from=${routeDates.from}&to=${routeDates.to}`,
        authToken,
      );
      const refreshedRoutes = routesResult.routes ?? [];
      setRouteRows(refreshedRoutes);
      setSelectedRoute(
        refreshedRoutes.find((route) => route.route_id === routeId) ?? null,
      );
    } catch (requestError) {
      setError(requestError.message || "No se pudo actualizar la hoja de ruta.");
      throw requestError;
    }
  };

  const handleLogin = async (email, password) => {
    setLoginBusy(true);
    setLoginError("");
    try {
      const result = await readResponse(await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      }));
      if (!result.token || !result.user?.role) {
        throw new Error("La respuesta de inicio de sesión no contiene el perfil del usuario.");
      }
      sessionStorage.setItem("trackflow_token", result.token);
      sessionStorage.setItem("trackflow_user", JSON.stringify(result.user));
      setAuthToken(result.token);
      setCurrentUser(result.user);
      const initialSection = result.user.role === "chofer"
        ? "driver"
        : result.user.role === "operario_deposito"
          ? "dock"
          : "routes";
      await openSection(initialSection, result.token);
    } catch (requestError) {
      setLoginError(requestError.message || "No se pudo iniciar sesión.");
    } finally {
      setLoginBusy(false);
    }
  };

  const logout = useCallback(() => {
    sessionStorage.removeItem("trackflow_token");
    sessionStorage.removeItem("trackflow_user");
    sessionStorage.removeItem(sectionStorageKey);
    sessionStorage.removeItem(routeDatesStorageKey);
    setAuthToken("");
    setCurrentUser(null);
    setSection("routes");
    setDriverRoutes([]);
    setDockCandidates([]);
    setDockLegalChecks({});
    setDockLegalComments({});
    setDockReplacementAssignments({});
    setDashboardKpis(null);
    setSelectedRoute(null);
  }, []);

  useEffect(() => {
    window.addEventListener("trackflow:unauthorized", logout);
    return () => window.removeEventListener("trackflow:unauthorized", logout);
  }, [logout]);

  useEffect(() => {
    if (authToken.trim() && currentUser) {
      void openSection(section, authToken);
    }
  }, []);

  useEffect(() => {
    sessionStorage.setItem(routeDatesStorageKey, JSON.stringify(routeDates));
  }, [routeDates]);

  const submitDeliveryResult = async (route, remito) => {
    const draft = deliveryDrafts[remito.id] ?? {};
    if (!draft.status) {
      setDeliveryFeedback("Elegí el resultado de cada entrega antes de registrarlo.");
      return;
    }
    if (draft.status !== "entregado_conforme" && !draft.reason?.trim()) {
      setDeliveryFeedback("Indicá el motivo de la entrega parcial o del rechazo.");
      return;
    }
    setDeliveryBusyId(remito.id);
    setDeliveryFeedback("");
    try {
      await fetchAuthenticated("/api/deliveries/events", authToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenant_id: currentUser.tenant_id,
          route_id: route.route_id,
          remito_id: remito.id,
          status: draft.status,
          ...(draft.status === "entregado_conforme"
            ? {}
            : { custom_reason: draft.reason.trim() }),
          event_timestamp_utc: new Date().toISOString(),
        }),
      });
      setDriverRoutes((current) => current.map((item) =>
        item.route_id === route.route_id
          ? {
              ...item,
              remitos: draft.status === "rechazado_total"
                ? item.remitos.filter((stop) => stop.id !== remito.id)
                : item.remitos.map((stop) =>
                    stop.id === remito.id
                      ? {
                          ...stop,
                          status: draft.status === "entregado_conforme"
                            ? "entregado"
                            : "parcial",
                        }
                      : stop,
                  ),
            }
          : item,
      ));
      setDeliveryDrafts((current) => {
        const next = { ...current };
        delete next[remito.id];
        return next;
      });
      setDeliveryFeedback(
        draft.status === "rechazado_total"
          ? `El remito ${remito.remito_number} volvió a pendientes para asignarlo a otra ruta.`
          : `Resultado del remito ${remito.remito_number} registrado.`,
      );
    } catch (requestError) {
      setDeliveryFeedback(requestError.message || "No se pudo registrar el resultado.");
    } finally {
      setDeliveryBusyId("");
    }
  };

  const createControl = async (event) => {
    event.preventDefault();
    try {
      const controlCategory = section === "control-settings-units"
        ? "vehicle"
        : newControl.category;
      const result = await fetchAuthenticated("/api/controls", authToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...newControl, category: controlCategory }),
      });
      await openSection(section);
      setNewControl((current) => ({ ...current, label: "" }));
      setConfigFeedback(result.message || "Control creado.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo crear el control.");
    }
  };

  const toggleControl = async (control) => {
    try {
      await fetchAuthenticated(`/api/controls/${control.id}`, authToken, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !control.is_active }),
      });
      setControlDefinitions((current) =>
        current.map((item) =>
          item.id === control.id ? { ...item, is_active: !control.is_active } : item,
        ),
      );
    } catch (requestError) {
      setError(requestError.message || "No se pudo actualizar el control.");
    }
  };

  const getStopIds = (route) =>
    routeOrderDrafts[route.route_id] ??
    [...(route.remitos ?? [])]
      .sort((left, right) => (left.stop_order ?? Number.MAX_SAFE_INTEGER) - (right.stop_order ?? Number.MAX_SAFE_INTEGER))
      .filter((remito) => !["entregado", "rechazado", "parcial"].includes(remito.status))
      .map((remito) => remito.id);

  const saveRouteOrder = async (route, mode) => {
    const remitos = route.remitos ?? [];
    const urgentIds = remitos
      .filter((remito) => remito.route_urgent)
      .map((remito) => remito.id);
    try {
      const result = await fetchAuthenticated(
        `/api/routes/${route.route_id}/order`,
        authToken,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            remito_ids: mode === "manual" ? getStopIds(route) : undefined,
            urgent_remito_ids: urgentIds,
          }),
        },
      );
      setRouteRows((current) =>
        current.map((item) =>
          item.route_id === route.route_id ? { ...item, remitos: result.stops } : item,
        ),
      );
      setRouteOrderDrafts((current) => ({
        ...current,
        [route.route_id]: result.stops
          .filter((remito) => !["entregado", "rechazado", "parcial"].includes(remito.status))
          .map((remito) => remito.id),
      }));
      setAssignmentFeedback(result.message);
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar el orden de las paradas.");
    }
  };

  const moveRouteStop = (route, index, offset) => {
    const stopIds = getStopIds(route);
    const targetIndex = index + offset;
    if (targetIndex < 0 || targetIndex >= stopIds.length) return;
    [stopIds[index], stopIds[targetIndex]] = [stopIds[targetIndex], stopIds[index]];
    setRouteOrderDrafts((current) => ({ ...current, [route.route_id]: stopIds }));
  };

  const toggleRouteUrgency = (route, remitoId, urgent) => {
    setRouteRows((current) =>
      current.map((item) =>
        item.route_id === route.route_id
          ? {
              ...item,
              remitos: (item.remitos ?? []).map((remito) =>
                remito.id === remitoId ? { ...remito, route_urgent: urgent } : remito,
              ),
            }
          : item,
      ),
    );
  };

  const searchDockByPlate = async (event) => {
    event.preventDefault();
    if (!authToken.trim() || !dockPlate.trim()) {
      setDockFeedback("Ingresá una patente para consultar el andén.");
      setDockFeedbackError(true);
      return;
    }
    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    setDockCandidates([]);
    try {
      const result = await fetchAuthenticated(
        `/api/inspections/lookup?plate=${encodeURIComponent(dockPlate.trim())}`,
        authToken,
      );
      setDockCandidates(result.candidates ?? []);
      setDockRemitoDrafts({});
      setDockLegalChecks({});
      setDockLegalComments({});
      setDockReplacementAssignments({});
      setVerifiedCargoRemitos({});
      setLoadConditionConfirmed({});
    } catch (requestError) {
      setDockFeedback(requestError.message || "No se pudo consultar la patente.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const refreshDockCandidates = async (previousCandidates, resetCheckIn = false) => {
    const result = await fetchAuthenticated(
      `/api/inspections/lookup?plate=${encodeURIComponent(dockPlate.trim())}`,
      authToken,
    );
    setDockCandidates((result.candidates ?? []).map((candidate) => {
      const previous = previousCandidates.find((item) => item.route_id === candidate.route_id);
      return {
        ...candidate,
        checkInResult: resetCheckIn ? null : previous?.checkInResult,
        auditResult: previous?.auditResult,
      };
    }));
  };

  const saveDockRemitoAdjustment = async (candidate, remito) => {
    const draft = dockRemitoDrafts[remito.id];
    if (
      !draft ||
      !draft.reason.trim() ||
      [draft.weight_kg, draft.packages_count, draft.pallets_count, draft.volume_m3]
        .some((value) => value.trim() === "")
    ) {
      setDockFeedback("Completá las cantidades y el motivo de la corrección.");
      setDockFeedbackError(true);
      return;
    }
    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    try {
      const result = await fetchAuthenticated("/api/inspections/remito-adjustments", authToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          route_id: candidate.route_id,
          remito_id: remito.id,
          reason: draft.reason,
          values: {
            weight_kg: Number(draft.weight_kg),
            packages_count: Number(draft.packages_count),
            pallets_count: Number(draft.pallets_count),
            volume_m3: Number(draft.volume_m3),
          },
        }),
      });
      setDockRemitoDrafts((current) => {
        const next = { ...current };
        delete next[remito.id];
        return next;
      });
      await refreshDockCandidates(dockCandidates, result.status === "applied");
      setDockFeedback(result.message || "Corrección del remito registrada.");
    } catch (requestError) {
      setDockFeedback(requestError.message || "No se pudo corregir el remito.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const approveDockRemitoAdjustment = async (candidate, remito) => {
    const adjustment = remito.pending_adjustment;
    if (!adjustment) return;
    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    try {
      const result = await fetchAuthenticated(
        `/api/inspections/remito-adjustments/${adjustment.id}/approve`,
        authToken,
        { method: "PATCH" },
      );
      await refreshDockCandidates(dockCandidates, true);
      setDockFeedback(result.message || "Corrección confirmada y aplicada.");
    } catch (requestError) {
      setDockFeedback(requestError.message || "No se pudo confirmar la corrección.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const createDockNonconformityReport = async (candidate, legalChecks) => {
    const comments = dockLegalComments[candidate.route_id]?.trim() ?? "";
    if (
      [legalChecks.vtv, legalChecks.insurance, legalChecks.license].some(
        (value) => typeof value !== "boolean",
      ) ||
      !Object.values(legalChecks).some((value) => value === false) ||
      !comments
    ) {
      setDockFeedback("Completá los tres controles, marcá el desvío y explicá el motivo en comentarios.");
      setDockFeedbackError(true);
      return;
    }

    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    try {
      const result = await fetchAuthenticated(
        "/api/inspections/nonconformity-reports",
        authToken,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            route_id: candidate.route_id,
            legal_checks: legalChecks,
            comments,
          }),
        },
      );
      setDockReplacementAssignments((current) => ({
        ...current,
        [candidate.route_id]: {
          carrier_id:
            legalChecks.vtv === false || legalChecks.insurance === false
              ? ""
              : candidate.carrier_id,
          vehicle_id:
            legalChecks.vtv === false || legalChecks.insurance === false
              ? ""
              : candidate.vehicle_id,
          driver_user_id:
            legalChecks.license === false ? "" : candidate.driver_user_id,
        },
      }));
      await refreshDockCandidates(dockCandidates);
      setDockFeedback(result.message || "Informe de no conformidad guardado.");
    } catch (requestError) {
      setDockFeedback(requestError.message || "No se pudo guardar el informe.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const replaceDockAssignment = async (candidate) => {
    const assignment = dockReplacementAssignments[candidate.route_id] ?? {};
    const vehicleId = assignment.vehicle_id;
    const driverId = assignment.driver_user_id;
    const replacementVehicle = fleetData.vehicles.find((vehicle) => vehicle.id === vehicleId);
    if (!replacementVehicle) {
      setDockFeedback("Seleccioná una unidad activa para reemplazar la asignación.");
      setDockFeedbackError(true);
      return;
    }

    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    try {
      const result = await fetchAuthenticated(
        `/api/inspections/routes/${candidate.route_id}/assignment`,
        authToken,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vehicle_id: vehicleId,
            driver_user_id: driverId,
            occupancy_mode: assignment.occupancy_mode ?? candidate.occupancy_mode,
          }),
        },
      );
      const refreshed = await fetchAuthenticated(
        `/api/inspections/lookup?plate=${encodeURIComponent(replacementVehicle.plate)}`,
        authToken,
      );
      setDockPlate(replacementVehicle.plate);
      setDockCandidates((refreshed.candidates ?? []).map((item) => ({
        ...item,
        checkInResult: null,
        auditResult: null,
      })));
      setDockLegalChecks((current) => {
        const next = { ...current };
        delete next[candidate.route_id];
        return next;
      });
      setDockLegalComments((current) => {
        const next = { ...current };
        delete next[candidate.route_id];
        return next;
      });
      setDockReplacementAssignments((current) => {
        const next = { ...current };
        delete next[candidate.route_id];
        return next;
      });
      setDockRemitoDrafts({});
      setDockFeedback(result.message || "Unidad y chofer reemplazados. Volvé a realizar los controles legales.");
    } catch (requestError) {
      setDockFeedback(requestError.message || "No se pudo reemplazar la unidad y el chofer.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const checkInCandidate = async (candidate) => {
    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    try {
      const result = await fetchAuthenticated("/api/inspections/check-in", authToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vehicle_id: candidate.vehicle_id,
          driver_user_id: candidate.driver_user_id,
          route_id: candidate.route_id,
          plate: candidate.plate,
          carrier_company: candidate.carrier_company,
          legal_checks: dockLegalChecks[candidate.route_id],
          control_values: vehicleControlDefinitions
            .map((control) => ({
              control_definition_id: control.id,
              value: vehicleControlValues[control.id] ?? "",
            }))
            .filter((answer) => answer.value !== ""),
        }),
      });
      setDockFeedback(result.message || "Check-in registrado correctamente.");
      setDockCandidates((current) =>
        current.map((item) =>
          item.route_id === candidate.route_id
            ? { ...item, checkInResult: result }
            : item,
        ),
      );
    } catch (requestError) {
      setDockFeedback(requestError.message || "El despacho fue bloqueado.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const recordDispatchAudit = async (candidate) => {
    setDockBusy(true);
    setDockFeedback("");
    setDockFeedbackError(false);
    const remitos = candidate.remitos ?? [];
    const verifiedRemitoIds = verifiedCargoRemitos[candidate.route_id] ?? [];
    if (
      remitos.length === 0 ||
      remitos.some((remito) => !verifiedRemitoIds.includes(remito.id)) ||
      loadConditionConfirmed[candidate.route_id] !== true
    ) {
      setDockFeedback("Verificá cada remito y su peso, y confirmá el estado general de la carga.");
      setDockFeedbackError(true);
      setDockBusy(false);
      return;
    }
    try {
      const result = await fetchAuthenticated("/api/audits/dispatch", authToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          route_id: candidate.route_id,
          cargo_verification: {
            remito_ids: verifiedRemitoIds,
            load_condition_ok: loadConditionConfirmed[candidate.route_id] === true,
          },
          control_values: cargoControlDefinitions
            .map((control) => ({
              control_definition_id: control.id,
              value: cargoControlValues[control.id] ?? "",
            }))
            .filter((answer) => answer.value !== ""),
          dock_control_values: dockControlDefinitions
            .map((control) => ({
              control_definition_id: control.id,
              value: dockControlValues[control.id] ?? "",
            }))
            .filter((answer) => answer.value !== ""),
        }),
      });
      setDockFeedback(result.message || "Control de andén registrado.");
      setDockCandidates((current) =>
        current.map((item) =>
          item.route_id === candidate.route_id
            ? { ...item, auditResult: result }
            : item,
        ),
      );
    } catch (requestError) {
      setDockFeedback(requestError.message || "No se pudo registrar el control.");
      setDockFeedbackError(true);
    } finally {
      setDockBusy(false);
    }
  };

  const downloadReport = async (report, options = {}) => {
    if (!authToken.trim()) {
      setError("Iniciá sesión antes de exportar un reporte.");
      return;
    }
    if (!reportDates.from || !reportDates.to || reportDates.from > reportDates.to) {
      setError("Seleccioná un rango de fechas válido.");
      return;
    }
    setReportBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({
        from: formatReportDate(reportDates.from),
        to: formatReportDate(reportDates.to),
      });
      if (options.carrierId) query.set("carrier_id", options.carrierId);
      const response = await fetch(`/api/reports/${report}?${query}`, {
        headers: { Authorization: "Bearer " + authToken.trim() },
      });
      if (!response.ok) {
        await readResponse(response, true);
      }
      const file = await response.blob();
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      const reportExtension = report.split(".").pop();
      const carrierSuffix = options.carrierName
        ? `-${options.carrierName.replace(/[^a-zA-Z0-9-]+/g, "-")}`
        : "";
      link.download = `${report.replace(/\.(xlsx|docx)$/, "")}${carrierSuffix}-${formatReportDateFilename(reportDates.from)}-${formatReportDateFilename(reportDates.to)}.${reportExtension}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setError(requestError.message || "No se pudo descargar el reporte.");
    } finally {
      setReportBusy(false);
    }
  };

  const updateForm = (event) => {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }));
    setRouteCreationError([]);
  };

  const updateCarrier = (event) => {
    const carrierId = event.target.value;
    setForm((current) => ({
      ...current,
      carrierId,
      unitType: "",
      driverId: "",
      vehicleId: "",
    }));
    setRouteCreationError([]);
  };

  const updateRouteVehicle = (event) => {
    const vehicleId = event.target.value;
    const vehicle = fleetData.vehicles.find((item) => item.id === vehicleId);
    setForm((current) => ({
      ...current,
      vehicleId,
      unitType: vehicle ? getVehicleTypeKey(vehicle) : "",
      driverId: vehicle?.default_driver_id &&
        fleetData.drivers.some(
          (driver) =>
            driver.id === vehicle.default_driver_id &&
            driver.carrier_id === current.carrierId &&
            driver.is_active,
        )
        ? vehicle.default_driver_id
        : current.driverId,
      occupancyMode: vehicle
        ? current.occupancyMode === "kg" && Number(vehicle.max_weight_kg) > 0
          ? "kg"
          : current.occupancyMode === "pallets" && Number(vehicle.max_pallets) > 0
            ? "pallets"
            : current.occupancyMode === "volume" && Number(vehicle.max_volume_m3) > 0
              ? "volume"
              : Number(vehicle.max_weight_kg) > 0
                ? "kg"
                : Number(vehicle.max_pallets) > 0
                  ? "pallets"
                  : "volume"
        : current.occupancyMode,
    }));
    setRouteCreationError([]);
  };

  const saveVehicleDefaultDriver = async (vehicleId, driverId) => {
    setDefaultDriverBusyId(vehicleId);
    setError("");
    try {
      await fetchAuthenticated(`/api/fleet/vehicles/${vehicleId}/default-driver`, authToken, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driver_id: driverId || null }),
      });
      setFleetData((current) => ({
        ...current,
        vehicles: current.vehicles.map((vehicle) =>
          vehicle.id === vehicleId
            ? {
                ...vehicle,
                default_driver_id: driverId || null,
                default_driver_name:
                  current.drivers.find((driver) => driver.id === driverId)?.name ?? null,
              }
            : vehicle,
        ),
      }));
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar el chofer predeterminado.");
    } finally {
      setDefaultDriverBusyId("");
    }
  };

  const saveVehicleTypeCapacity = async (vehicleType, draft) => {
    setVehicleTypeCapacityBusy(vehicleType);
    setFleetFeedback("");
    setError("");
    try {
      await fetchAuthenticated(
        `/api/fleet/vehicle-types/${encodeURIComponent(vehicleType)}/capacity`,
        authToken,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vehicle_type: draft.vehicle_type,
            max_weight_kg: Number(draft.max_weight_kg),
            max_volume_m3: Number(draft.max_volume_m3),
            max_pallets: Number(draft.max_pallets),
          }),
        },
      );
      setFleetData(await fetchAuthenticated("/api/fleet", authToken));
      setVehicleTypeCapacityDrafts({});
      setFleetFeedback(`Tipo de camión ${draft.vehicle_type} actualizado.`);
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar el tipo de camión.");
    } finally {
      setVehicleTypeCapacityBusy("");
    }
  };

  const deleteVehicleType = async (vehicleType) => {
    if (!window.confirm(`¿Eliminar permanentemente "${vehicleType}" de la base de datos? Las unidades existentes se conservarán, pero no podrán usarse en nuevas rutas hasta asignarles un tipo activo.`)) return;
    setVehicleTypeCapacityBusy(vehicleType);
    setError("");
    setFleetFeedback("");
    try {
      const result = await fetchAuthenticated(
        `/api/fleet/vehicle-types/${encodeURIComponent(vehicleType)}`,
        authToken,
        { method: "DELETE" },
      );
      setFleetData(await fetchAuthenticated("/api/fleet", authToken));
      setFleetFeedback(result.message || "Tipo de camión eliminado de la base de datos.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo eliminar el tipo de camión.");
    } finally {
      setVehicleTypeCapacityBusy("");
    }
  };

  const createVehicleType = async (event) => {
    event.preventDefault();
    setFleetActionBusyId("new-vehicle-type");
    setError("");
    setFleetFeedback("");
    if (!hasValidVehicleTypeCapacities({
      max_weight_kg: vehicleTypeForm.maxWeight,
      max_volume_m3: vehicleTypeForm.maxVolume,
      max_pallets: vehicleTypeForm.maxPallets,
    })) {
      setError("Ingresá al menos una capacidad válida en kg, m³ o pallets.");
      setFleetActionBusyId("");
      return;
    }
    try {
      await fetchAuthenticated("/api/fleet/vehicle-types", authToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vehicle_type: vehicleTypeForm.name,
          max_weight_kg: Number(vehicleTypeForm.maxWeight),
          max_volume_m3: Number(vehicleTypeForm.maxVolume),
          max_pallets: Number(vehicleTypeForm.maxPallets),
        }),
      });
      setFleetData(await fetchAuthenticated("/api/fleet", authToken));
      setVehicleTypeForm({
        name: "",
        maxWeight: "",
        maxVolume: "",
        maxPallets: "",
        show: false,
      });
      setFleetFeedback("Tipo de camión agregado correctamente.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo agregar el tipo de camión.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const refreshFleet = async () => {
    setFleetData(await fetchAuthenticated("/api/fleet", authToken));
  };

  const saveCarrier = async (event) => {
    event.preventDefault();
    const editingId = editingCarrierId;
    setFleetActionBusyId(editingId || "new-carrier");
    setError("");
    setFleetFeedback("");
    try {
      if (editingId) {
        await fetchAuthenticated(`/api/fleet/carriers/${editingId}`, authToken, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: carrierForm.name, is_own_fleet: carrierForm.isOwnFleet }),
        });
      } else {
        await fetchAuthenticated("/api/fleet/carriers", authToken, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: carrierForm.name, is_own_fleet: carrierForm.isOwnFleet }),
        });
      }
      await refreshFleet();
      setCarrierForm({ name: "", isOwnFleet: false });
      setShowCarrierForm(false);
      setEditingCarrierId("");
      setFleetFeedback(editingId ? "Empresa de transporte actualizada." : "Empresa de transporte agregada.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar la empresa de transporte.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const setCarrierStatus = async (carrier, restore) => {
    setFleetActionBusyId(carrier.id);
    setError("");
    setFleetFeedback("");
    try {
      const result = await fetchAuthenticated(
        `/api/fleet/carriers/${carrier.id}${restore ? "/restore" : ""}`,
        authToken,
        { method: restore ? "PATCH" : "DELETE" },
      );
      await refreshFleet();
      setFleetFeedback(result.message || (restore ? "Empresa restaurada." : "Empresa retirada."));
    } catch (requestError) {
      setError(requestError.message || "No se pudo actualizar la empresa.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const saveDriver = async (event) => {
    event.preventDefault();
    const editingId = editingDriverId;
    setFleetActionBusyId(editingId || "new-driver");
    setError("");
    setFleetFeedback("");
    try {
      if (editingId) {
        await fetchAuthenticated(`/api/fleet/drivers/${editingId}`, authToken, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: driverForm.name,
            dni: driverForm.dni,
            phone: driverForm.phone,
            carrier_id: driverForm.carrierId,
          }),
        });
      } else {
        await fetchAuthenticated("/api/fleet/drivers", authToken, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: driverForm.name,
            dni: driverForm.dni,
            phone: driverForm.phone,
            carrier_id: driverForm.carrierId,
          }),
        });
      }
      await refreshFleet();
      setDriverForm({ name: "", dni: "", phone: "", carrierId: "" });
      setShowDriverForm(false);
      setEditingDriverId("");
      setFleetFeedback(editingId ? "Ficha de chofer actualizada." : "Chofer agregado a la flota.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar la ficha del chofer.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const setDriverStatus = async (driver, restore) => {
    setFleetActionBusyId(driver.id);
    setError("");
    setFleetFeedback("");
    try {
      const result = await fetchAuthenticated(
        `/api/fleet/drivers/${driver.id}${restore ? "/restore" : ""}`,
        authToken,
        { method: restore ? "PATCH" : "DELETE" },
      );
      await refreshFleet();
      setFleetFeedback(result.message || (restore ? "Chofer restaurado." : "Chofer retirado."));
    } catch (requestError) {
      setError(requestError.message || "No se pudo actualizar el chofer.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const saveVehicleUnit = async (event) => {
    event.preventDefault();
    const editingId = editingVehicleId;
    setFleetActionBusyId(editingId || "new-vehicle");
    setError("");
    setFleetFeedback("");
    try {
      const payload = {
        plate: vehicleUnitForm.plate,
        vehicle_type_key: vehicleUnitForm.vehicleTypeKey,
        carrier_id: vehicleUnitForm.carrierId,
        vtv_expiration_date: vehicleUnitForm.vtvExpirationDate,
        insurance_expiration_date: vehicleUnitForm.insuranceExpirationDate,
      };
      const result = await fetchAuthenticated(
        editingId ? `/api/fleet/vehicles/${editingId}` : "/api/fleet/vehicles",
        authToken,
        {
          method: editingId ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      await refreshFleet();
      setVehicleUnitForm({
        plate: "",
        vehicleTypeKey: "",
        carrierId: "",
        vtvExpirationDate: "",
        insuranceExpirationDate: "",
        show: false,
      });
      setEditingVehicleId("");
      setFleetFeedback(result.message || (editingId ? "Unidad actualizada." : "Unidad agregada."));
    } catch (requestError) {
      setError(requestError.message || "No se pudo guardar la unidad.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const beginVehicleEdit = (vehicle) => {
    setEditingVehicleId(vehicle.id);
    setVehicleUnitForm({
      plate: vehicle.plate,
      vehicleTypeKey: getVehicleTypeKey(vehicle),
      carrierId: vehicle.carrier_id ?? "",
      vtvExpirationDate: String(vehicle.vtv_expiration_date ?? "").slice(0, 10),
      insuranceExpirationDate: String(vehicle.insurance_expiration_date ?? "").slice(0, 10),
      show: false,
    });
  };

  const cancelVehicleEdit = () => {
    setEditingVehicleId("");
    setVehicleUnitForm({
      plate: "",
      vehicleTypeKey: "",
      carrierId: "",
      vtvExpirationDate: "",
      insuranceExpirationDate: "",
      show: false,
    });
  };

  const beginCarrierEdit = (carrier) => {
    setEditingCarrierId(carrier.id);
    setCarrierForm({ name: carrier.name, isOwnFleet: carrier.is_own_fleet });
    fleetFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const beginDriverEdit = (driver) => {
    setEditingDriverId(driver.id);
    setDriverForm({
      name: driver.name,
      dni: driver.dni ?? "",
      phone: driver.phone ?? "",
      carrierId: driver.carrier_id ?? "",
    });
    fleetFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const setVehicleStatus = async (vehicle, restore) => {
    setFleetActionBusyId(vehicle.id);
    setError("");
    setFleetFeedback("");
    try {
      const result = await fetchAuthenticated(
        `/api/fleet/vehicles/${vehicle.id}${restore ? "/restore" : ""}`,
        authToken,
        { method: restore ? "PATCH" : "DELETE" },
      );
      await refreshFleet();
      setFleetFeedback(result.message || (restore ? "Unidad restaurada." : "Unidad retirada."));
    } catch (requestError) {
      setError(requestError.message || "No se pudo actualizar la unidad.");
    } finally {
      setFleetActionBusyId("");
    }
  };

  const handleFile = (file) => {
    setError("");
    setImportResult(null);
    setRouteResult(null);
    setSelectedRemitoIds([]);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setSelectedFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setError("El backend acepta archivos Excel .xlsx.");
      return;
    }
    setSelectedFile(file);
  };

  const uploadRemitos = async () => {
    if (!selectedFile || !authToken.trim()) {
      setError("Seleccioná un Excel .xlsx para importar.");
      return;
    }

    setBusy(true);
    setBusyAction("import");
    setError("");
    setRouteResult(null);
    try {
      const body = new FormData();
      body.append("file", selectedFile);
      const response = await fetch("/api/remitos/import-excel", {
        method: "POST",
        headers: { Authorization: `Bearer ${authToken.trim()}` },
        body,
      });
      const result = await readResponse(response, true);
      setImportResult(result);
      setSelectedRemitoIds(result.remito_ids ?? []);
      const pendingResult = await fetchAuthenticated(
        "/api/remitos/pending",
        authToken.trim(),
      );
      setPendingRemitos(pendingResult.remitos ?? []);
    } catch (requestError) {
      setError(requestError.message || "No se pudo importar el archivo.");
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const createRoute = async (event) => {
    event.preventDefault();
    setRouteCreationError([]);
    if (!authToken.trim()) {
      setError("Iniciá sesión antes de crear una hoja de ruta.");
      return;
    }
    if (!form.driverId.trim()) {
      setError("Seleccioná el chofer que realizará el viaje.");
      return;
    }
    if (!form.vehicleId.trim()) {
      setError("Seleccioná la unidad que realizará el viaje.");
      return;
    }
    if (!form.scheduledDate) {
      setError("Seleccioná la fecha programada del viaje.");
      return;
    }
    if (!form.scheduledTime) {
      setError("Seleccioná la hora de inicio del viaje.");
      return;
    }

    setBusy(true);
    setBusyAction("route");
    setError("");
    try {
      const payload = {
        driver_id: form.driverId.trim(),
        vehicle_id: form.vehicleId.trim(),
        scheduled_date: form.scheduledDate,
        scheduled_time: form.scheduledTime,
        occupancy_mode: form.occupancyMode,
        remito_ids: [],
      };
      if (form.originWarehouseId.trim()) {
        payload.origin_warehouse_id = form.originWarehouseId.trim();
      }
      if (form.carrierId.trim()) payload.carrier_id = form.carrierId.trim();

      const response = await fetch("/api/routes", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authToken.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const result = await readResponse(response, true);
      setRouteResult({
        ...result,
        carrier_company: selectedCarrier?.name ?? null,
        vehicle_id: routeVehicle?.id ?? form.vehicleId,
        plate: routeVehicle?.plate ?? "",
        vehicle_type: routeVehicle?.vehicle_type ?? "",
        driver_id: selectedDriver?.id ?? form.driverId,
        driver_name: selectedDriver?.name ?? "",
        assigned_remitos: [],
      });
      setRouteRows((current) => [
        {
          route_id: result.route_id,
          route_code: result.route_code,
          scheduled_date: result.scheduled_date,
          scheduled_time: result.scheduled_time,
          route_status: "planificada",
          carrier_company: selectedCarrier?.name ?? null,
          carrier_id: selectedCarrier?.id ?? form.carrierId,
          vehicle_id: routeVehicle?.id ?? form.vehicleId,
          plate: routeVehicle?.plate ?? "",
          vehicle_type: routeVehicle?.vehicle_type ?? "",
          driver_id: selectedDriver?.id ?? form.driverId,
          driver_name: selectedDriver?.name ?? "",
          remitos: [],
        },
        ...current,
      ]);
    } catch (requestError) {
      setError("");
      setRouteCreationError(
        requestError.blockingErrors?.length
          ? requestError.blockingErrors
          : [requestError.message || "No se pudo crear la hoja de ruta."],
      );
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const assignSelectedRemitos = async (lastMinute = false) => {
    if (!routeResult?.route_id || selectedRemitoIds.length === 0) {
      setError("Seleccioná los remitos pendientes que querés agregar a esta ruta.");
      return;
    }
    setBusy(true);
    setBusyAction(lastMinute ? "assign-last-minute" : "assign-remitos");
    setError("");
    setAssignmentFeedback("");
    try {
      const assignedRemitoIds = [...selectedRemitoIds];
      const assignedRemitos = selectedRemitos.map((remito) => ({
        ...remito,
        status: "asignado",
      }));
      const assignment = await fetchAuthenticated(
        `/api/routes/${encodeURIComponent(routeResult.route_id)}/remitos`,
        authToken.trim(),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            remito_ids: selectedRemitoIds,
            last_minute: lastMinute,
          }),
        },
      );
      setRouteResult((current) => ({
        ...current,
        message: assignment.message,
        peso_total_kg: assignment.peso_total_kg,
        capacidad_maxima_kg:
          assignment.capacidad_maxima_kg ?? current.capacidad_maxima_kg,
        volumen_total_m3: assignment.volumen_total_m3,
        capacidad_maxima_m3: assignment.capacidad_maxima_m3,
        pallets_total: assignment.pallets_total,
        capacidad_maxima_pallets: assignment.capacidad_maxima_pallets,
        occupancy_mode: assignment.occupancy_mode,
        assigned_remitos: [
          ...(current.assigned_remitos ?? []),
          ...assignedRemitos,
        ],
      }));
      setRouteRows((current) => current.map((item) => (
        item.route_id === routeResult.route_id
          ? { ...item, remitos: [...(item.remitos ?? []), ...assignedRemitos] }
          : item
      )));
      setAssignmentFeedback(assignment.message);
      setPendingRemitos((current) =>
        current.filter((remito) => !assignedRemitoIds.includes(remito.id)),
      );
      setSelectedRemitoIds([]);
      await openSection("routes");
    } catch (requestError) {
      setError(requestError.message || "No se pudieron asignar los remitos.");
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const removeAssignedRemito = async (remito) => {
    if (!isAdministrator || !routeResult?.route_id) return;
    if (!window.confirm(
      `¿Quitar el remito ${remito.remito_number} de esta ruta? Volverá a pendientes.`,
    )) return;

    setBusy(true);
    setBusyAction(`remove-remito-${remito.id}`);
    setError("");
    setAssignmentFeedback("");
    try {
      const result = await fetchAuthenticated(
        `/api/routes/${encodeURIComponent(routeResult.route_id)}/remitos/${encodeURIComponent(remito.id)}`,
        authToken.trim(),
        { method: "DELETE" },
      );
      setRouteResult((current) => ({
        ...current,
        assigned_remitos: (current.assigned_remitos ?? []).filter(
          (item) => item.id !== remito.id,
        ),
      }));
      setPendingRemitos((current) => [
        { ...remito, status: "pendiente", route_id: null, stop_order: null },
        ...current.filter((item) => item.id !== remito.id),
      ]);
      setRouteRows((current) => current.map((item) => (
        item.route_id === routeResult.route_id
          ? {
              ...item,
              remitos: (item.remitos ?? []).filter((itemRemito) => itemRemito.id !== remito.id),
            }
          : item
      )));
      setAssignmentFeedback(result.message || "Remito quitado de la ruta y devuelto a pendientes.");
    } catch (requestError) {
      setError(requestError.message || "No se pudo quitar el remito de la ruta.");
    } finally {
      setBusy(false);
      setBusyAction("");
    }
  };

  const importedCount = importResult?.remitos_importados_exitosamente ?? 0;
  const selectedRemitos = pendingRemitos.filter((remito) =>
    selectedRemitoIds.includes(remito.id),
  );
  const selectedWeight = selectedRemitos.reduce(
    (total, remito) => total + Number(remito.weight_kg ?? 0),
    0,
  );
  const selectedVolume = selectedRemitos.reduce(
    (total, remito) => total + Number(remito.volume_m3 ?? 0),
    0,
  );
  const selectedPallets = selectedRemitos.reduce(
    (total, remito) => total + Number(remito.pallets_count ?? 0),
    0,
  );
  const selectedWeightMissing = form.occupancyMode === "kg" && selectedRemitos.some(
    (remito) => remito.weight_kg === null || remito.weight_kg === undefined,
  );
  const selectedVolumeMissing = form.occupancyMode === "volume" && selectedRemitos.some(
    (remito) => remito.volume_m3 === null || remito.volume_m3 === undefined,
  );
  const selectedMeasureMissing = selectedWeightMissing || selectedVolumeMissing;
  const routeVehicle = fleetData.vehicles.find(
    (vehicle) => vehicle.id === form.vehicleId,
  );
  const selectedCarrier = fleetData.carriers.find(
    (carrier) => carrier.id === form.carrierId,
  );
  const selectedDriver = fleetData.drivers.find(
    (driver) => driver.id === form.driverId,
  );
  const routeResultRow = routeRows.find(
    (route) => route.route_id === routeResult?.route_id,
  );
  const routeResultRemitos =
    routeResult?.assigned_remitos ?? routeResultRow?.remitos ?? [];
  const routeCarriers = fleetData.carriers.filter((carrier) => carrier.is_active);
  const routeDrivers = fleetData.drivers.filter(
    (driver) => driver.carrier_id === form.carrierId && driver.is_active,
  );
  const routeVehicles = fleetData.vehicles.filter(
    (vehicle) =>
      vehicle.carrier_id === form.carrierId &&
      vehicle.is_active,
  );
  const currentRouteWeight = Number(routeResult?.peso_total_kg ?? 0);
  const projectedRouteWeight = currentRouteWeight + selectedWeight;
  const occupancyMode = routeResult?.occupancy_mode ?? form.occupancyMode;
  const routeVolume = Number(routeResult?.volumen_total_m3 ?? 0);
  const routePallets = Number(routeResult?.pallets_total ?? 0);
  const projectedRouteVolume = routeVolume + selectedVolume;
  const projectedRoutePallets = routePallets + selectedPallets;
  const occupancyCapacity = Number(
    occupancyMode === "kg"
      ? routeResult?.capacidad_maxima_kg ?? routeVehicle?.max_weight_kg
      : occupancyMode === "pallets"
        ? routeResult?.capacidad_maxima_pallets ?? routeVehicle?.max_pallets
        : routeResult?.capacidad_maxima_m3 ?? routeVehicle?.max_volume_m3,
  );
  const hasSelectedCapacity =
    Number.isFinite(occupancyCapacity) && occupancyCapacity > 0;
  const routeCreationBlockers = [];
  if (!form.scheduledDate) routeCreationBlockers.push("Seleccioná la fecha programada del viaje.");
  if (!form.scheduledTime) routeCreationBlockers.push("Seleccioná la hora de inicio del viaje.");
  if (!form.carrierId) routeCreationBlockers.push("Seleccioná la empresa transportista.");
  if (!form.driverId) routeCreationBlockers.push("Seleccioná el chofer.");
  if (!form.vehicleId) routeCreationBlockers.push("Seleccioná el vehículo.");
  if (form.vehicleId && !hasSelectedCapacity) {
    routeCreationBlockers.push(
      form.occupancyMode === "kg"
        ? "Configurá la capacidad máxima en kg para la unidad seleccionada."
        : form.occupancyMode === "pallets"
          ? "Configurá la capacidad máxima de pallets para el tipo de unidad seleccionado."
          : "Configurá la capacidad máxima en m³ para el tipo de unidad seleccionado.",
    );
  }
  if (routeVehicle && form.scheduledDate) {
    if (!routeVehicle.vtv_expiration_date ||
        String(routeVehicle.vtv_expiration_date).slice(0, 10) < form.scheduledDate) {
      routeCreationBlockers.push(
        `La VTV de ${routeVehicle.plate} no estará vigente para el viaje${routeVehicle.vtv_expiration_date ? ` (vence ${formatArgentineDate(routeVehicle.vtv_expiration_date)})` : ""}.`,
      );
    }
    if (!routeVehicle.insurance_expiration_date ||
        String(routeVehicle.insurance_expiration_date).slice(0, 10) < form.scheduledDate) {
      routeCreationBlockers.push(
        `El seguro de ${routeVehicle.plate} no estará vigente para el viaje${routeVehicle.insurance_expiration_date ? ` (vence ${formatArgentineDate(routeVehicle.insurance_expiration_date)})` : ""}.`,
      );
    }
  }
  if (selectedDriver && form.scheduledDate &&
      (!selectedDriver.license_expiration_date ||
       String(selectedDriver.license_expiration_date).slice(0, 10) < form.scheduledDate)) {
    routeCreationBlockers.push(
      `La licencia de ${selectedDriver.name} no estará vigente para el viaje${selectedDriver.license_expiration_date ? ` (vence ${formatArgentineDate(selectedDriver.license_expiration_date)})` : ""}.`,
    );
  }
  const projectedOccupancy = occupancyMode === "kg"
    ? projectedRouteWeight
    : occupancyMode === "pallets"
      ? projectedRoutePallets
      : projectedRouteVolume;
  const projectedOccupancyExceeded =
    hasSelectedCapacity && projectedOccupancy > occupancyCapacity;
  const hasRouteCapacity = Number.isFinite(occupancyCapacity) && occupancyCapacity > 0;
  const remainingCapacity = hasRouteCapacity
    ? Math.max(0, occupancyCapacity - projectedOccupancy)
    : 0;
  const remainingCapacityPercentage = hasRouteCapacity
    ? (remainingCapacity / occupancyCapacity) * 100
    : 0;
  const projectedCapacityExceeded = hasRouteCapacity && projectedOccupancyExceeded;

  const canCreateRoute =
    Boolean(authToken.trim()) &&
    routeCreationBlockers.length === 0 &&
    !routeResult;

  if (!authToken || !currentUser) {
    return <LoginPage onLogin={handleLogin} error={loginError} busy={loginBusy} />;
  }

  const isAdministrator = currentUser.role === "admin";
  const isDispatcher = currentUser.role === "despachante";
  const isDockOperator = currentUser.role === "operario_deposito";
  const isDriver = currentUser.role === "chofer";
  const displayName = currentUser.full_name || currentUser.role;
  const roleLabel = {
    admin: "Administrador",
    despachante: "Despachante",
    operario_deposito: "Control de depósito",
    chofer: "Chofer",
  }[currentUser.role] ?? "Usuario";
  const fleetSearchTerm = fleetSearch.trim().toLowerCase();
  const filteredVehicleTypes = (fleetData.vehicleTypes ?? []).filter((item) =>
    String(item.vehicle_type ?? "").toLowerCase().includes(fleetSearchTerm),
  );
  const filteredCarriers = fleetData.carriers.filter((item) =>
    `${item.name} ${item.is_own_fleet ? "transporte propio" : "empresa transportista"}`
      .toLowerCase().includes(fleetSearchTerm),
  );
  const filteredDrivers = fleetData.driverProfiles.filter((item) =>
    `${item.name} ${item.dni ?? ""} ${item.phone ?? ""} ${item.carrier_name ?? ""}`
      .toLowerCase().includes(fleetSearchTerm),
  );
  const filteredVehicles = fleetData.vehicles.filter((item) =>
    `${item.plate} ${item.vehicle_type ?? ""} ${item.carrier_name ?? item.carrier_company ?? ""} ${item.default_driver_name ?? ""}`
      .toLowerCase().includes(fleetSearchTerm),
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-logo" src="/routix-logo.png" alt="Routix — Rutea, optimiza, entrega" />
        </div>
        <div className="workspace-label">OPERACIONES</div>
        <nav className="navigation" aria-label="Navegación principal">
          {isAdministrator || isDispatcher ? (
            <>
              <button className={section === "dashboard" ? "active" : ""} onClick={() => openSection("dashboard")}><span>▦</span> Dashboard</button>
              <button className={section === "routes" ? "active" : ""} onClick={() => openSection("routes")}><span>⌁</span> Creación de hoja de rutas</button>
              <button className={section === "route-monitor" ? "active" : ""} onClick={() => openSection("route-monitor")}><span>⇢</span> Monitor de rutas</button>
              <button className={section === "dock" ? "active" : ""} onClick={() => openSection("dock")}><span>▣</span> Control de andén</button>
              <button className={section === "fleet" ? "active" : ""} onClick={() => openSection("fleet")}><span>▰</span> Flota & choferes</button>
              <button className={section === "reports" ? "active" : ""} onClick={() => openSection("reports")}><span>▥</span> Reportes</button>
            </>
          ) : null}
          {isAdministrator && (
            <>
              <button className={section === "clients" ? "active" : ""} onClick={() => openSection("clients")}><span>▤</span> Clientes</button>
              <button className={section === "control-settings-units" ? "active" : ""} onClick={() => openSection("control-settings-units")}><span>▰</span> Controles de unidades</button>
              <button className={section === "control-settings-floor" ? "active" : ""} onClick={() => openSection("control-settings-floor")}><span>☑</span> Controles de piso</button>
            </>
          )}
          {isDockOperator && (
            <button className={section === "dock" ? "active" : ""} onClick={() => openSection("dock")}><span>▣</span> Control de andén</button>
          )}
          {isDriver && (
            <button className={section === "driver" ? "active" : ""} onClick={() => openSection("driver")}><span>⌁</span> Mis entregas</button>
          )}
        </nav>
        <div className="sidebar-bottom">
          <div className="avatar">{displayName.slice(0, 1).toUpperCase()}</div>
          <div className="user-summary"><strong>{displayName}</strong><small>{roleLabel}</small></div>
          <button className="logout-button" type="button" onClick={logout}>Salir</button>
        </div>
      </aside>

      <main className={`main-content ${section === "routes" ? "route-creation-view" : ""}`} id="rutas">
        <header className="topbar">
          <div className="breadcrumb">Operaciones <span>/</span> <strong>{section === "dock" ? "Control de andén" : section === "fleet" ? "Flota & choferes" : section === "reports" ? "Reportes" : section === "clients" ? "Clientes y recepción" : section === "control-settings-units" ? "Controles de unidades" : section === "control-settings-floor" ? "Controles de piso" : section === "dashboard" ? "Dashboard" : section === "driver" ? "Mis entregas" : section === "route-monitor" ? "Monitor de rutas" : section === "routes" ? "Creación de hoja de rutas" : "Remitos & rutas"}</strong></div>
          <div className="topbar-right"><span className="environment"><i /> Backend local</span><div className="avatar avatar-small">{displayName.slice(0, 1).toUpperCase()}</div><button className="logout-button" type="button" onClick={logout}>Salir</button></div>
        </header>

        {section === "routes" && (
        <>
        <section className="page-heading">
          <div>
            <div className="eyebrow">GESTIÓN DE DISTRIBUCIÓN</div>
            <h1>Creación de hoja de rutas</h1>
            <p>La creación de la hoja es el paso principal. La carga por Excel queda separada y se realiza antes de crearla.</p>
          </div>
          <button className="button button-secondary" type="button" onClick={() => openSection("routes")}>Actualizar operación</button>
        </section>

        {!routeResult && (
          <div className="content-grid route-creation-grid">
            <section className={`card route-card route-card-primary ${!canCreateRoute ? "card-disabled" : ""}`}>
              <div className="card-heading">
                <div className="icon-tile violet">⌁</div>
                <div>
                  <span className="route-primary-label">ACCIÓN PRINCIPAL</span>
                  <h2>Crear hoja de ruta</h2>
                  <p>Definí el viaje, la unidad y el chofer. Podés crearla vacía y asignar remitos pendientes después.</p>
                </div>
              </div>
              <div className="empty-route">
                <span className="empty-icon">⌁</span>
                <strong>La hoja de ruta puede empezar vacía</strong>
                <p>Completá la información del viaje para crearla; después seleccioná y asigná los remitos.</p>
              </div>
              <form className="route-form" onSubmit={createRoute}>
                <section className="route-form-section">
                  <div className="route-form-section-heading">
                    <span>01</span>
                    <div><h3>Programación y capacidad</h3><p>Indicá cuándo sale el viaje y cómo se medirá la ocupación.</p></div>
                  </div>
                  <div className="route-form-fields">
                    <ArgentineDateInput
                      label="Fecha programada del viaje *"
                      value={form.scheduledDate}
                      onChange={(scheduledDate) => {
                        setForm((current) => ({ ...current, scheduledDate }));
                        setRouteCreationError([]);
                      }}
                      disabled={busy}
                      hint="Se verificará la vigencia de los documentos para esta fecha."
                    />
                    <label>
                      Hora de inicio <em>*</em>
                      <input name="scheduledTime" type="time" value={form.scheduledTime} onChange={updateForm} disabled={busy} required />
                    </label>
                    <label className="route-form-field-wide">
                      Medida de capacidad <em>*</em>
                      <select name="occupancyMode" value={form.occupancyMode} onChange={updateForm} disabled={busy} required>
                        <option value="kg">Kilogramos (kg)</option>
                        <option value="pallets">Pallets</option>
                        <option value="volume">Metros cúbicos (m³)</option>
                      </select>
                      <small>La ruta se valida únicamente contra la medida seleccionada.</small>
                    </label>
                  </div>
                </section>
                <section className="route-form-section">
                  <div className="route-form-section-heading">
                    <span>02</span>
                    <div><h3>Empresa y equipo</h3><p>Elegí primero la empresa transportista; después seleccioná una de sus patentes y un chofer asociado.</p></div>
                  </div>
                  <div className="route-form-fields">
                    <label>
                      Empresa transportista <em>*</em>
                      <select name="carrierId" value={form.carrierId} onChange={updateCarrier} disabled={busy} required>
                        <option value="">Seleccioná una empresa transportista</option>
                        {routeCarriers.map((carrier) => <option key={carrier.id} value={carrier.id}>{carrier.name}</option>)}
                      </select>
                      {selectedCarrier && <small>{selectedCarrier.is_own_fleet ? "Flota propia" : "Empresa transportista contratada"}</small>}
                    </label>
                    <label>
                      Patente / unidad <em>*</em>
                      <select name="vehicleId" value={form.vehicleId} onChange={updateRouteVehicle} disabled={busy || !form.carrierId} required>
                        <option value="">Seleccioná una patente</option>
                        {routeVehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.vehicle_type ?? "Tipo sin informar"}</option>)}
                      </select>
                      {routeVehicle && <small>Tipo de unidad: <strong>{routeVehicle.vehicle_type ?? "No informado"}</strong> · {formatWeight(routeVehicle.max_weight_kg ?? 0)} kg · {formatWeight(routeVehicle.max_volume_m3 ?? 0)} m³ · {routeVehicle.max_pallets ?? 0} pallets</small>}
                      {routeVehicle && !hasSelectedCapacity && <small>Configurá primero la capacidad máxima en {form.occupancyMode === "kg" ? "kg" : form.occupancyMode === "pallets" ? "pallets" : "m³"} para esta unidad.</small>}
                    </label>
                    <label>
                      Chofer <em>*</em>
                      <select name="driverId" value={form.driverId} onChange={updateForm} disabled={busy || !form.carrierId} required>
                        <option value="">Seleccioná un chofer</option>
                        {routeDrivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
                      </select>
                      {routeVehicle?.default_driver_name && <small>Chofer predeterminado de la patente: {routeVehicle.default_driver_name}. Podés cambiarlo por otro de la misma empresa.</small>}
                    </label>
                  <label className="route-form-field-wide">
                    UUID del depósito de origen
                    <input name="originWarehouseId" value={form.originWarehouseId} onChange={updateForm} placeholder="Opcional" disabled={busy} />
                  </label>
                  </div>
                </section>
                {routeCreationError.length > 0 ? (
                  <div className="route-validation-message route-validation-error" role="alert">
                    <strong>No se pudo crear la hoja de ruta</strong>
                    <ul>{routeCreationError.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
                  </div>
                ) : !canCreateRoute && routeCreationBlockers.length > 0 ? (
                  <div className="route-validation-message" role="status">
                    <strong>Completá o corregí estos datos para poder crear la ruta:</strong>
                    <ul>{routeCreationBlockers.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                ) : null}
                <button className="button button-dark full-width" type="submit" disabled={!canCreateRoute || busy}>
                  {busyAction === "route" ? <span className="spinner" /> : "⌁"}
                  {busyAction === "route" ? "Generando hoja..." : "Crear hoja de ruta vacía"}
                  {busyAction !== "route" && <span className="button-arrow">→</span>}
                </button>
              </form>
            </section>

            <section className="card import-card import-card-separated" id="importacion">
              <div className="card-heading">
                <div className="icon-tile indigo">⇧</div>
                <div><h2>Carga de remitos por Excel</h2><p>Importá nuevos remitos antes de crear la hoja. Los pendientes se asignan después desde su propia sección.</p></div>
              </div>
              <button
                type="button"
                className={`dropzone ${selectedFile ? "has-file" : ""}`}
                onClick={() => fileInput.current?.click()}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  handleFile(event.dataTransfer.files[0]);
                }}
              >
                <span className="upload-icon">{selectedFile ? "✓" : "↑"}</span>
                <strong>{selectedFile ? selectedFile.name : "Arrastrá tu archivo acá"}</strong>
                <span>{selectedFile ? "Archivo listo para importar" : "o hacé clic para buscar en tu equipo"}</span>
                <small>EXCEL .XLSX · HASTA 5.000 FILAS</small>
                <input
                  ref={fileInput}
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(event) => handleFile(event.target.files?.[0])}
                  hidden
                />
              </button>
              <div className="format-hint">
                <span>ⓘ</span>
                Columnas requeridas: <code>remito_number</code>, <code>client_name</code>, <code>address</code>, <code>weight_kg</code>. También se puede importar <code>packages_count</code> (bultos) y <code>pallets_count</code> (pallets).
                Opcionales: <code>origin_warehouse_id</code>, <code>client_id</code>, <code>client_warehouse_id</code>.
              </div>
              <button className="button button-primary full-width" type="button" onClick={uploadRemitos} disabled={busy || !selectedFile || Boolean(importResult)}>
                {busyAction === "import" ? <span className="spinner" /> : "⇧"}
                {busyAction === "import" ? "Procesando..." : importResult ? "Remitos importados" : "Importar remitos"}
              </button>

              {importResult && (
                <div className="import-summary" role="status">
                  <div className="summary-check">✓</div>
                  <div>
                    <strong>{importedCount} remito{importedCount === 1 ? "" : "s"} importado{importedCount === 1 ? "" : "s"}</strong>
                    <span>{importResult.total_filas_procesadas} filas procesadas</span>
                  </div>
                </div>
              )}
              {importResult?.errores?.length > 0 && (
                <details className="row-errors">
                  <summary>{importResult.errores.length} fila(s) con observaciones</summary>
                  <ul>{importResult.errores.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
                </details>
              )}
            </section>
          </div>
        )}

        {routeResult && (
          <section className="card success-card">
            <div className="success-heading">
              <div className="success-icon">✓</div>
              <div><div className="eyebrow">DESPACHO CREADO</div><h2>La hoja de ruta está lista</h2><p>{routeResult.message}</p></div>
            </div>
            <div className="qr-result">
              <div className="qr-image-wrap">
                <img src={routeResult.qr_image} alt={`Código QR de la hoja ${routeResult.route_code}`} />
                <span>ESCANEAR PARA ABRIR LA RUTA</span>
              </div>
              <div className="qr-info">
                <span className="info-label">CÓDIGO DE RUTA</span>
                <strong className="route-code">{routeResult.route_code}</strong>
                <span className="info-label">FECHA PROGRAMADA</span>
                <code>{formatArgentineDate(routeResult.scheduled_date)}</code>
                <span className="info-label">HORA DE INICIO</span>
                <code>{String(routeResult.scheduled_time ?? "").slice(0, 5)}</code>
                <span className="info-label">IDENTIFICADOR</span>
                <code>{routeResult.route_id}</code>
                <span className="info-label">TOKEN QR</span>
                <code>{routeResult.qr_code_token}</code>
                <button className="button button-primary print-button" type="button" onClick={() => window.print()}>▣ Imprimir QR</button>
              </div>
            </div>
            <section className="route-result-assignment" aria-label="Asignación actual de la hoja de ruta">
              <div className="route-result-assignment-heading">
                <div>
                  <span className="info-label">EQUIPO ASIGNADO</span>
                  <h3>{routeResult.carrier_company ?? routeResultRow?.carrier_company ?? "Transportista sin informar"}</h3>
                </div>
                <span>{routeResultRemitos.length} remitos asignados</span>
              </div>
              <dl className="route-result-team">
                <div><dt>Camión</dt><dd>{routeResult.plate ?? routeResultRow?.plate ?? "Sin patente"}{(routeResult.vehicle_type ?? routeResultRow?.vehicle_type) ? ` · ${routeResult.vehicle_type ?? routeResultRow?.vehicle_type}` : ""}</dd></div>
                <div><dt>Chofer</dt><dd>{routeResult.driver_name ?? routeResultRow?.driver_name ?? "Sin chofer asignado"}</dd></div>
              </dl>
              <div className="route-result-remitos">
                <strong>Remitos de esta ruta</strong>
                {routeResultRemitos.length > 0 ? (
                  <ul>
                    {routeResultRemitos.map((remito) => (
                      <li key={remito.id}>
                        <span><strong>{remito.remito_number}</strong><small>{remito.client_name}{remito.address ? ` · ${remito.address}` : ""}</small></span>
                        {isAdministrator && (
                          <button
                            className="route-result-remove-remito"
                            type="button"
                            disabled={busy}
                            aria-label={`Quitar remito ${remito.remito_number} de la ruta`}
                            onClick={() => removeAssignedRemito(remito)}
                          >
                            {busyAction === `remove-remito-${remito.id}` ? "Quitando..." : "Quitar de la ruta"}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Todavía no hay remitos asignados. Seleccionalos en la lista de pendientes.</p>
                )}
              </div>
            </section>
                <div
                  className="route-assignment"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => {
                    event.preventDefault();
                    const remitoId = event.dataTransfer.getData("text/plain");
                    if (pendingRemitos.some((remito) => remito.id === remitoId)) {
                      setSelectedRemitoIds((current) =>
                        current.includes(remitoId) ? current : [...current, remitoId],
                      );
                    }
                  }}
                >
                  <p>Seleccioná varios remitos pendientes y asigná el grupo a esta hoja; también podés arrastrar remitos seleccionados hasta aquí. Para cargar remitos nuevos, usá la importación masiva de Excel.</p>
                  {hasRouteCapacity ? (
                    <div className={`capacity-summary ${projectedCapacityExceeded ? "exceeded" : ""}`} role="status" aria-live="polite">
                      <strong>
                        Capacidad disponible: {formatWeight(remainingCapacity)} {occupancyMode === "kg" ? "kg" : occupancyMode === "pallets" ? "pallets" : "m³"}
                        {" "}({remainingCapacityPercentage.toFixed(1)}%)
                      </strong>
                      <span>
                        Carga prevista: {formatWeight(projectedOccupancy)} de{" "}
                        {formatWeight(occupancyCapacity)} {occupancyMode === "kg" ? "kg" : occupancyMode === "pallets" ? "pallets" : "m³"}
                        {" "}({((projectedOccupancy / occupancyCapacity) * 100).toFixed(1)}%)
                      </span>
                      {selectedMeasureMissing && (
                        <span className="capacity-warning">
                          Hay remitos seleccionados sin {occupancyMode === "kg" ? "peso" : "volumen"} informado. Completá ese dato antes de asignarlos.
                        </span>
                      )}
                      {projectedCapacityExceeded && (
                        <span className="capacity-warning">
                          La selección supera la capacidad de {occupancyMode === "kg" ? "peso" : occupancyMode === "pallets" ? "pallets" : "volumen"} por {formatWeight(projectedOccupancy - occupancyCapacity)} {occupancyMode === "kg" ? "kg" : occupancyMode === "pallets" ? "pallets" : "m³"}. Ajustá los remitos seleccionados.
                        </span>
                      )}
                      {!projectedCapacityExceeded && !selectedMeasureMissing && (
                        <span>Podés agregar más carga o dejar la ruta con esta carga; no hace falta completar la capacidad.</span>
                      )}
                      {selectedRemitoIds.length > 0 && (
                        <span className="capacity-warning">
                          Los pedidos de última hora también se validan contra la capacidad restante del camión.
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="capacity-summary exceeded" role="status">
                      <strong>No hay una capacidad máxima válida configurada para la unidad.</strong>
                      <span>Configurá la capacidad en los datos de la unidad antes de asignar remitos.</span>
                    </div>
                  )}
                  <button
                    className="button button-primary"
                    type="button"
                    onClick={() => assignSelectedRemitos(false)}
                    disabled={
                      busy ||
                      selectedRemitoIds.length === 0 ||
                      !hasRouteCapacity ||
                      selectedMeasureMissing ||
                      projectedCapacityExceeded
                    }
                  >
                    {busyAction === "assign-remitos" ? "Validando capacidad..." : `Asignar ${selectedRemitoIds.length} remito(s) a esta ruta`}
                  </button>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => assignSelectedRemitos(true)}
                    disabled={
                      busy ||
                      selectedRemitoIds.length === 0 ||
                      !hasRouteCapacity ||
                      selectedMeasureMissing ||
                      projectedCapacityExceeded
                    }
                  >
                    {busyAction === "assign-last-minute"
                      ? "Agregando pedido..."
                      : `Agregar pedido de última hora (${selectedRemitoIds.length})`}
                  </button>
                  {assignmentFeedback && (
                    <div className="success-banner" role="status">{assignmentFeedback}</div>
                  )}
                </div>
                <button className="button button-secondary" type="button" onClick={() => {
              setImportResult(null);
              setRouteResult(null);
              setSelectedFile(null);
              setSelectedRemitoIds([]);
              setForm(initialForm);
              if (fileInput.current) fileInput.current.value = "";
            }}>Crear otro despacho</button>
          </section>
        )}

        <section className="card operations-table-card">
          <div className="card-heading">
            <div className="icon-tile indigo">▤</div>
            <div><h2>Remitos pendientes de asignación</h2><p>Seleccioná los comprobantes que quieras sumar a una ruta planificada.</p></div>
            <strong className="table-count">{selectedRemitoIds.length} seleccionados</strong>
          </div>
          {pendingRemitos.length > 0 ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead><tr><th><input aria-label="Seleccionar todos los remitos" type="checkbox" checked={pendingRemitos.length > 0 && pendingRemitos.every((item) => selectedRemitoIds.includes(item.id))} disabled={busy} onChange={(event) => setSelectedRemitoIds(event.target.checked ? pendingRemitos.map((item) => item.id) : [])} /></th><th>Número</th><th>Cliente / destino</th><th>Bultos</th><th>Pallets</th><th>Peso</th><th>Volumen</th><th>Estado</th></tr></thead>
                <tbody>{pendingRemitos.map((remito) => <tr
                  key={remito.id}
                  draggable={selectedRemitoIds.includes(remito.id)}
                  onDragStart={(event) => {
                    if (!selectedRemitoIds.includes(remito.id)) return;
                    event.dataTransfer.setData("text/plain", remito.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                >
                  <td><input aria-label={`Seleccionar remito ${remito.remito_number}`} type="checkbox" checked={selectedRemitoIds.includes(remito.id)} disabled={busy} onChange={(event) => setSelectedRemitoIds((current) => event.target.checked ? [...new Set([...current, remito.id])] : current.filter((id) => id !== remito.id))} /></td>
                  <td><strong>{remito.remito_number}</strong></td><td>{remito.client_name}<small>{remito.address}</small></td>
                  <td>{remito.packages_count ?? 0}</td><td>{remito.pallets_count ?? 0}</td><td>{remito.weight_kg ?? 0} kg</td><td>{remito.volume_m3 ?? 0} m³</td><td><span className="status-tag">{remito.status}</span></td>
                </tr>)}</tbody>
              </table>
            </div>
          ) : <div className="table-empty">No hay remitos pendientes. Cargá nuevos comprobantes mediante la importación masiva de Excel.</div>}
        </section>
        </>
        )}

        {section === "route-monitor" && (isAdministrator || isDispatcher) && (
          <RouteMonitorView
            routeRows={routeRows}
            openSection={openSection}
            routeDates={routeDates}
            setRouteDates={setRouteDates}
            onApplyDateFilter={applyRouteDateFilter}
            dateFilterBusy={routeFilterBusy}
            expandedRouteIds={expandedRouteIds}
            setExpandedRouteIds={setExpandedRouteIds}
            getStopIds={getStopIds}
            saveRouteOrder={saveRouteOrder}
            toggleRouteUrgency={toggleRouteUrgency}
            moveRouteStop={moveRouteStop}
            onSelectRoute={setSelectedRoute}
          />
        )}
        {selectedRoute && (
          <RouteDetailModal
            route={selectedRoute}
            authToken={authToken}
            canAdminister={isAdministrator}
            canOperateRoute={isDispatcher}
            onRouteUpdated={refreshRouteAfterAdministration}
            onClose={() => setSelectedRoute(null)}
          />
        )}
        {section === "driver" && isDriver && (
          <DriverDeliveriesView
            driverRoutes={driverRoutes}
            openSection={openSection}
            deliveryFeedback={deliveryFeedback}
            error={error}
            setError={setError}
            deliveryDrafts={deliveryDrafts}
            setDeliveryDrafts={setDeliveryDrafts}
            deliveryBusyId={deliveryBusyId}
            submitDeliveryResult={submitDeliveryResult}
          />
        )}
        {section === "dashboard" && (isAdministrator || isDispatcher) && (
          <DashboardOverview
            dashboardKpis={dashboardKpis}
            dashboardKpiBusy={dashboardKpiBusy}
            kpiPeriod={kpiPeriod}
            updateKpiPeriod={updateKpiPeriod}
            kpiDates={kpiDates}
            setKpiDates={setKpiDates}
            loadDashboardKpis={loadDashboardKpis}
            openSection={openSection}
          />
        )}
        {section === "dock" && (
          <section className="section-view">
            <div className="page-heading"><div><div className="eyebrow">SALIDA SEGURA</div><h1>Control de andén</h1><p>El operador confirma VTV, seguro y licencia; si detecta un desvío, genera un informe y reemplaza el recurso rechazado.</p></div></div>
            <form className="card dock-search" onSubmit={searchDockByPlate}>
              <div className="card-heading">
                <div className="icon-tile indigo">⌕</div>
                <div><h2>Buscar despacho</h2><p>Ingresá la patente para revisar documentación y controles de salida.</p></div>
              </div>
              <div className="dock-search-controls">
                <label>Patente del vehículo<input value={dockPlate} onChange={(event) => setDockPlate(event.target.value.toUpperCase())} placeholder="Ej. AB123CD" maxLength={20} /></label>
                <button className="button button-primary" type="submit" disabled={dockBusy}>{dockBusy ? "Buscando..." : "Buscar despacho"}</button>
              </div>
            </form>
            {dockFeedback && <div className={dockFeedbackError ? "error-banner" : "success-banner"} role="status">{dockFeedback}</div>}
            <div className="dock-candidates">
              {dockCandidates.map((candidate) => {
                const auditStatus = candidate.auditResult?.status ?? candidate.dispatch_audit_status;
                const hasPendingRemitoAdjustment = (candidate.remitos ?? []).some(
                  (remito) => remito.pending_adjustment,
                );
                const capacityValue = candidate.occupancy_mode === "kg"
                  ? Number(candidate.max_weight_kg)
                  : candidate.occupancy_mode === "pallets"
                    ? Number(candidate.max_pallets)
                    : Number(candidate.max_volume_m3);
                const occupiedValue = candidate.occupancy_mode === "kg"
                  ? Number(candidate.route_weight_kg)
                  : candidate.occupancy_mode === "pallets"
                    ? Number(candidate.route_pallets_count)
                    : Number(candidate.route_volume_m3);
                const capacityValid =
                  capacityValue > 0 && occupiedValue <= capacityValue;
                const legalChecks = dockLegalChecks[candidate.route_id] ?? {};
                const legalFields = ["vtv", "insurance", "license"];
                const legalControlsComplete = legalFields.every(
                  (field) => typeof legalChecks[field] === "boolean",
                );
                const legalNonconformity = legalFields.some(
                  (field) => legalChecks[field] === false,
                );
                const legalControlsPassed =
                  legalControlsComplete && legalFields.every((field) => legalChecks[field]);
                const legalDocumentsCurrent =
                  candidate.vtv_valid === true &&
                  candidate.insurance_valid === true &&
                  candidate.license_valid === true;
                const legalDocumentBlockers = [
                  candidate.vtv_valid !== true && "La VTV está vencida o no tiene vencimiento informado para la fecha del viaje.",
                  candidate.insurance_valid !== true && "El seguro está vencido o no tiene vencimiento informado para la fecha del viaje.",
                  candidate.license_valid !== true && "La licencia está vencida o no tiene vencimiento informado para la fecha del viaje.",
                ].filter(Boolean);
                const nonconformityReports = candidate.nonconformity_reports ?? [];
                const hasCompletedDeliveries = (candidate.remitos ?? []).some(
                  (remito) => ["entregado", "parcial"].includes(remito.status),
                );
                const routeAllowsLegalCheck =
                  candidate.route_status === "planificada" ||
                  (candidate.route_status === "en_curso" && !hasCompletedDeliveries);
                const latestNonconformityReport = nonconformityReports[0];
                const vehicleMustChange = Boolean(
                  latestNonconformityReport &&
                    (!latestNonconformityReport.vtv_valid ||
                      !latestNonconformityReport.insurance_valid) &&
                    latestNonconformityReport.vehicle_id === candidate.vehicle_id,
                );
                const driverMustChange = Boolean(
                  latestNonconformityReport &&
                    !latestNonconformityReport.license_valid &&
                    latestNonconformityReport.driver_user_id === candidate.driver_user_id,
                );
                const replacementRequired = vehicleMustChange || driverMustChange;
                const legalChecksLockReason = replacementRequired
                  ? "Reemplazá el recurso no conforme para volver a verificar."
                  : !routeAllowsLegalCheck
                    ? hasCompletedDeliveries
                      ? "La ruta ya tiene entregas confirmadas; no se puede reemplazar la asignación."
                      : "La ruta ya no está en una etapa que permita cambiar la asignación."
                    : "";
                const legalChecksDisabled =
                  dockBusy ||
                  !routeAllowsLegalCheck ||
                  replacementRequired;
                const hasMatchingNonconformityReport = nonconformityReports.some(
                  (report) =>
                    report.vehicle_id === candidate.vehicle_id &&
                    report.driver_user_id === candidate.driver_user_id &&
                    report.vtv_valid === legalChecks.vtv &&
                    report.insurance_valid === legalChecks.insurance &&
                    report.license_valid === legalChecks.license,
                );
                const vehicleControlsReady = vehicleControlDefinitions.every(
                  (control) =>
                    !control.is_required ||
                    Boolean(vehicleControlValues[control.id]),
                );
                const dispatchValid =
                  legalControlsPassed &&
                  legalDocumentsCurrent &&
                  routeAllowsLegalCheck &&
                  !replacementRequired &&
                  capacityValid &&
                  vehicleControlsReady;
                const dispatchBlockers = [
                  !legalControlsComplete
                   ? "Indicá si la VTV, el seguro y la licencia están conformes."
                   : legalNonconformity
                     ? "Hay documentación marcada como no conforme; registrá el informe y reemplazá el recurso rechazado."
                     : "",
                  ...legalDocumentBlockers,
                  !routeAllowsLegalCheck && legalChecksLockReason,
                  replacementRequired && legalChecksLockReason,
                  !capacityValid
                   ? capacityValue <= 0
                     ? "Configurá una capacidad válida para la unidad."
                     : `La carga excede la capacidad: ${occupiedValue} de ${capacityValue} ${candidate.occupancy_mode}.`
                   : "",
                  !vehicleControlsReady && "Completá todos los controles obligatorios del vehículo.",
                  hasPendingRemitoAdjustment && "Confirmá las correcciones pendientes de remitos antes de continuar.",
                ].filter(Boolean);
                return (
                <article className="card dock-card" key={candidate.route_id}>
                  <header><div><span className="eyebrow">{candidate.route_code} · {formatArgentineDate(candidate.scheduled_date)}</span><h2>{candidate.plate} · {candidate.driver_name ?? "Sin chofer"}</h2><p>{candidate.carrier_company ?? "Transportista sin informar"} · {candidate.vehicle_type ?? "Vehículo"}</p></div><span className={`dock-status ${!replacementRequired && (auditStatus === "aprobado" || (!auditStatus && dispatchValid)) ? "good" : "blocked"}`}>{replacementRequired ? "BLOQUEADO · NO CONFORMIDAD" : auditStatus === "aprobado" ? "SALIDA APROBADA" : auditStatus === "en_espera_segundo_control" ? "ESPERANDO SEGUNDO OPERADOR" : candidate.checkInResult?.success ? "CHECK-IN · CONTROL PENDIENTE" : dispatchValid ? "DOCUMENTOS VIGENTES" : "BLOQUEADO"}</span></header>
                  <div className="dock-validations">
                    <LegalDocumentCheck
                      routeId={candidate.route_id}
                      label="VTV"
                      date={`Vencimiento: ${candidate.vtv_expiration_date ? formatArgentineDate(candidate.vtv_expiration_date) : "no informado"}`}
                      value={legalChecks.vtv}
                      disabled={legalChecksDisabled}
                      disabledReason={legalChecksLockReason}
                      onChange={(value) => setDockLegalChecks((current) => ({
                        ...current,
                        [candidate.route_id]: { ...legalChecks, vtv: value },
                      }))}
                    />
                    <LegalDocumentCheck
                      routeId={candidate.route_id}
                      label="Seguro"
                      date={`Vencimiento: ${candidate.insurance_expiration_date ? formatArgentineDate(candidate.insurance_expiration_date) : "no informado"}`}
                      value={legalChecks.insurance}
                      disabled={legalChecksDisabled}
                      disabledReason={legalChecksLockReason}
                      onChange={(value) => setDockLegalChecks((current) => ({
                        ...current,
                        [candidate.route_id]: { ...legalChecks, insurance: value },
                      }))}
                    />
                    <LegalDocumentCheck
                      routeId={candidate.route_id}
                      label="Licencia"
                      date={`Vencimiento: ${candidate.license_expiration_date ? formatArgentineDate(candidate.license_expiration_date) : "no informado"}`}
                      value={legalChecks.license}
                      disabled={legalChecksDisabled}
                      disabledReason={legalChecksLockReason}
                      onChange={(value) => setDockLegalChecks((current) => ({
                        ...current,
                        [candidate.route_id]: { ...legalChecks, license: value },
                      }))}
                    />
                    <ValidationCard
                      label={candidate.occupancy_mode === "kg" ? "Peso" : candidate.occupancy_mode === "pallets" ? "Pallets" : "Ocupación m³"}
                      valid={capacityValid}
                      date={`${formatWeight(occupiedValue)} / ${formatWeight(capacityValue)} ${candidate.occupancy_mode === "kg" ? "kg" : candidate.occupancy_mode === "pallets" ? "pallets" : "m³"}`}
                    />
                  </div>
                  {legalNonconformity && !replacementRequired && (
                    <section className="dock-nonconformity-editor">
                      <strong>Desvíos detectados</strong>
                      <ul>
                        {legalChecks.vtv === false && <li>VTV: el operador la marcó como no conforme.</li>}
                        {legalChecks.insurance === false && <li>Seguro: el operador lo marcó como no conforme.</li>}
                        {legalChecks.license === false && <li>Licencia del chofer: el operador la marcó como no conforme.</li>}
                      </ul>
                      <label>
                        Comentarios sobre el motivo
                        <textarea
                          value={dockLegalComments[candidate.route_id] ?? ""}
                          maxLength={4000}
                          onChange={(event) => setDockLegalComments((current) => ({
                            ...current,
                            [candidate.route_id]: event.target.value,
                          }))}
                          placeholder="Explicá el motivo del rechazo, por ejemplo, documento físico no presentado."
                        />
                      </label>
                      {hasMatchingNonconformityReport ? (
                        <p>El informe de esta verificación ya está registrado en los resultados.</p>
                      ) : (
                        <button
                          className="button button-primary"
                          type="button"
                          disabled={
                            dockBusy ||
                            !legalControlsComplete ||
                            !dockLegalComments[candidate.route_id]?.trim() ||
                            !routeAllowsLegalCheck
                          }
                          onClick={() => createDockNonconformityReport(candidate, legalChecks)}
                        >
                          Generar informe de no conformidad
                        </button>
                      )}
                    </section>
                  )}
                  {replacementRequired && (
                    <section className="dock-replacement-form">
                      <strong>Reemplazar unidad o chofer rechazados</strong>
                      <p>El informe queda asociado a la empresa y a los recursos que se presentaron. Elegí la empresa transportista, una patente y un chofer conformes para continuar con esta misma ruta.</p>
                      {(() => {
                        const assignment = dockReplacementAssignments[candidate.route_id] ?? {};
                        const currentVehicle = fleetData.vehicles.find(
                          (vehicle) => vehicle.id === candidate.vehicle_id,
                        );
                        const currentCarrierId = candidate.carrier_id ?? currentVehicle?.carrier_id ?? "";
                        const selectedCarrierId =
                          assignment.carrier_id ?? (vehicleMustChange ? "" : currentCarrierId);
                        const selectedVehicleId =
                          assignment.vehicle_id ?? (vehicleMustChange ? "" : candidate.vehicle_id);
                        const selectedVehicle = fleetData.vehicles.find(
                          (vehicle) =>
                            vehicle.id === selectedVehicleId &&
                            vehicle.carrier_id === selectedCarrierId &&
                            vehicle.is_active,
                        );
                        const compatibleDrivers = fleetData.drivers.filter(
                          (driver) =>
                            driver.is_active &&
                            driver.carrier_id === selectedCarrierId &&
                            (!driverMustChange ||
                              driver.id !== latestNonconformityReport.driver_user_id),
                        );
                        const currentDriver = fleetData.drivers.find(
                          (driver) =>
                            driver.id === candidate.driver_user_id &&
                            driver.carrier_id === selectedCarrierId &&
                            driver.is_active,
                        );
                        const defaultDriver = fleetData.drivers.find(
                          (driver) =>
                            driver.id === selectedVehicle?.default_driver_id &&
                            driver.carrier_id === selectedCarrierId &&
                            driver.is_active &&
                            (!driverMustChange ||
                              driver.id !== latestNonconformityReport.driver_user_id),
                        );
                        const selectedDriverId =
                          assignment.driver_user_id ??
                          (driverMustChange ? "" : currentDriver?.id ?? defaultDriver?.id ?? "");
                        const replacementCapacityOptions = selectedVehicle
                          ? [
                              {
                                value: "kg",
                                label: "Kilogramos (kg)",
                                capacity: Number(selectedVehicle.max_weight_kg ?? 0),
                                load: Number(candidate.route_weight_kg ?? 0),
                              },
                              {
                                value: "pallets",
                                label: "Pallets",
                                capacity: Number(selectedVehicle.max_pallets ?? 0),
                                load: Number(candidate.route_pallets_count ?? 0),
                              },
                              {
                                value: "volume",
                                label: "Metros cúbicos (m³)",
                                capacity: Number(selectedVehicle.max_volume_m3 ?? 0),
                                load: Number(candidate.route_volume_m3 ?? 0),
                              },
                            ].filter((mode) => mode.capacity > 0)
                          : [];
                        const selectedOccupancyMode =
                          assignment.occupancy_mode ??
                          (replacementCapacityOptions.some(
                            (mode) => mode.value === candidate.occupancy_mode,
                          )
                            ? candidate.occupancy_mode
                            : replacementCapacityOptions[0]?.value ?? candidate.occupancy_mode);
                        const replacementCapacityMode = replacementCapacityOptions.find(
                          (mode) => mode.value === selectedOccupancyMode,
                        );
                        const scheduledDate = String(candidate.scheduled_date ?? "").slice(0, 10);
                        const replacementDriver = compatibleDrivers.find(
                          (driver) => driver.id === selectedDriverId,
                        );
                        const replacementDocumentBlockers = [
                          (selectedVehicle &&
                            (!selectedVehicle.vtv_expiration_date ||
                            String(selectedVehicle.vtv_expiration_date).slice(0, 10) < scheduledDate) &&
                            "La VTV de la unidad elegida no está vigente para la fecha del viaje."),
                          (selectedVehicle &&
                            (!selectedVehicle.insurance_expiration_date ||
                            String(selectedVehicle.insurance_expiration_date).slice(0, 10) < scheduledDate) &&
                            "El seguro de la unidad elegida no está vigente para la fecha del viaje."),
                          (selectedDriverId &&
                            (!replacementDriver?.license_expiration_date ||
                            String(replacementDriver.license_expiration_date).slice(0, 10) < scheduledDate) &&
                            "La licencia del chofer elegido no está vigente para la fecha del viaje."),
                          selectedVehicle &&
                            (!replacementCapacityMode ||
                              !replacementCapacityOptions.some((mode) => mode.value === selectedOccupancyMode)) &&
                            "La unidad elegida no tiene capacidad configurada en kg, pallets o m³.",
                          replacementCapacityMode &&
                            replacementCapacityMode.load > replacementCapacityMode.capacity &&
                            `La carga supera la capacidad de ${replacementCapacityMode.label}.`,
                        ].filter(Boolean);
                        const vehicleOptions = fleetData.vehicles.filter(
                          (vehicle) =>
                            vehicle.carrier_id === selectedCarrierId &&
                            vehicle.is_active &&
                            (!vehicleMustChange ||
                              vehicle.id !== latestNonconformityReport.vehicle_id),
                        );
                        const driverOptions = compatibleDrivers.filter(
                          (driver) =>
                            !driverMustChange ||
                            driver.id !== latestNonconformityReport.driver_user_id,
                        );
                        return (
                          <div className="dock-assignment-fields">
                            <label>
                              Empresa transportista *
                              <select
                                value={selectedCarrierId}
                                disabled={dockBusy}
                                onChange={(event) => {
                                  const nextCarrierId = event.target.value;
                                  const retainedDriver = fleetData.drivers.find(
                                    (driver) =>
                                      driver.id === candidate.driver_user_id &&
                                      driver.carrier_id === nextCarrierId &&
                                      driver.is_active &&
                                      (!driverMustChange ||
                                        driver.id !== latestNonconformityReport.driver_user_id),
                                  );
                                  setDockReplacementAssignments((current) => ({
                                    ...current,
                                    [candidate.route_id]: {
                                      carrier_id: nextCarrierId,
                                      vehicle_id: "",
                                      driver_user_id: retainedDriver?.id ?? "",
                                      occupancy_mode: undefined,
                                    },
                                  }));
                                }}
                              >
                                <option value="">Seleccionar empresa transportista</option>
                                {fleetData.carriers
                                  .filter((carrier) => carrier.is_active)
                                  .map((carrier) => (
                                    <option key={carrier.id} value={carrier.id}>{carrier.name}</option>
                                  ))}
                              </select>
                            </label>
                            <label>
                              Patente / unidad{vehicleMustChange ? " *" : ""}
                              <select
                                value={selectedVehicle?.id ?? ""}
                                disabled={dockBusy || !selectedCarrierId}
                                onChange={(event) => {
                                  const nextVehicle = fleetData.vehicles.find(
                                    (vehicle) => vehicle.id === event.target.value,
                                  );
                                  const nextDrivers = fleetData.drivers.filter(
                                    (driver) =>
                                      driver.is_active &&
                                      driver.carrier_id === selectedCarrierId &&
                                      (!driverMustChange ||
                                        driver.id !== latestNonconformityReport.driver_user_id),
                                  );
                                  const retainedDriver = nextDrivers.find(
                                    (driver) => driver.id === selectedDriverId,
                                  );
                                  const nextDefaultDriver = nextDrivers.find(
                                    (driver) => driver.id === nextVehicle?.default_driver_id,
                                  );
                                  const nextCapacityOptions = [
                                    ["kg", Number(nextVehicle?.max_weight_kg ?? 0)],
                                    ["pallets", Number(nextVehicle?.max_pallets ?? 0)],
                                    ["volume", Number(nextVehicle?.max_volume_m3 ?? 0)],
                                  ].filter(([, capacity]) => capacity > 0);
                                  const nextOccupancyMode = nextCapacityOptions.some(
                                    ([mode]) => mode === candidate.occupancy_mode,
                                  )
                                    ? candidate.occupancy_mode
                                    : nextCapacityOptions[0]?.[0];
                                  setDockReplacementAssignments((current) => ({
                                    ...current,
                                    [candidate.route_id]: {
                                      ...assignment,
                                      carrier_id: selectedCarrierId,
                                      vehicle_id: event.target.value,
                                      driver_user_id:
                                        retainedDriver?.id ?? nextDefaultDriver?.id ?? "",
                                      occupancy_mode: nextOccupancyMode,
                                    },
                                  }));
                                }}
                              >
                                <option value="">Seleccionar patente</option>
                                {vehicleOptions.map((vehicle) => (
                                  <option key={vehicle.id} value={vehicle.id}>{vehicle.plate} · {vehicle.vehicle_type}</option>
                                ))}
                              </select>
                              {selectedVehicle && <small>Tipo de unidad: {selectedVehicle.vehicle_type}</small>}
                            </label>
                            <label>
                              Chofer{driverMustChange ? " (requerido)" : ""}
                              <select
                                value={selectedDriverId}
                                disabled={dockBusy || !selectedVehicle}
                                onChange={(event) => setDockReplacementAssignments((current) => ({
                                  ...current,
                                  [candidate.route_id]: {
                                    ...assignment,
                                    carrier_id: selectedCarrierId,
                                    vehicle_id: selectedVehicleId,
                                    driver_user_id: event.target.value,
                                  },
                                }))}
                              >
                                <option value="">Seleccionar chofer</option>
                                {driverOptions.map((driver) => (
                                  <option key={driver.id} value={driver.id}>{driver.name}</option>
                                ))}
                              </select>
                            </label>
                            <label>
                              Medida de capacidad de la ruta *
                              <select
                                value={selectedOccupancyMode}
                                disabled={dockBusy || !selectedVehicle || replacementCapacityOptions.length === 0}
                                onChange={(event) => setDockReplacementAssignments((current) => ({
                                  ...current,
                                  [candidate.route_id]: {
                                    ...assignment,
                                    carrier_id: selectedCarrierId,
                                    vehicle_id: selectedVehicleId,
                                    driver_user_id: selectedDriverId,
                                    occupancy_mode: event.target.value,
                                  },
                                }))}
                              >
                                {replacementCapacityOptions.map((mode) => (
                                  <option key={mode.value} value={mode.value}>{mode.label} · {formatWeight(mode.capacity)} máximo</option>
                                ))}
                                {replacementCapacityOptions.length === 0 && <option value="">Sin capacidad configurada</option>}
                              </select>
                            </label>
                            {replacementDocumentBlockers.length > 0 && (
                              <div className="route-validation-message route-validation-error" role="alert">
                                <strong>La asignación no está lista</strong>
                                <ul>{replacementDocumentBlockers.map((item) => <li key={item}>{item}</li>)}</ul>
                              </div>
                            )}
                            <button
                              className="button button-primary"
                              type="button"
                              disabled={
                                dockBusy ||
                                !selectedCarrierId ||
                                !selectedVehicleId ||
                                !selectedDriverId ||
                                replacementDocumentBlockers.length > 0 ||
                                (vehicleMustChange && selectedVehicleId === latestNonconformityReport.vehicle_id) ||
                                (driverMustChange && selectedDriverId === latestNonconformityReport.driver_user_id)
                              }
                              onClick={() => replaceDockAssignment(candidate)}
                            >
                              {dockBusy ? "Guardando..." : "Guardar nueva asignación"}
                            </button>
                          </div>
                        );
                      })()}
                    </section>
                  )}
                  {legalChecksDisabled && !replacementRequired && candidate.route_status !== "planificada" && (
                    <p className="dock-message">Los controles VTV, seguro y licencia están cerrados porque el despacho ya inició. Esta ruta no puede volver a salir del andén como una nueva asignación.</p>
                  )}
                  {!legalChecksDisabled && legalDocumentBlockers.length > 0 && (
                    <div className="route-validation-message route-validation-error" role="alert">
                      <strong>La salida está bloqueada por documentación</strong>
                      <ul>{legalDocumentBlockers.map((item) => <li key={item}>{item}</li>)}</ul>
                    </div>
                  )}
                  <section className="dock-remitos" aria-label={`Detalle de mercadería ${candidate.route_code}`}>
                    <div className="dock-remitos-heading">
                      <strong>Mercadería por remito</strong>
                      <span>{candidate.remitos?.length ?? 0} remitos</span>
                    </div>
                    {(candidate.remitos ?? []).length > 0 ? (
                      <div className="table-scroll">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Remito</th>
                              <th>Cliente / destino</th>
                              <th>Kilos</th>
                              <th>Bultos</th>
                              <th>Pallets</th>
                              {candidate.occupancy_mode === "volume" && <th>Volumen (m³)</th>}
                              <th>Corrección</th>
                            </tr>
                          </thead>
                          <tbody>
                            {candidate.remitos.map((remito) => {
                              const draft = dockRemitoDrafts[remito.id];
                              const adjustment = remito.pending_adjustment;
                              const alreadyApproved = auditStatus === "aprobado";
                              const canEditRemito =
                                currentUser.role !== "chofer" &&
                                candidate.route_status === "planificada" &&
                                !alreadyApproved;
                              const canApproveAdjustment =
                                adjustment &&
                                adjustment.requested_by !== currentUser.id &&
                                canEditRemito;
                              return (
                                <Fragment key={remito.id}>
                                  <tr>
                                    <td><strong>{remito.remito_number}</strong></td>
                                    <td>
                                      {remito.client_name}
                                      {remito.address && <small className="dock-remito-address">{remito.address}</small>}
                                    </td>
                                    <td>{formatWeight(remito.weight_kg ?? 0)} kg</td>
                                    <td>{remito.packages_count ?? 0}</td>
                                    <td>{remito.pallets_count ?? 0}</td>
                                    {candidate.occupancy_mode === "volume" && (
                                      <td>{formatWeight(remito.volume_m3 ?? 0)} m³</td>
                                    )}
                                    <td>
                                      {adjustment ? (
                                        <span className="status-tag inactive">Pendiente de confirmación</span>
                                      ) : (
                                        <button
                                          className="button button-secondary"
                                          type="button"
                                          disabled={!canEditRemito || dockBusy}
                                          onClick={() => setDockRemitoDrafts((current) => ({
                                            ...current,
                                            [remito.id]: {
                                              weight_kg: String(remito.weight_kg ?? 0),
                                              packages_count: String(remito.packages_count ?? 0),
                                              pallets_count: String(remito.pallets_count ?? 0),
                                              volume_m3: String(remito.volume_m3 ?? 0),
                                              reason: "",
                                            },
                                          }))}
                                        >
                                          Corregir carga
                                        </button>
                                      )}
                                    </td>
                                  </tr>
                                  {adjustment && (
                                    <tr>
                                      <td colSpan={candidate.occupancy_mode === "volume" ? 7 : 6}>
                                        <div className="dock-adjustment-proposal">
                                          <div>
                                            <strong>Corrección propuesta por {adjustment.requested_by_name ?? "otro operador"}</strong>
                                            <small>Motivo: {adjustment.reason}</small>
                                            <small>
                                              Propuesto: {formatWeight(adjustment.proposed_values.weight_kg)} kg ·
                                              {adjustment.proposed_values.packages_count} bultos ·
                                              {adjustment.proposed_values.pallets_count} pallets ·
                                              {formatWeight(adjustment.proposed_values.volume_m3)} m³
                                            </small>
                                            {canApproveAdjustment ? (
                                              <button
                                                className="button button-primary"
                                                type="button"
                                                disabled={dockBusy}
                                                onClick={() => approveDockRemitoAdjustment(candidate, remito)}
                                              >
                                                Confirmar corrección
                                              </button>
                                            ) : (
                                              <small>Debe confirmarla un operador distinto al solicitante.</small>
                                            )}
                                          </div>
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                  {draft && (
                                    <tr>
                                      <td colSpan={candidate.occupancy_mode === "volume" ? 7 : 6}>
                                        <div className="dock-adjustment-editor">
                                          <label>Kilos<input type="number" min="0" max="99999999.99" step="0.01" value={draft.weight_kg} onChange={(event) => setDockRemitoDrafts((current) => ({ ...current, [remito.id]: { ...draft, weight_kg: event.target.value } }))} /></label>
                                          <label>Bultos<input type="number" min="0" step="1" value={draft.packages_count} onChange={(event) => setDockRemitoDrafts((current) => ({ ...current, [remito.id]: { ...draft, packages_count: event.target.value } }))} /></label>
                                          <label>Pallets<input type="number" min="0" step="1" value={draft.pallets_count} onChange={(event) => setDockRemitoDrafts((current) => ({ ...current, [remito.id]: { ...draft, pallets_count: event.target.value } }))} /></label>
                                          <label>Volumen (m³)<input type="number" min="0" max="99999999.99" step="0.001" value={draft.volume_m3} onChange={(event) => setDockRemitoDrafts((current) => ({ ...current, [remito.id]: { ...draft, volume_m3: event.target.value } }))} /></label>
                                          <label className="dock-adjustment-reason">Motivo<input value={draft.reason} maxLength={2000} onChange={(event) => setDockRemitoDrafts((current) => ({ ...current, [remito.id]: { ...draft, reason: event.target.value } }))} placeholder="Describí el motivo de la corrección" /></label>
                                          <div className="dock-adjustment-actions">
                                            <button className="button button-primary" type="button" disabled={dockBusy} onClick={() => saveDockRemitoAdjustment(candidate, remito)}>Guardar corrección</button>
                                            <button className="button button-secondary" type="button" disabled={dockBusy} onClick={() => setDockRemitoDrafts((current) => { const next = { ...current }; delete next[remito.id]; return next; })}>Cancelar</button>
                                          </div>
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                </Fragment>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="dock-remitos-empty">Esta hoja de ruta todavía no tiene remitos asignados.</p>
                    )}
                  </section>
                  {vehicleControlDefinitions.length > 0 && (
                    <div className="configurable-controls">
                      <strong>Controles configurables del vehículo</strong>
                      <div className="configurable-control-grid">
                        {vehicleControlDefinitions.map((control) => control.value_type === "date" ? (
                          <ArgentineDateInput
                            key={control.id}
                            label={`${control.label}${control.is_required ? " *" : ""}`}
                            value={vehicleControlValues[control.id] ?? ""}
                            onChange={(value) => setVehicleControlValues((current) => ({ ...current, [control.id]: value }))}
                          />
                        ) : (
                          <label key={control.id}>
                            {control.label}{control.is_required ? " *" : ""}
                            {control.value_type === "boolean" ? (
                              <select
                                value={vehicleControlValues[control.id] ?? ""}
                                onChange={(event) => setVehicleControlValues((current) => ({ ...current, [control.id]: event.target.value }))}
                              >
                                <option value="">Seleccionar</option>
                                <option value="true">Sí / Conforme</option>
                                <option value="false">No / No conforme</option>
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={vehicleControlValues[control.id] ?? ""}
                                maxLength={2000}
                                onChange={(event) => setVehicleControlValues((current) => ({ ...current, [control.id]: event.target.value }))}
                              />
                            )}
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="dock-footer"><span>Carga: {candidate.route_weight_kg} kg · {candidate.route_volume_m3} m³</span><button className="button button-primary" type="button" disabled={dockBusy || !dispatchValid || candidate.checkInResult?.success || auditStatus === "en_espera_segundo_control" || hasPendingRemitoAdjustment} onClick={() => checkInCandidate(candidate)}>Registrar control de salida</button></div>
                  {!candidate.checkInResult?.success && dispatchBlockers.length > 0 && (
                    <div className="dock-blocker-message" role="status">
                      <strong>Para habilitar el control de salida:</strong>
                      <ul>{dispatchBlockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
                    </div>
                  )}
                  {hasPendingRemitoAdjustment && <p className="dock-message">Confirmá las correcciones pendientes con otro operador antes de continuar el control de salida.</p>}
                  {candidate.checkInResult?.message && <p className="dock-message">{candidate.checkInResult.message}</p>}
                  {(candidate.checkInResult?.success || auditStatus === "en_espera_segundo_control") && <div className="audit-controls">
                    <div className="configured-audit-mode">
                      <strong>Control de carga según cliente</strong>
                      <span>{candidate.dispatch_control_mode === "doble_control" ? "Doble control (dos operadores)" : "Control único"}</span>
                    </div>
                    <section className="dock-cargo-verification">
                      <div>
                        <h3>Control de mercadería a salir</h3>
                        <p>Verificá que cada remito y su peso coincidan con la carga física antes de habilitar la ruta.</p>
                      </div>
                      <div className="dock-cargo-remito-list">
                        {(candidate.remitos ?? []).map((remito) => {
                          const checkedIds = verifiedCargoRemitos[candidate.route_id] ?? [];
                          const checked = checkedIds.includes(remito.id);
                          return (
                            <label key={remito.id} className="dock-cargo-remito">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={dockBusy || candidate.auditResult?.status === "aprobado"}
                                onChange={(event) => setVerifiedCargoRemitos((current) => {
                                  const currentIds = current[candidate.route_id] ?? [];
                                  return {
                                    ...current,
                                    [candidate.route_id]: event.target.checked
                                      ? [...currentIds, remito.id]
                                      : currentIds.filter((id) => id !== remito.id),
                                  };
                                })}
                              />
                              <span><strong>Remito {remito.remito_number}</strong><small>{formatWeight(remito.weight_kg ?? 0)} kg · {remito.client_name}</small></span>
                            </label>
                          );
                        })}
                      </div>
                      <label className="dock-load-condition">
                        <input
                          type="checkbox"
                          checked={loadConditionConfirmed[candidate.route_id] === true}
                          disabled={dockBusy || candidate.auditResult?.status === "aprobado"}
                          onChange={(event) => setLoadConditionConfirmed((current) => ({
                            ...current,
                            [candidate.route_id]: event.target.checked,
                          }))}
                        />
                        <span>Confirmo que el estado general de la carga es conforme y segura para salir.</span>
                      </label>
                    </section>
                    {cargoControlDefinitions.length > 0 && <strong>Controles de carga</strong>}
                    {cargoControlDefinitions.map((control) => (
                      <ControlAnswerInput
                        key={control.id}
                        control={control}
                        value={cargoControlValues[control.id]}
                        onChange={(value) => setCargoControlValues((current) => ({ ...current, [control.id]: value }))}
                      />
                    ))}
                    {dockControlDefinitions.length > 0 && <strong>Controles de andén</strong>}
                    {dockControlDefinitions.map((control) => (
                      <ControlAnswerInput
                        key={control.id}
                        control={control}
                        value={dockControlValues[control.id]}
                        onChange={(value) => setDockControlValues((current) => ({ ...current, [control.id]: value }))}
                      />
                    ))}
                    <button
                      className="button button-primary"
                      type="button"
                      disabled={
                        dockBusy ||
                        hasPendingRemitoAdjustment ||
                        auditStatus === "aprobado" ||
                        (candidate.remitos ?? []).length === 0 ||
                        (candidate.remitos ?? []).some((remito) =>
                          !(verifiedCargoRemitos[candidate.route_id] ?? []).includes(remito.id),
                        ) ||
                        loadConditionConfirmed[candidate.route_id] !== true ||
                        [...cargoControlDefinitions, ...dockControlDefinitions].some((control) => control.is_required && !(control.category === "dock" ? dockControlValues[control.id] : cargoControlValues[control.id]))
                      }
                      onClick={() => recordDispatchAudit(candidate)}
                    >
                      {auditStatus === "en_espera_segundo_control"
                        ? "Confirmar segundo control de mercadería"
                        : "Confirmar mercadería y habilitar ruta"}
                    </button>
                    {auditStatus === "en_espera_segundo_control" && <small>La ruta seguirá planificada hasta que otro operador verifique la mercadería y complete el segundo control.</small>}
                  </div>}
                  {candidate.auditResult?.message && <p className="audit-message">{candidate.auditResult.message}</p>}
                </article>
                );
              })}
            </div>
          </section>
        )}

        {section === "fleet" && (
          <section className="section-view">
            <div className="page-heading"><div><div className="eyebrow">RECURSOS OPERATIVOS</div><h1>Flota & choferes</h1><p>Administrá tipos de camión, empresas de transporte, choferes y unidades.</p></div><button className="button button-secondary" onClick={() => openSection("fleet")}>Actualizar</button></div>
            {error && <div className="error-banner" role="alert">{error}<button type="button" onClick={() => setError("")} aria-label="Cerrar">×</button></div>}
            {fleetFeedback && <div className="success-banner" role="status">{fleetFeedback}</div>}
            <nav className="fleet-tabs" aria-label="Apartados de flota">
              {[
                ["types", "Tipos de camión"],
                ["carriers", "Empresas de transporte"],
                ["drivers", "Choferes"],
                ["vehicles", "Unidades"],
              ].map(([tab, label]) => (
                <button
                  className={fleetTab === tab ? "active" : ""}
                  type="button"
                  key={tab}
                  aria-current={fleetTab === tab ? "page" : undefined}
                  onClick={() => { setFleetTab(tab); setFleetSearch(""); }}
                >
                  {label}
                </button>
              ))}
            </nav>

            <section className={`card clients-form-card fleet-form-card ${isAdministrator ? "" : "fleet-form-card-readonly"}`} ref={fleetFormRef}>
              <div className="card-heading">
                <div className="icon-tile indigo">
                  {fleetTab === "types" ? "▰" : fleetTab === "carriers" ? "▣" : fleetTab === "drivers" ? "♙" : "▰"}
                </div>
                <div>
                  <h2>
                    {fleetTab === "types"
                      ? "Nuevo tipo de camión"
                      : fleetTab === "carriers"
                        ? editingCarrierId ? "Editar empresa de transporte" : "Nueva empresa de transporte"
                        : fleetTab === "drivers"
                          ? editingDriverId ? "Editar chofer" : "Nuevo chofer"
                          : editingVehicleId ? "Editar unidad" : "Nueva unidad"}
                  </h2>
                  <p>
                    {fleetTab === "types"
                      ? "Configurá una o más medidas de capacidad; la ruta controla únicamente la medida seleccionada."
                      : fleetTab === "carriers"
                        ? "Registrá empresas transportistas y definí si corresponde a flota propia."
                        : fleetTab === "drivers"
                          ? "Completá los datos del chofer y su empresa de transporte."
                          : "Asociá la patente a un tipo de camión, transportista y documentación vigente."}
                  </p>
                </div>
              </div>
              {fleetTab === "types" && isAdministrator && (
                <form className="fleet-mini-form fleet-create-form" onSubmit={createVehicleType}>
                  <label>Tipo de unidad<input value={vehicleTypeForm.name} onChange={(event) => setVehicleTypeForm((current) => ({ ...current, name: event.target.value }))} maxLength={120} placeholder="Ej. Camión chasis" required /></label>
                  <label>Capacidad máxima (kg)<input type="number" min="0" max="1000000" step="0.01" value={vehicleTypeForm.maxWeight} onChange={(event) => setVehicleTypeForm((current) => ({ ...current, maxWeight: event.target.value }))} placeholder="0 si no aplica" /></label>
                  <label>Capacidad máxima (m³)<input type="number" min="0" max="1000000" step="0.01" value={vehicleTypeForm.maxVolume} onChange={(event) => setVehicleTypeForm((current) => ({ ...current, maxVolume: event.target.value }))} placeholder="0 si no aplica" /></label>
                  <label>Capacidad máxima (pallets)<input type="number" min="0" max="1000000" step="1" value={vehicleTypeForm.maxPallets} onChange={(event) => setVehicleTypeForm((current) => ({ ...current, maxPallets: event.target.value }))} placeholder="0 si no aplica" /></label>
                  <button className="button button-primary" type="submit" disabled={!vehicleTypeForm.name.trim() || Boolean(fleetActionBusyId) || !hasValidVehicleTypeCapacities({ max_weight_kg: vehicleTypeForm.maxWeight, max_volume_m3: vehicleTypeForm.maxVolume, max_pallets: vehicleTypeForm.maxPallets })}>
                    {fleetActionBusyId === "new-vehicle-type" ? "Guardando..." : "Crear tipo"}
                  </button>
                </form>
              )}
              {fleetTab === "carriers" && isAdministrator && (
                <form className="fleet-mini-form fleet-create-form" onSubmit={saveCarrier}>
                  <label>Nombre de la empresa<input value={carrierForm.name} onChange={(event) => setCarrierForm((current) => ({ ...current, name: event.target.value }))} maxLength={255} required /></label>
                  <label className="fleet-checkbox"><input type="checkbox" checked={carrierForm.isOwnFleet} onChange={(event) => setCarrierForm((current) => ({ ...current, isOwnFleet: event.target.checked }))} /> Es transporte propio</label>
                  <div className="clients-form-actions">
                    <button className="button button-primary" type="submit" disabled={!carrierForm.name.trim() || Boolean(fleetActionBusyId)}>{fleetActionBusyId ? "Guardando..." : editingCarrierId ? "Guardar cambios" : "Crear empresa"}</button>
                    {editingCarrierId && <button className="button button-secondary" type="button" onClick={() => { setEditingCarrierId(""); setCarrierForm({ name: "", isOwnFleet: false }); }}>Cancelar</button>}
                  </div>
                </form>
              )}
              {fleetTab === "drivers" && isAdministrator && (
                <form className="fleet-mini-form fleet-create-form" onSubmit={saveDriver}>
                  <label>Nombre y apellido<input value={driverForm.name} onChange={(event) => setDriverForm((current) => ({ ...current, name: event.target.value }))} maxLength={255} required /></label>
                  <label>DNI<input inputMode="numeric" value={driverForm.dni} onChange={(event) => setDriverForm((current) => ({ ...current, dni: event.target.value.replace(/\D/g, "").slice(0, 12) }))} minLength={6} maxLength={12} placeholder="Solo números" required /></label>
                  <label>Teléfono<input type="tel" value={driverForm.phone} onChange={(event) => setDriverForm((current) => ({ ...current, phone: event.target.value }))} maxLength={30} required /></label>
                  <label>Empresa de transporte<select value={driverForm.carrierId} onChange={(event) => setDriverForm((current) => ({ ...current, carrierId: event.target.value }))} required><option value="">Seleccioná una empresa</option>{fleetData.carriers.filter((carrier) => carrier.is_active).map((carrier) => <option key={carrier.id} value={carrier.id}>{carrier.name}{carrier.is_own_fleet ? " · Transporte propio" : ""}</option>)}</select></label>
                  <div className="clients-form-actions">
                    <button className="button button-primary" type="submit" disabled={fleetData.carriers.every((carrier) => !carrier.is_active) || !driverForm.name.trim() || !/^\d{6,12}$/.test(driverForm.dni) || !driverForm.phone.trim() || !driverForm.carrierId || Boolean(fleetActionBusyId)}>{fleetActionBusyId ? "Guardando..." : editingDriverId ? "Guardar cambios" : "Crear chofer"}</button>
                    {editingDriverId && <button className="button button-secondary" type="button" onClick={() => { setEditingDriverId(""); setDriverForm({ name: "", dni: "", phone: "", carrierId: "" }); }}>Cancelar</button>}
                  </div>
                </form>
              )}
              {fleetTab === "vehicles" && isAdministrator && (
                <form className="fleet-mini-form fleet-create-form" onSubmit={saveVehicleUnit}>
                  <label>Patente<input value={vehicleUnitForm.plate} onChange={(event) => setVehicleUnitForm((current) => ({ ...current, plate: event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20) }))} placeholder="AA999GG" minLength={3} maxLength={20} required /></label>
                  <label>Tipo de camión<select value={vehicleUnitForm.vehicleTypeKey} onChange={(event) => setVehicleUnitForm((current) => ({ ...current, vehicleTypeKey: event.target.value }))} required><option value="">Seleccioná un tipo</option>{(fleetData.vehicleTypes ?? []).filter((type) => type.is_active).map((type) => <option key={type.vehicle_type_key} value={type.vehicle_type_key}>{type.vehicle_type} · {formatWeight(type.max_weight_kg)} kg · {formatWeight(type.max_volume_m3)} m³ · {type.max_pallets} pallets</option>)}</select></label>
                  <label>Empresa de transporte<select value={vehicleUnitForm.carrierId} onChange={(event) => setVehicleUnitForm((current) => ({ ...current, carrierId: event.target.value }))} required><option value="">Seleccioná una empresa</option>{fleetData.carriers.filter((carrier) => carrier.is_active).map((carrier) => <option key={carrier.id} value={carrier.id}>{carrier.name}</option>)}</select></label>
                  <ArgentineDateInput label="Vencimiento VTV" value={vehicleUnitForm.vtvExpirationDate} onChange={(vtvExpirationDate) => setVehicleUnitForm((current) => ({ ...current, vtvExpirationDate }))} />
                  <ArgentineDateInput label="Vencimiento seguro" value={vehicleUnitForm.insuranceExpirationDate} onChange={(insuranceExpirationDate) => setVehicleUnitForm((current) => ({ ...current, insuranceExpirationDate }))} />
                  <div className="clients-form-actions">
                    <button className="button button-primary" type="submit" disabled={!/^[A-Z0-9-]{3,20}$/.test(vehicleUnitForm.plate) || !vehicleUnitForm.vehicleTypeKey || !vehicleUnitForm.carrierId || !vehicleUnitForm.vtvExpirationDate || !vehicleUnitForm.insuranceExpirationDate || Boolean(fleetActionBusyId)}>{fleetActionBusyId ? "Guardando..." : editingVehicleId ? "Guardar cambios" : "Crear unidad"}</button>
                    {editingVehicleId && <button className="button button-secondary" type="button" onClick={cancelVehicleEdit}>Cancelar</button>}
                  </div>
                </form>
              )}
            </section>

            {fleetTab === "types" && (
              <section className="card operations-table-card clients-directory-card fleet-directory-card">
                <div className="card-heading">
                  <div className="icon-tile violet">▰</div>
                  <div><h2>Directorio de tipos de camión</h2><p>{fleetData.vehicleTypes.length} tipos registrados · editá capacidades directamente en la tabla.</p></div>
                  <strong className="table-count">{filteredVehicleTypes.length} tipos</strong>
                </div>
                <div className="clients-directory-toolbar">
                  <label>Buscar<input type="search" value={fleetSearch} onChange={(event) => setFleetSearch(event.target.value)} placeholder="Nombre del tipo" /></label>
                </div>
                <div className="table-scroll"><table className="data-table"><thead><tr><th>Tipo de unidad</th><th>Capacidad máxima (kg)</th><th>Capacidad máxima (m³)</th><th>Capacidad máxima (pallets)</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
                  {filteredVehicleTypes.map((type) => {
                    const draft = vehicleTypeCapacityDrafts[type.vehicle_type_key] ?? {
                      vehicle_type: type.vehicle_type,
                      max_weight_kg: String(type.max_weight_kg),
                      max_volume_m3: String(type.max_volume_m3),
                      max_pallets: String(type.max_pallets),
                    };
                    const isBusy = vehicleTypeCapacityBusy === type.vehicle_type;
                    return (
                      <tr key={type.vehicle_type_key}>
                        <td><input aria-label={`Nombre del tipo ${type.vehicle_type}`} value={draft.vehicle_type} maxLength={120} disabled={!isAdministrator || isBusy} onChange={(event) => setVehicleTypeCapacityDrafts((current) => ({ ...current, [type.vehicle_type_key]: { ...draft, vehicle_type: event.target.value } }))} /></td>
                        <td><input aria-label={`Capacidad en kg para ${type.vehicle_type}`} type="number" min="0" max="1000000" step="0.01" value={draft.max_weight_kg} disabled={!isAdministrator || isBusy} onChange={(event) => setVehicleTypeCapacityDrafts((current) => ({ ...current, [type.vehicle_type_key]: { ...draft, max_weight_kg: event.target.value } }))} /></td>
                        <td><input aria-label={`Capacidad en m3 para ${type.vehicle_type}`} type="number" min="0" max="1000000" step="0.01" value={draft.max_volume_m3} disabled={!isAdministrator || isBusy} onChange={(event) => setVehicleTypeCapacityDrafts((current) => ({ ...current, [type.vehicle_type_key]: { ...draft, max_volume_m3: event.target.value } }))} /></td>
                        <td><input aria-label={`Capacidad en pallets para ${type.vehicle_type}`} type="number" min="0" max="1000000" step="1" value={draft.max_pallets} disabled={!isAdministrator || isBusy} onChange={(event) => setVehicleTypeCapacityDrafts((current) => ({ ...current, [type.vehicle_type_key]: { ...draft, max_pallets: event.target.value } }))} /></td>
                        <td><span className={`status-tag ${type.is_active ? "" : "inactive"}`}>{type.is_active ? "En uso" : "Retirado"}</span></td>
                        <td className="fleet-type-actions">
                          {isAdministrator && (
                            <>
                              <button className="button button-secondary" type="button" disabled={isBusy || !draft.vehicle_type.trim() || !hasValidVehicleTypeCapacities(draft)} onClick={() => saveVehicleTypeCapacity(type.vehicle_type, draft)}>{isBusy ? "Guardando..." : "Guardar cambios"}</button>
                              <button className="fleet-trash-button" type="button" aria-label={`Eliminar tipo ${type.vehicle_type}`} title="Eliminar tipo de la base de datos" disabled={isBusy} onClick={() => deleteVehicleType(type.vehicle_type)}>🗑</button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredVehicleTypes.length === 0 && <tr><td className="table-empty" colSpan="6">{fleetData.vehicleTypes.length ? "No hay tipos que coincidan con la búsqueda." : "No hay tipos de camión registrados."}</td></tr>}
                </tbody></table></div>
              </section>
            )}

            {fleetTab === "carriers" && (
              <section className="card operations-table-card clients-directory-card fleet-directory-card">
                <div className="card-heading">
                  <div className="icon-tile indigo">▰</div>
                  <div><h2>Directorio de empresas</h2><p>{fleetData.carriers.length} empresas registradas · transporte propio y contratado.</p></div>
                  <strong className="table-count">{filteredCarriers.length} empresas</strong>
                </div>
                <div className="clients-directory-toolbar">
                  <label>Buscar<input type="search" value={fleetSearch} onChange={(event) => setFleetSearch(event.target.value)} placeholder="Empresa o tipo" /></label>
                </div>
                <div className="table-scroll"><table className="data-table"><thead><tr><th>Empresa</th><th>Tipo</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
                  {filteredCarriers.map((carrier) => {
                    const busy = fleetActionBusyId === carrier.id;
                    return (
                      <tr key={carrier.id}>
                        <td><strong>{carrier.name}</strong></td>
                        <td>{carrier.is_own_fleet ? "Transporte propio" : "Empresa transportista"}</td>
                        <td><span className={`status-tag ${carrier.is_active ? "" : "inactive"}`}>{carrier.is_active ? "Activa" : "Retirada"}</span></td>
                        <td className="fleet-type-actions">
                          {isAdministrator && (
                            <>
                              <button className="button button-secondary" type="button" disabled={Boolean(fleetActionBusyId)} onClick={() => beginCarrierEdit(carrier)}>Editar</button>
                              {carrier.is_active
                                ? <button className="fleet-trash-button" type="button" aria-label={`Retirar empresa ${carrier.name}`} disabled={busy} onClick={() => setCarrierStatus(carrier, false)}>🗑</button>
                                : <button className="button button-secondary" type="button" disabled={Boolean(fleetActionBusyId)} onClick={() => setCarrierStatus(carrier, true)}>Restaurar</button>}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredCarriers.length === 0 && <tr><td className="table-empty" colSpan="4">{fleetData.carriers.length ? "No hay empresas que coincidan con la búsqueda." : "No hay empresas de transporte registradas."}</td></tr>}
                </tbody></table></div>
              </section>
            )}

            {fleetTab === "drivers" && (
              <section className="card operations-table-card clients-directory-card fleet-directory-card">
                <div className="card-heading">
                  <div className="icon-tile violet">♙</div>
                  <div><h2>Directorio de choferes</h2><p>{fleetData.driverProfiles.length} fichas registradas en la flota.</p></div>
                  <strong className="table-count">{filteredDrivers.length} choferes</strong>
                </div>
                <div className="clients-directory-toolbar">
                  <label>Buscar<input type="search" value={fleetSearch} onChange={(event) => setFleetSearch(event.target.value)} placeholder="Nombre, DNI, teléfono o empresa" /></label>
                </div>
                <div className="table-scroll"><table className="data-table"><thead><tr><th>Nombre</th><th>DNI</th><th>Teléfono</th><th>Empresa</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
                  {filteredDrivers.map((driver) => {
                    const busy = fleetActionBusyId === driver.id;
                    return (
                      <tr key={driver.id}>
                        <td><strong>{driver.name}</strong></td>
                        <td>{driver.dni || "—"}</td>
                        <td>{driver.phone || "—"}</td>
                        <td>{driver.carrier_name || "—"}</td>
                        <td><span className={`status-tag ${driver.is_active ? "" : "inactive"}`}>{driver.is_active ? "Activo" : "Retirado"}</span></td>
                        <td className="fleet-type-actions">
                          {isAdministrator && (
                            <>
                              <button className="button button-secondary" type="button" disabled={Boolean(fleetActionBusyId)} onClick={() => beginDriverEdit(driver)}>Editar</button>
                              {driver.is_active
                                ? <button className="fleet-trash-button" type="button" aria-label={`Retirar chofer ${driver.name}`} disabled={busy} onClick={() => setDriverStatus(driver, false)}>🗑</button>
                                : <button className="button button-secondary" type="button" disabled={Boolean(fleetActionBusyId)} onClick={() => setDriverStatus(driver, true)}>Restaurar</button>}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredDrivers.length === 0 && <tr><td className="table-empty" colSpan="6">{fleetData.driverProfiles.length ? "No hay choferes que coincidan con la búsqueda." : "No hay fichas de choferes registradas."}</td></tr>}
                </tbody></table></div>
              </section>
            )}

            {fleetTab === "vehicles" && (
              <section className="card operations-table-card clients-directory-card fleet-directory-card">
                <div className="card-heading">
                  <div className="icon-tile indigo">▰</div>
                  <div><h2>Directorio de unidades</h2><p>{fleetData.vehicles.length} patentes asociadas a tipo de camión y empresa.</p></div>
                  <strong className="table-count">{filteredVehicles.length} unidades</strong>
                </div>
                <div className="clients-directory-toolbar">
                  <label>Buscar<input type="search" value={fleetSearch} onChange={(event) => setFleetSearch(event.target.value)} placeholder="Patente, tipo, empresa o chofer" /></label>
                </div>
                <div className="table-scroll"><table className="data-table"><thead><tr><th>Patente</th><th>Tipo de camión</th><th>Transportista</th><th>Chofer predeterminado</th><th>Capacidad del tipo</th><th>VTV</th><th>Seguro</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>{filteredVehicles.map((vehicle) => {
                  const busy = fleetActionBusyId === vehicle.id;
                  return (
                    <tr key={vehicle.id}>
                      <td><strong>{vehicle.plate}</strong></td><td>{vehicle.vehicle_type ?? "—"}</td><td>{vehicle.carrier_name ?? vehicle.carrier_company ?? "—"}</td>
                      <td>{isAdministrator ? <select aria-label={`Chofer predeterminado de ${vehicle.plate}`} value={vehicle.default_driver_id ?? ""} disabled={defaultDriverBusyId === vehicle.id} onChange={(event) => saveVehicleDefaultDriver(vehicle.id, event.target.value)}><option value="">Sin asignar</option>{fleetData.drivers.filter((driver) => driver.carrier_id === vehicle.carrier_id && driver.is_active).map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select> : vehicle.default_driver_name ?? "—"}</td>
                      <td>{formatWeight(vehicle.max_weight_kg ?? 0)} kg · {formatWeight(vehicle.max_volume_m3 ?? 0)} m³ · {vehicle.max_pallets ?? 0} pallets</td><td>{formatArgentineDate(vehicle.vtv_expiration_date)}</td><td>{formatArgentineDate(vehicle.insurance_expiration_date)}</td><td><span className={`status-tag ${vehicle.is_active ? "" : "inactive"}`}>{vehicle.is_active ? "Activo" : "Retirado"}</span></td>
                      <td className="fleet-type-actions">
                        {isAdministrator && (
                          <>
                            <button className="button button-secondary" type="button" disabled={Boolean(fleetActionBusyId)} onClick={() => beginVehicleEdit(vehicle)}>Editar</button>
                            {vehicle.is_active
                              ? <button className="fleet-trash-button" type="button" aria-label={`Retirar unidad ${vehicle.plate}`} disabled={busy} onClick={() => setVehicleStatus(vehicle, false)}>🗑</button>
                              : <button className="button button-secondary" type="button" disabled={Boolean(fleetActionBusyId)} onClick={() => setVehicleStatus(vehicle, true)}>Restaurar</button>}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
                  {filteredVehicles.length === 0 && <tr><td className="table-empty" colSpan="9">{fleetData.vehicles.length ? "No hay unidades que coincidan con la búsqueda." : "No hay patentes registradas."}</td></tr>}
                </tbody></table></div>
              </section>
            )}
          </section>
        )}

        {section === "reports" && (
          <section className="section-view">
            <div className="page-heading">
              <div><div className="eyebrow">ANÁLISIS Y TRAZABILIDAD</div><h1>Reportes</h1><p>Consultá la trazabilidad de operaciones y descargá reportes en Excel o Word.</p></div>
              <button
                className="button button-secondary"
                type="button"
                disabled={nonconformityReportsBusy}
                onClick={() => openSection("reports")}
              >
                {nonconformityReportsBusy ? "Actualizando..." : "Actualizar"}
              </button>
            </div>
            <nav className="fleet-tabs reports-tabs" aria-label="Apartados de reportes">
              <button
                type="button"
                className={reportsTab !== "nonconformities" ? "active" : ""}
                aria-current={reportsTab !== "nonconformities" ? "page" : undefined}
                onClick={() => setReportsTab("exports")}
              >
                Exportaciones
              </button>
              <button
                type="button"
                className={reportsTab === "nonconformities" ? "active" : ""}
                aria-current={reportsTab === "nonconformities" ? "page" : undefined}
                onClick={() => setReportsTab("nonconformities")}
              >
                Informes de no conformidad
              </button>
            </nav>
            {reportsTab !== "nonconformities" && <div className="card reports-card">
              <div className="card-heading">
                <div className="icon-tile indigo">⇩</div>
                <div><h2>Exportar información</h2><p>Seleccioná el período y descargá los datos operativos, incluidos todos los controles de unidad registrados en ese rango.</p></div>
              </div>
              <div className="form-row"><ArgentineDateInput label="Desde" value={reportDates.from} onChange={(from) => setReportDates((current) => ({ ...current, from }))} /><ArgentineDateInput label="Hasta" value={reportDates.to} onChange={(to) => setReportDates((current) => ({ ...current, to }))} /></div>
              <div className="report-actions">
                {["deliveries.xlsx", "operations.xlsx", "clients.xlsx"].map((report) => {
                  const label = {
                    "deliveries.xlsx": "Entregas",
                    "operations.xlsx": "Operaciones",
                    "clients.xlsx": "Clientes",
                  }[report];
                  return (
                    <button className="button button-primary" type="button" key={report} disabled={reportBusy} onClick={() => downloadReport(report)}>
                      {reportBusy ? "Preparando..." : `↓ ${label} (.xlsx)`}
                    </button>
                  );
                })}
              </div>
              <div className="form-row">
                <label>
                  Empresa de transporte
                  <select value={carrierReportId} onChange={(event) => setCarrierReportId(event.target.value)}>
                    <option value="">Seleccioná una empresa</option>
                    {fleetData.carriers.map((carrier) => (
                      <option key={carrier.id} value={carrier.id}>
                        {carrier.name}{carrier.is_own_fleet ? " · Transporte propio" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="report-actions">
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={reportBusy || !carrierReportId}
                    onClick={() => {
                      const carrier = fleetData.carriers.find((item) => item.id === carrierReportId);
                      void downloadReport("carriers.xlsx", {
                        carrierId: carrierReportId,
                        carrierName: carrier?.name,
                      });
                    }}
                  >
                    {reportBusy ? "Preparando..." : "↓ Liquidación de transporte (.xlsx)"}
                  </button>
                </div>
              </div>
              <p className="form-hint">Incluye una fila por viaje completado en el período para la empresa seleccionada, con fecha real de cierre y métricas de entregas. Excluye viajes abiertos.</p>
            </div>
            }
            {reportsTab !== "nonconformities" && (
              <Suspense fallback={<div className="table-empty">Cargando ranking de estadías...</div>}>
                <DockDwellReport authToken={authToken} />
              </Suspense>
            )}
            {reportsTab === "nonconformities" && (
              <section className="card operations-table-card nonconformity-register">
                <div className="card-heading">
                  <div className="icon-tile red">!</div>
                  <div><h2>Registro de no conformidades</h2><p>Cada informe conserva la empresa transportista (o Flota Propia) y los recursos que se presentaron al momento del incidente.</p></div>
                  <strong className="table-count">{nonconformityReportRows.length} informes</strong>
                </div>
                <div className="form-row">
                  <ArgentineDateInput label="Desde" value={reportDates.from} onChange={(from) => setReportDates((current) => ({ ...current, from }))} />
                  <ArgentineDateInput label="Hasta" value={reportDates.to} onChange={(to) => setReportDates((current) => ({ ...current, to }))} />
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={reportBusy || !reportDates.from || !reportDates.to || reportDates.from > reportDates.to}
                    onClick={() => downloadReport("nonconformities.docx")}
                  >
                    {reportBusy ? "Preparando..." : "↓ Descargar informe Word"}
                  </button>
                </div>
                {nonconformityReportsError && <div className="error-banner" role="alert">{nonconformityReportsError}</div>}
                {nonconformityReportsBusy ? (
                  <div className="table-empty">Cargando informes de no conformidad...</div>
                ) : nonconformityReportRows.length > 0 ? (
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead><tr><th>Fecha</th><th>Empresa de transporte</th><th>Hoja de ruta</th><th>Unidad presentada</th><th>Chofer presentado</th><th>Desvíos</th><th>Motivo</th><th>Registrado por</th></tr></thead>
                      <tbody>
                        {nonconformityReportRows.map((report) => {
                          const deviations = [
                            !report.vtv_valid && "VTV",
                            !report.insurance_valid && "Seguro",
                            !report.license_valid && "Licencia",
                          ].filter(Boolean);
                          return (
                            <tr key={report.id}>
                              <td>{formatArgentineDateTime(report.created_at)}</td>
                              <td><strong>{report.carrier_company || "Flota Propia"}</strong></td>
                              <td>{report.route_code}</td>
                              <td>{report.plate}</td>
                              <td>{report.driver_name}</td>
                              <td>{deviations.join(", ")}</td>
                              <td className="nonconformity-reason-cell">{report.comments}</td>
                              <td>{report.created_by_name || "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="table-empty">Todavía no hay informes de no conformidad registrados.</div>
                )}
              </section>
            )}
          </section>
        )}

        {section === "clients" && isAdministrator && (
          <Suspense fallback={<div className="table-empty">Cargando gestión de clientes…</div>}>
            <ClientsView authToken={authToken} />
          </Suspense>
        )}

        {(section === "control-settings-units" || section === "control-settings-floor") && (
          <section className="section-view">
            <div className="page-heading"><div><div className="eyebrow">CONFIGURACIÓN OPERATIVA</div><h1>{section === "control-settings-units" ? "Controles de unidades" : "Controles de piso"}</h1><p>{section === "control-settings-units" ? "Configurá los controles de estado, documentación y seguridad de cada unidad." : "Configurá por separado los controles de carga y los que se realizan en el piso/andén."}</p></div><button className="button button-secondary" type="button" onClick={() => openSection(section)}>Actualizar</button></div>
            {configFeedback && <div className="success-banner" role="status">{configFeedback}</div>}
            <section className="card operations-table-card">
              <div className="card-heading"><div className="icon-tile violet">☑</div><div><h2>{section === "control-settings-units" ? "Controles previos de unidad" : "Controles de carga y piso"}</h2><p>{section === "control-settings-units" ? "Se solicitan durante el control de ingreso de la unidad al andén." : "Los controles de carga y de andén se registran en la auditoría de despacho."}</p></div></div>
              <form className="route-form control-definition-form" onSubmit={createControl}>
                {section === "control-settings-floor" ? (
                  <label>Categoría<select value={newControl.category === "dock" ? "dock" : "cargo"} onChange={(event) => setNewControl((current) => ({ ...current, category: event.target.value }))}><option value="cargo">Carga</option><option value="dock">Piso / andén</option></select></label>
                ) : <input type="hidden" name="category" value="vehicle" />}
                <label>Nombre del control<input value={newControl.label} onChange={(event) => setNewControl((current) => ({ ...current, label: event.target.value }))} maxLength={255} required /></label>
                <label>Tipo de respuesta<select value={newControl.value_type} onChange={(event) => setNewControl((current) => ({ ...current, value_type: event.target.value }))}><option value="boolean">Sí / No</option><option value="text">Texto</option><option value="date">Fecha de vencimiento</option></select></label>
                <label className="control-required"><input type="checkbox" checked={newControl.is_required} onChange={(event) => setNewControl((current) => ({ ...current, is_required: event.target.checked }))} /> Obligatorio</label>
                <button className="button button-primary" type="submit">Agregar control {section === "control-settings-units" ? "de unidad" : "de piso"}</button>
              </form>
              <div className="table-scroll"><table className="data-table">
                <thead><tr><th>Control</th><th>Categoría</th><th>Respuesta</th><th>Obligatorio</th><th>Estado</th><th></th></tr></thead>
                <tbody>{controlDefinitions.map((control) => <tr key={control.id}>
                  <td><strong>{control.label}</strong></td><td>{{ vehicle: "Unidad", cargo: "Carga", dock: "Piso / andén" }[control.category] ?? control.category}</td><td>{control.value_type}</td><td>{control.is_required ? "Sí" : "No"}</td><td>{control.is_active ? "Activo" : "Inactivo"}</td>
                  <td><button className="button button-secondary" type="button" onClick={() => toggleControl(control)}>{control.is_active ? "Desactivar" : "Activar"}</button></td>
                </tr>)}</tbody>
              </table></div>
              {controlDefinitions.length === 0 && <div className="table-empty">Todavía no hay controles configurados en este apartado.</div>}
            </section>
          </section>
        )}

        {error && <div className="error-banner" role="alert"><span>!</span>{error}<button type="button" onClick={() => setError("")} aria-label="Cerrar">×</button></div>}

        <footer className="page-footer"><span>Routix · Gestión Logística</span><span>Los remitos se asignan al tenant autenticado.</span></footer>
      </main>
    </div>
  );
}
