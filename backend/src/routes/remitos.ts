import { Router } from "express";
import {
  createManualRemito,
  getPendingRemitos,
  importRemitosFromExcel,
} from "../controllers/remitosController";
import { authenticateTenant } from "../middleware/authenticateTenant";
import { uploadExcel } from "../middleware/uploadExcel";

const router = Router();

const importRemitos = [
  authenticateTenant,
  uploadExcel.single("file"),
  importRemitosFromExcel,
] as const;

router.get("/pending", authenticateTenant, getPendingRemitos);
router.post("/", authenticateTenant, createManualRemito);
router.post("/import", ...importRemitos);
router.post("/import-excel", ...importRemitos);

export default router;
