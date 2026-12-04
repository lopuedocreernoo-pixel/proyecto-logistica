import { Router } from "express";
import { processDispatchAudit } from "../controllers/auditController";
import { authenticateInspection } from "../middleware/authenticateTenant";

const router = Router();

router.post("/dispatch", authenticateInspection, processDispatchAudit);

export default router;
