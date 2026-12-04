import { Router } from "express";
import {
  downloadDeliveryEvidence,
  submitDeliveryWithValidation,
} from "../controllers/deliveryEvidenceController";
import { processDeliveryEvent } from "../controllers/deliveryController";
import {
  authenticateDriver,
  authenticateTenant,
} from "../middleware/authenticateTenant";
import { uploadDeliveryPhoto } from "../middleware/uploadDeliveryPhoto";

const router = Router();

router.post("/events", authenticateDriver, processDeliveryEvent);
router.post(
  "/events/with-evidence",
  authenticateDriver,
  uploadDeliveryPhoto.single("photo"),
  submitDeliveryWithValidation,
);
router.get("/evidence/:filename", authenticateTenant, downloadDeliveryEvidence);

export default router;
