import multer from "multer";

export class UploadValidationError extends Error {}

const allowedMimeTypes = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/octet-stream",
]);

export const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    if (!file.originalname.toLowerCase().endsWith(".xlsx")) {
      callback(new UploadValidationError("Solo se permiten archivos .xlsx."));
      return;
    }

    if (!allowedMimeTypes.has(file.mimetype)) {
      callback(new UploadValidationError("El archivo debe ser un Excel .xlsx válido."));
      return;
    }

    callback(null, true);
  },
});
