import { Router } from "express";
import {
  authenticateClientPortal,
  clientPortalLogin,
  downloadClientPortalEvidence,
  getClientPortalDeliveries,
} from "../controllers/customerPortalController";

const router = Router();

router.post("/login", clientPortalLogin);
router.get("/deliveries", authenticateClientPortal, getClientPortalDeliveries);
router.get(
  "/evidence/:filename",
  authenticateClientPortal,
  downloadClientPortalEvidence,
);

export default router;
