import multer from "multer";
import { UploadValidationError } from "./uploadExcel";

const allowedMimeTypes = new Set(["image/jpeg", "image/png"]);

export const uploadDeliveryPhoto = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    const extension = file.originalname.toLowerCase();
    if (
      !(/\.(jpe?g|png)$/.test(extension)) ||
      !allowedMimeTypes.has(file.mimetype)
    ) {
      callback(new UploadValidationError("La evidencia debe ser una imagen JPG o PNG."));
      return;
    }

    callback(null, true);
  },
});
