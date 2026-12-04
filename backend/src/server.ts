import "dotenv/config";
import app from "./app";
import pool from "./config/db";
import {
  isRemitoLimitMailConfigured,
  processPendingRemitoLimitAlerts,
} from "./services/remitoLimitAlerts";
import { processCustomerNotificationOutbox } from "./services/customerNotifications";

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? "127.0.0.1";
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port");
}

async function startServer(): Promise<void> {
  await pool.query("SELECT 1");
  const processCustomerNotifications = () => {
    void processCustomerNotificationOutbox().catch((error: unknown) => {
      console.error("No se pudieron procesar notificaciones a clientes:", error);
    });
  };
  processCustomerNotifications();
  setInterval(processCustomerNotifications, 60_000).unref();
  if (isRemitoLimitMailConfigured()) {
    const processAlerts = () => {
      void processPendingRemitoLimitAlerts().catch((error: unknown) => {
        console.error("No se pudieron procesar alertas comerciales pendientes:", error);
      });
    };
    processAlerts();
    setInterval(processAlerts, 60_000).unref();
  } else {
    console.warn(
      "SMTP no configurado; las alertas por exceso de remitos quedarán pendientes hasta configurar el correo.",
    );
  }
  app.listen(port, host, () => {
    console.log(`Backend escuchando en http://${host}:${port}`);
  });
}

startServer().catch((error: unknown) => {
  console.error("No se pudo iniciar el backend:", error);
  process.exitCode = 1;
});
