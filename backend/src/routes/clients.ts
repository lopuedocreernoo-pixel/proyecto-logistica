import { Router } from "express";
import {
  createTenantClient,
  deleteTenantClient,
  getTenantClientDirectory,
  getTenantClients,
  updateClientReception,
  updateClientNotificationPreferences,
  updateTenantClient,
} from "../controllers/clientsController";
import {
  getClientPortalAccount,
  saveClientPortalAccount,
} from "../controllers/customerPortalController";
import { authenticateAdmin } from "../middleware/authenticateTenant";

const router = Router();

router.get("/", authenticateAdmin, getTenantClients);
router.get("/directory", authenticateAdmin, getTenantClientDirectory);
router.post("/", authenticateAdmin, createTenantClient);
router.patch("/:clientId", authenticateAdmin, updateTenantClient);
router.delete("/:clientId", authenticateAdmin, deleteTenantClient);
router.patch("/:clientId/reception", authenticateAdmin, updateClientReception);
router.patch(
  "/:clientId/notifications",
  authenticateAdmin,
  updateClientNotificationPreferences,
);
router.get("/:clientId/portal-account", authenticateAdmin, getClientPortalAccount);
router.put("/:clientId/portal-account", authenticateAdmin, saveClientPortalAccount);

export default router;
