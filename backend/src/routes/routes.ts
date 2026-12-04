import { Router } from "express";
import { getRouteByQrToken } from "../controllers/routeLookupController";
import {
  assignRemitosToRoute,
  createRouteWithQR,
} from "../controllers/routesController";
import {
  getTenantRoutes,
  getTodayRoutesForDriver,
} from "../controllers/routesReadController";
import {
  cancelPlannedRoute,
  closeRouteAdministratively,
  downloadRouteClosureAttachment,
  removeRemitoFromPlannedRoute,
} from "../controllers/routeAdministrationController";
import { orderRouteStops } from "../controllers/routePlanningController";
import {
  getRouteTrackingConsent,
  recordRouteLocation,
  setRouteTrackingConsent,
} from "../controllers/routeTrackingController";
import {
  authenticateAdmin,
  authenticateDriver,
  authenticateTenant,
} from "../middleware/authenticateTenant";
import { uploadRouteClosure } from "../middleware/uploadRouteClosure";
import { reportRouteIncident } from "../controllers/routeIncidentController";

const router = Router();

router.get("/today", authenticateDriver, getTodayRoutesForDriver);
router.get("/token/:routeToken", authenticateDriver, getRouteByQrToken);
router.get(
  "/:routeId/closure-files/:attachmentId",
  authenticateTenant,
  downloadRouteClosureAttachment,
);
router.get("/", authenticateTenant, getTenantRoutes);
router.post("/", authenticateTenant, createRouteWithQR);
router.post("/create", authenticateTenant, createRouteWithQR);
router.get("/:routeId/tracking/consent", authenticateDriver, getRouteTrackingConsent);
router.put("/:routeId/tracking/consent", authenticateDriver, setRouteTrackingConsent);
router.post("/:routeId/tracking/location", authenticateDriver, recordRouteLocation);
router.post("/:routeId/incidents", authenticateTenant, reportRouteIncident);
router.post(
  "/:routeId/close",
  authenticateTenant,
  uploadRouteClosure.array("files", 5),
  closeRouteAdministratively,
);
router.delete(
  "/:routeId/remitos/:remitoId",
  authenticateAdmin,
  removeRemitoFromPlannedRoute,
);
router.delete("/:routeId", authenticateAdmin, cancelPlannedRoute);
router.patch("/:routeId/remitos", authenticateTenant, assignRemitosToRoute);
router.post("/:routeId/order", authenticateTenant, orderRouteStops);

export default router;
