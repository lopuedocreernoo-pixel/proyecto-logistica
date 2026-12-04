import { Router } from "express";
import {
  approveOrRejectPickup,
  confirmPickupExecution,
  requestAdHocPickup,
} from "../controllers/reverseLogisticsController";
import { authenticateDriver, authenticateTenant } from "../middleware/authenticateTenant";

const router = Router();

router.post("/requests", authenticateDriver, requestAdHocPickup);
router.patch("/:requestId/approval", authenticateTenant, approveOrRejectPickup);
router.patch("/:requestId/confirmation", authenticateDriver, confirmPickupExecution);

export default router;
