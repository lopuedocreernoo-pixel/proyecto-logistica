# Backend delivery evidence

## Database setup and upgrades

Create an empty PostgreSQL database with the `uuid-ossp` and PostGIS extensions
available, then configure the connection variables in `backend/.env`. From the
`backend` directory, initialize a new database with:

```powershell
npm run db:setup
```

This runs the repository-root `init.sql` baseline once and then applies every
numbered migration from `migrations/` in filename order. The setup command
refuses to run when the baseline tables already exist, to avoid replaying the
non-idempotent baseline over application data.

For an existing database, use `npm run db:migrate`; it applies the numbered,
idempotent migrations in order and takes a PostgreSQL advisory lock so only one
process migrates the schema at a time. Keep future schema changes in numbered
migration files. Do not use `init.sql` as an upgrade mechanism. Demo seed
commands use the same migration runner.

Run backend and dashboard checks from their respective directories with
`npm run build` and `npm test`; run mobile checks from `mobile` with
`flutter analyze` and `flutter test`. Backend unit tests cover authentication
tenant context, second-operator approval, and bounded OCR work. Database-backed
workflow tests still require a separately provisioned PostgreSQL test database.

## Administrative route closures

Administrators can close a planned or in-progress route with a reason and 1–5
PDF/JPG/PNG attachments (up to 10 MiB per file and 25 MiB total). Attachments
are stored under `backend/storage/route-closures` by default; set
`ROUTE_CLOSURE_DIR` to a persistent storage location in deployments and include
that location in the application's backup and retention plan. Run
`npm run db:migrate` to create the closure and attachment tables.

## Local devices and production transport

The backend binds to `127.0.0.1` by default. For a phone on the same trusted
Wi-Fi network, set `HOST=0.0.0.0` in `backend/.env`, allow inbound TCP port
`4000` in the development machine's firewall, and enter that machine's LAN IP
in the mobile app (for example, `http://192.168.1.20:4000`). The Android
emulator continues to use `http://10.0.2.2:4000`. Plain HTTP is enabled only in
Android debug builds.

Android release builds block cleartext HTTP. Production mobile clients must use
an HTTPS URL backed by a valid certificate; terminate TLS at a reverse proxy or
load balancer in front of the backend. Do not expose the development server
directly to the public internet.

## OCR and evidence storage

Spanish and English Tesseract trained-data files are included in the backend
directory, and the backend uses that directory by default rather than fetching
language data on the first request. Set `TESSERACT_LANG_PATH` only when those
files are stored elsewhere. The Tesseract cache defaults to
`backend/storage/tesseract-cache`.

OCR accepts at most one 10 MiB image per request. `OCR_MAX_CONCURRENT_JOBS`
defaults to `1` (maximum `4`), and `OCR_MAX_QUEUED_JOBS` defaults to `4`
(maximum `32`). Requests exceeding both limits receive HTTP 503 and can be
retried; size both limits for available memory and CPU. A queue slot retains
the uploaded image in memory, so the defaults bound queued image data to about
40 MiB, in addition to the active job and PDF generation.

Evidence PDFs default to `backend/storage/delivery-evidence`. Set
`DELIVERY_EVIDENCE_DIR` to a persistent volume path in deployments, and include
that volume in backup, retention, access-control, and restore procedures.

The driver app submits delivery evidence to `POST /api/deliveries/events/with-evidence`
as multipart form data with a driver JWT. Required fields are `route_id`,
`remito_id`, `status` (`entregado_conforme`, `rechazado_total`, or
`entrega_parcial`), and a JPG/PNG file in the `photo` field. Rejected and partial
deliveries also require a valid `reason_code`; use `custom_reason` when that code
is `Otro motivo`.

The backend runs Spanish and English Tesseract OCR locally. The uploaded image
is not sent to an OCR service. On the first OCR request, Tesseract.js may fetch
its trained language data unless `TESSERACT_LANG_PATH` points to a local copy.
`TESSERACT_CACHE_PATH` can be set to control its cache directory.

After the OCR confirms the exact remito number, the backend creates a PDF named
`REM-[numero]_[timestamp].pdf`, stores it under `storage/delivery-evidence` by
default, and records the URL in `delivery_events.pdf_report_url`. Configure
`DELIVERY_EVIDENCE_DIR` to use another persistent storage directory. PDFs can
be downloaded from the returned `pdf_url` by an authenticated dispatcher or
administrator from the same tenant.

The event and remito status update run in one database transaction. If a
successful request is retried after a network timeout, the endpoint returns the
existing matching event instead of creating another event or PDF. The mobile app
stores pending photos, result, and reason in its private SQLite-backed queue;
they remain pending until the server confirms OCR and synchronization.

The mobile login endpoint is `POST /api/auth/login`. Authenticated clients can
sync today's assigned routes with `GET /api/routes/today`, inspect tenant routes
with `GET /api/routes`, list unassigned remitos with `GET /api/remitos/pending`,
and load fleet records with `GET /api/fleet`. Andén lookups use
`GET /api/inspections/lookup?plate=...`, which returns each matching route's
remito details and cargo quantities (kg, packages, pallets, and m³ for volume
occupancy routes); after the preventive check-in, dispatch audits use
`POST /api/audits/dispatch`. A `doble_control` audit stays pending until a
different authenticated operator records the second control. Before the route
leaves the depot, authorized dock operators can correct a remito through
`POST /api/inspections/remito-adjustments`, including its kg, packages,
pallets, volume, and a required reason. Corrections for single-control routes
apply immediately and retain the original values and operator in the audit
table; double-control corrections remain pending until a different operator
confirms them with
`PATCH /api/inspections/remito-adjustments/:adjustmentId/approve`. Dispatch
audits are blocked while a correction is pending. Apply
`migrations/019_dock_remito_adjustments.sql` before using these endpoints.
Operators manually mark VTV, insurance, and driver-license checks as compliant
or noncompliant at check-in. A nonconformity is recorded with its selected
deviations and required comments through
`POST /api/inspections/nonconformity-reports`; the report remains visible in
subsequent dock lookups. The route cannot pass check-in until each rejected
vehicle or driver is replaced through
`PATCH /api/inspections/routes/:routeId/assignment`. Successful legal checks
are recorded on the vehicle inspection. Apply
`migrations/020_dock_nonconformity_reports.sql` before using these endpoints.
The route monitor surfaces an active rejection as `bloqueada` with its deviations
and comments, regardless of the selected route-date filter; it stops showing as
blocked when the rejected resource is replaced.
After a single-control audit is approved, or the second operator completes a
double-control audit, the route status is persisted as `en_curso`.
Apply `migrations/021_sync_approved_routes_in_progress.sql` to synchronize
routes that were already approved before this transition was added.

Apply the database migrations in order, including
`migrations/008_delivery_evidence_pdf.sql`, before enabling this endpoint. Apply
`migrations/012_vehicle_default_driver.sql` to enable vehicle default drivers
and `migrations/013_reception_windows_and_dock_controls.sql` for split client
receiving windows and configurable dock controls. Administrators manage
client/branch reception preferences separately from vehicle, cargo, and dock
control definitions. Dock controls are recorded with the dispatch audit and
participate in both single- and double-control validation. Administrators can
set default drivers from **Flota & choferes**. The fleet directory also supports
administrator-only `POST /api/fleet/vehicle-types`, `POST /api/fleet/carriers`,
`POST /api/fleet/vehicles`, and `POST /api/fleet/drivers` operations. Each
vehicle unit is registered by its license plate and linked to an active truck
type and carrier; the unit uses that type's kg, m³, and pallet capacities.
Driver directory entries store name, DNI, phone, and carrier without creating
user accounts. Apply
`migrations/014_route_occupancy_pallets.sql` for pallet-based occupancy and
`migrations/015_fleet_directory.sql` for driver directory fields.
`migrations/016_vehicle_type_full_capacity.sql` stores kg, m³, and pallet
limits on each truck type. `migrations/017_vehicle_plate_directory.sql`
normalizes plate uniqueness per tenant and supports truck-type names up to 120
characters. Administrators can edit or rename a type through
`PATCH /api/fleet/vehicle-types/:vehicleType/capacity`; `DELETE
/api/fleet/vehicle-types/:vehicleType` permanently deletes the type and its
capacity record. Existing units and route history are preserved, but units
with a deleted type cannot be used in new routes until assigned an active type.
Route dates and report date filters use the Argentine `DD/MM/YYYY` format.

Administrators manage customer names, CUIT, two reception windows, transit
acceptance, and dispatch-control mode in **Clientes**. When an imported remito
has no `client_id`, automatic route ordering applies a customer's reception
preferences if its client name matches exactly (ignoring letter case and
surrounding spaces) and identifies only one client in the tenant. Branch-level
preferences continue to override the customer's defaults. A client with
associated remitos cannot be deleted, preserving route and delivery history.

In the dashboard's **Monitor de rutas**, selecting a route opens its delivery
summary and stop sequence. The map uses the warehouse/client coordinates and
OpenStreetMap tiles; stops without coordinates remain visible in the list but
are omitted from the map. Tile availability requires an internet connection.
Delivery PDFs are served through the authenticated
`GET /api/deliveries/evidence/:filename` endpoint. The current evidence flow
stores a PDF (which may contain the submitted photo), not a separate thumbnail.

## Local demo data

From `backend`, run `npm run seed:demo` after configuring the local database and
`JWT_SECRET` in `.env`. The script applies the migrations idempotently, then
creates an isolated `Trackflow Empresa Demo` tenant with test users, valid and
expired vehicles, destinations, routes, pending remitos, and delivery events
for dashboard/report testing. It prints admin and dispatcher JWTs (12-hour
expiry) generated with the configured local secret.
The token values are written to the ignored local file `.demo-jwts.txt` rather
than printed to terminal logs.

Demo accounts share password `Demo2026!`:

- `admin.demo@trackflow.local`
- `despachante.demo@trackflow.local`
- `chofer.demo@trackflow.local` (mobile app)
- `operador1.demo@trackflow.local` and `operador2.demo@trackflow.local` (double
  dispatch audit)

Use only for local testing. The script is safe to rerun for its own fixed demo
IDs, but it does not delete records from other tenants.

In the dashboard, load remitos through the Excel import, which may include an
optional `pallets_count` column. Select or drag existing pending remitos to
assign them to a route; this does not create remitos. Administrators configure
the maximum pallet capacity for each truck type in **Flota & choferes**. When
creating a route, choose pallets or cubic meters as the occupancy limit. Weight
in kg is always checked, and the selected occupancy limit is checked when
assigning remitos and during dock check-in.

## Monthly remito volume alerts

The monthly remito volume is a commercial notification threshold only. Imports
are never rejected or paused when a tenant reaches or exceeds
`tenants.max_monthly_remitos`. After the first successful import that takes a
tenant above its threshold, the backend queues one internal email alert per
tenant and calendar month. The alert goes only to the configured internal
recipients; it does not change the customer's plan or send the customer an
email. Failed sends remain pending and are retried every minute and after
subsequent imports.

Configure these variables in the local `backend/.env` file:

```dotenv
INTERNAL_ALERT_EMAILS=dgcanto5@gmail.com,canto1die@gmail.com
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-google-account@gmail.com
SMTP_PASSWORD=your-16-character-google-app-password
SMTP_FROM=your-google-account@gmail.com
```

For Gmail or Google Workspace, enable 2-Step Verification on the sending
account and create an **App Password** in that Google account's security
settings. Use that app password as `SMTP_PASSWORD`; do not use or commit your
normal Google password. `SMTP_USER` and `SMTP_FROM` must be the Google account
authorized to send the alert. Restart the backend after editing `.env`.

Apply `migrations/009_remito_limit_alerts.sql` before importing remitos. The
demo seed applies this migration automatically.

## Customer tracking, POD portal, and dock dwell

Apply the numbered migrations, including
`migrations/023_customer_tracking_pod_dwell.sql`, before enabling these features.
The existing migration runner applies it with `npm run db:migrate` or the demo
seed.

### Customer tracking notifications

The administrator can save a customer's E.164 phone number and select WhatsApp
or SMS from **Clientes**. Keep the consent checkbox off unless the customer has
explicitly agreed to receive delivery messages. After the route passes its
dispatch audit, opted-in customers receive the route-start message and a
time-limited, seven-day tracking link. The driver's app asks for route-specific
location consent; the API accepts locations only for that assigned, active
route with current consent. Locations with excessive reported accuracy are not
used for geofence events.

Notifications are disabled unless all of `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN`, and `PUBLIC_WEB_URL` are configured. Also configure
`TWILIO_SMS_FROM` and/or `TWILIO_WHATSAPP_FROM` for the channels in use. The
WhatsApp sender must include Twilio's `whatsapp:` prefix.
dashboard must be publicly reachable at `PUBLIC_WEB_URL` and serve the
`/tracking/<token>` SPA route; use HTTPS in production. No SMS or WhatsApp
messages are sent without credentials and a configured public URL. Failed sends
are recorded in the outbox and retried on later route/location processing.

`TRACKING_GEOFENCE_METERS` defaults to 150 m.
`TRACKING_ETA_SPEED_KMH` defaults to 25 km/h and produces a straight-line,
approximate ETA rather than a road-routing estimate. The next-stop alert is
queued when a stop is within 15 approximate minutes or among the next two
ordered stops after departure. Only one alert per client and stop is queued.
Live tracking links expose the associated customer's deliveries, not the
remainder of the route.

### Customer proof-of-delivery portal

Administrators create or disable one POD portal account per client in
**Clientes**. Passwords must contain 12–72 UTF-8 bytes; the client signs in at
`/portal`. Portal tokens are separate from internal user tokens, expire after
eight hours, and are checked against the current account state on each request.
The portal lists only that client's remitos with generated PDFs, and the
download endpoint verifies client ownership again before serving each file.
Set `DELIVERY_EVIDENCE_DIR` to persistent protected storage and include it in
backup and retention plans.

### Dock dwell report

The **Reportes** section includes the average and maximum time between geofence
arrival and departure, grouped by client and destination. The report is
tenant-scoped and defaults to an alert threshold of 60 minutes; configure
`DOCK_DWELL_ALERT_MINUTES` as needed. Arrival/departure metrics require
coordinates for the remito or its client warehouse and sufficient GPS
accuracy. Configure `TRACKING_GEOFENCE_METERS` to adjust the stop radius.
Only the route's latest position is stored, and it is cleared after route
completion/cancellation or seven days without a newer point. Arrival/departure
records remain available for the dwell report; include them in the
organization's retention and privacy policy.
The Android/iOS builds declare background-location permissions and display a
foreground tracking notification on Android while updates are active. Device
settings, power-saving policies, and platform permission choices can still
limit background delivery; verify this behavior on physical devices before
relying on it operationally.
## Render deployment

This repository can run the Node/Express API and the compiled React dashboard
as a single Render web service. Create a PostgreSQL database in Supabase,
enable `uuid-ossp` and `PostGIS`, then configure the database variables shown
in `.env.example`.

Deploy the repository using `render.yaml`. Render will build both applications
and start `backend/dist/server.js`. Set `PUBLIC_WEB_URL` to the HTTPS URL
assigned to the Render service.

After the first deployment, initialize the database from a local checkout:

```powershell
cd backend
npm ci
npm run db:setup
```

Use `npm run db:migrate` for later migrations. For local checks, start both
services through their existing scripts and keep the Vite proxy configured.

