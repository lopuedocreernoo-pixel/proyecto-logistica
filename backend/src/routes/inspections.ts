import { Router } from "express";
import { comprehensiveVehicleCheckIn } from "../controllers/inspectionController";
import { lookupDockByPlate } from "../controllers/dockLookupController";
import {
  approveDockRemitoAdjustment,
  createDockRemitoAdjustment,
} from "../controllers/dockRemitoAdjustmentController";
import {
  createDockNonconformityReport,
  listDockNonconformityReports,
  replaceDockRouteAssignment,
} from "../controllers/dockNonconformityController";
import { authenticateInspection } from "../middleware/authenticateTenant";

const router = Router();

router.get("/lookup", authenticateInspection, lookupDockByPlate);
router.post("/check-in", authenticateInspection, comprehensiveVehicleCheckIn);
router.post("/remito-adjustments", authenticateInspection, createDockRemitoAdjustment);
router.patch(
  "/remito-adjustments/:adjustmentId/approve",
  authenticateInspection,
  approveDockRemitoAdjustment,
);
router.post("/nonconformity-reports", authenticateInspection, createDockNonconformityReport);
router.get("/nonconformity-reports", authenticateInspection, listDockNonconformityReports);
router.patch(
  "/routes/:routeId/assignment",
  authenticateInspection,
  replaceDockRouteAssignment,
);

export default router;
