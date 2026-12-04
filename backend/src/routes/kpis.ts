import { Router } from "express";
import { getDashboardKPIs } from "../controllers/kpiController";
import { authenticateTenant } from "../middleware/authenticateTenant";

const router = Router();

router.get("/dashboard", authenticateTenant, getDashboardKPIs);

export default router;
