const { app, BrowserWindow, dialog } = require("electron");

const dashboardOrigin = "http://127.0.0.1:4000";
let mainWindow;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForBackend() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${dashboardOrigin}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) return;
    } catch {
      await delay(800);
    }
  }
  throw new Error(
    "No se encuentra el backend local. Iniciá PostgreSQL y el backend (puerto 4000) y volvé a abrir el dashboard.",
  );
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== dashboardOrigin) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  return mainWindow.loadURL(dashboardOrigin);
}

app.whenReady().then(async () => {
  try {
    await waitForBackend();
    await createWindow();
  } catch (error) {
    dialog.showErrorBox("Trackflow Dashboard", error.message);
    app.quit();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
