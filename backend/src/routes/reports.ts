import { Router } from "express";
import {
  exportCarrierReport,
  exportClientReport,
  exportDockDwellReport,
  exportDeliveryReport,
  exportNonconformityReport,
  exportOperationsReport,
  exportReportToExcel,
} from "../controllers/reportsController";
import { getDockDwellRanking } from "../controllers/routeTrackingController";
import { authenticateTenant } from "../middleware/authenticateTenant";

const router = Router();

router.get("/export", authenticateTenant, exportReportToExcel);
router.get("/deliveries.xlsx", authenticateTenant, exportDeliveryReport);
router.get("/carriers.xlsx", authenticateTenant, exportCarrierReport);
router.get("/operations.xlsx", authenticateTenant, exportOperationsReport);
router.get("/clients.xlsx", authenticateTenant, exportClientReport);
router.get("/dock-dwell.xlsx", authenticateTenant, exportDockDwellReport);
router.get("/nonconformities.docx", authenticateTenant, exportNonconformityReport);
router.get("/dock-dwell", authenticateTenant, getDockDwellRanking);

export default router;
