import { Router } from "express";
import {
  getPublicCustomerTracking,
} from "../controllers/routeTrackingController";

const router = Router();

router.get("/:token", getPublicCustomerTracking);

export default router;
