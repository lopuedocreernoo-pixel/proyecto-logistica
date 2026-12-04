import express, { type ErrorRequestHandler } from "express";
import multer from "multer";
import path from "node:path";
import { UploadValidationError } from "./middleware/uploadExcel";
import remitosRouter from "./routes/remitos";
import routesRouter from "./routes/routes";
import inspectionsRouter from "./routes/inspections";
import auditsRouter from "./routes/audits";
import deliveriesRouter from "./routes/deliveries";
import reverseLogisticsRouter from "./routes/reverseLogistics";
import reportsRouter from "./routes/reports";
import kpisRouter from "./routes/kpis";
import authRouter from "./routes/auth";
import fleetRouter from "./routes/fleet";
import clientsRouter from "./routes/clients";
import controlsRouter from "./routes/controls";
import customerPortalRouter from "./routes/customerPortal";
import trackingRouter from "./routes/tracking";

const app = express();

app.use(express.json({ limit: "1mb" }));
app.get("/api/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});
app.use("/api/auth", authRouter);
app.use("/api/remitos", remitosRouter);
app.use("/api/routes", routesRouter);
app.use("/api/inspections", inspectionsRouter);
app.use("/api/audits", auditsRouter);
app.use("/api/deliveries", deliveriesRouter);
app.use("/api/reverse-logistics", reverseLogisticsRouter);
app.use("/api/reports", reportsRouter);
app.use("/api/kpis", kpisRouter);
app.use("/api/fleet", fleetRouter);
app.use("/api/clients", clientsRouter);
app.use("/api/controls", controlsRouter);
app.use("/api/client-portal", customerPortalRouter);
app.use("/api/tracking", trackingRouter);

const dashboardDir = path.resolve(__dirname, "../../dashboard/dist");
app.use(express.static(dashboardDir));

app.use((req, res, next) => {
  if (
    req.method === "GET" &&
    !req.path.startsWith("/api/") &&
    req.accepts("html")
  ) {
    res.sendFile(path.join(dashboardDir, "index.html"));
    return;
  }
  next();
});

const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    res.status(status).json({ error: "No se pudo recibir el archivo." });
    return;
  }

  if (error instanceof UploadValidationError) {
    res.status(400).json({ error: error.message });
    return;
  }

  console.error(`Unhandled API error: ${req.method} ${req.path}`, error);
  res.status(500).json({ error: "Error interno del servidor." });
};

app.use(errorHandler);

export default app;
