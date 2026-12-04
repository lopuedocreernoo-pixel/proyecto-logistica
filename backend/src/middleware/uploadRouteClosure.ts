import multer from "multer";
import { UploadValidationError } from "./uploadExcel";

const allowedTypes = new Map([
  [".pdf", "application/pdf"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
]);

export const uploadRouteClosure = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 5,
  },
  fileFilter: (_req, file, callback) => {
    const extension = file.originalname.match(/\.[^.]+$/)?.[0].toLowerCase();
    if (!extension || allowedTypes.get(extension) !== file.mimetype) {
      callback(
        new UploadValidationError(
          "Los adjuntos deben ser archivos PDF, JPG o PNG válidos.",
        ),
      );
      return;
    }

    callback(null, true);
  },
});
