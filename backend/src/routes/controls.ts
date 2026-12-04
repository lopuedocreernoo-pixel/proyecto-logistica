import { Router } from "express";
import {
  createControlDefinition,
  getControlDefinitions,
  updateControlDefinition,
} from "../controllers/controlDefinitionsController";
import { authenticateAdmin, authenticateInspection } from "../middleware/authenticateTenant";

const router = Router();

router.get("/", authenticateInspection, getControlDefinitions);
router.post("/", authenticateAdmin, createControlDefinition);
router.patch("/:controlId", authenticateAdmin, updateControlDefinition);

export default router;
