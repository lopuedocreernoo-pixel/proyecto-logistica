import React from "react";
import { createRoot } from "react-dom/client";
import RoutesView from "./routes/RoutesView.jsx";
import TrackingPage from "./routes/TrackingPage.jsx";
import CustomerPortalPage from "./routes/CustomerPortalPage.jsx";
import "./styles.css";

const trackingMatch = window.location.pathname.match(
  /^\/tracking\/([A-Za-z0-9_-]{40,60})\/?$/,
);
const page = trackingMatch
  ? <TrackingPage token={trackingMatch[1]} />
  : window.location.pathname.replace(/\/+$/, "") === "/portal"
    ? <CustomerPortalPage />
    : <RoutesView />;

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    {page}
  </React.StrictMode>,
);
