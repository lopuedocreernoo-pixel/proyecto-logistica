import { Router } from "express";
import {
  createCarrierCompany,
  createDriverProfile,
  createVehicleUnit,
  createVehicleType,
  deleteVehicleType,
  getTenantFleet,
  retireCarrierCompany,
  retireDriverProfile,
  retireVehicleUnit,
  restoreCarrierCompany,
  restoreDriverProfile,
  restoreVehicleUnit,
  setVehicleTypePalletCapacity,
  setVehicleDefaultDriver,
  updateCarrierCompany,
  updateDriverProfile,
  updateVehicleUnit,
  updateVehicleType,
} from "../controllers/fleetReadController";
import {
  authenticateAdmin,
  authenticateInspection,
  authenticateTenant,
} from "../middleware/authenticateTenant";

const router = Router();

router.get("/", authenticateInspection, getTenantFleet);
router.post("/vehicle-types", authenticateAdmin, createVehicleType);
router.post("/vehicles", authenticateAdmin, createVehicleUnit);
router.patch("/vehicle-types/:vehicleType/capacity", authenticateAdmin, updateVehicleType);
router.delete("/vehicle-types/:vehicleType", authenticateAdmin, deleteVehicleType);
router.patch("/carriers/:carrierId", authenticateAdmin, updateCarrierCompany);
router.delete("/carriers/:carrierId", authenticateAdmin, retireCarrierCompany);
router.patch("/carriers/:carrierId/restore", authenticateAdmin, restoreCarrierCompany);
router.patch("/drivers/:driverId", authenticateAdmin, updateDriverProfile);
router.delete("/drivers/:driverId", authenticateAdmin, retireDriverProfile);
router.patch("/drivers/:driverId/restore", authenticateAdmin, restoreDriverProfile);
router.patch("/vehicles/:vehicleId", authenticateAdmin, updateVehicleUnit);
router.delete("/vehicles/:vehicleId", authenticateAdmin, retireVehicleUnit);
router.patch("/vehicles/:vehicleId/restore", authenticateAdmin, restoreVehicleUnit);
router.post("/carriers", authenticateAdmin, createCarrierCompany);
router.post("/drivers", authenticateAdmin, createDriverProfile);
router.patch("/vehicle-types/:vehicleType/pallet-capacity", authenticateAdmin, setVehicleTypePalletCapacity);
router.patch("/vehicles/:vehicleId/default-driver", authenticateAdmin, setVehicleDefaultDriver);

export default router;
