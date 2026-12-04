# Routix · Apps móviles

El proyecto contiene dos APK Android: una app para choferes y otra dedicada al control de andén para operadores.

## Requisitos

- Flutter estable y Android SDK.
- Backend Routix disponible en la red.
- Para ejecutar y compilar: `flutter pub get`, `flutter run` y `flutter test`.

## Conexión al backend

La URL se configura en la pantalla inicial:

- Emulador Android: `http://10.0.2.2:4000`.
- Teléfono físico: `http://<IP-LAN-del-equipo>:4000`. El backend debe escuchar en una interfaz accesible desde la red local y el firewall debe permitir ese puerto.
- Producción: usar una URL `https://`.

La app de choferes conserva el flavor `driver` predeterminado. Para instalar
ambas aplicaciones en el mismo teléfono, compila la app de operadores con:

```sh
flutter build apk --flavor operator -t lib/operator_main.dart --debug
```

La APK se genera en
`build/app/outputs/flutter-apk/app-operator-debug.apk`. La aplicación
solicita la URL del backend al iniciar sesión; para demos remotas usa la URL
HTTPS pública. Inicia sesión con un usuario cuyo rol sea `operario_deposito`,
`admin` o `despachante`.

Para generar ambos APK de prueba para el emulador Android conectado al backend
local, desde `mobile/`:

```sh
flutter build apk --flavor driver -t lib/main.dart --debug \
  --dart-define=API_BASE_URL=http://10.0.2.2:4000
flutter build apk --flavor operator -t lib/operator_main.dart --debug \
  --dart-define=API_BASE_URL=http://10.0.2.2:4000
```

`10.0.2.2` es la dirección especial desde el emulador hacia la PC. Estos APK
son de depuración y sirven para pruebas locales; no requieren abrir el puerto
del backend en el firewall.

El operador busca el despacho por patente, controla VTV/seguro/licencia y los
controles configurados para la unidad, y luego verifica remitos y controles de
carga/andén. El backend aplica el modo del cliente: un control único aprueba
la salida; el doble control queda pendiente hasta que un segundo usuario
distinto lo complete. Las no conformidades bloquean la ruta y requieren
reemplazar la asignación desde la gestión de andén antes de repetir el control.

El permiso para tráfico HTTP está limitado al manifiesto de compilaciones `debug`. El manifiesto principal mantiene HTTP sin cifrar deshabilitado, por lo que las versiones `release` requieren HTTPS.

Para descargar una ruta directamente desde su QR, iniciá sesión con la cuenta del chofer usando **Iniciar sesión para escanear QR** y luego elegí **Escanear QR de una ruta**. No hace falta sincronizar primero todas las rutas: el QR descarga y guarda esa hoja en el dispositivo. La primera descarga requiere conexión al backend y que la ruta esté asignada a ese chofer; después queda disponible en caché offline.

## Operación offline

- Las rutas sincronizadas y escaneadas por QR se guardan en SQLite para volver a abrirlas sin conexión.
- Las rendiciones offline guardan la foto y los datos de entrega en una cola local persistente. Se envían al sincronizar cuando vuelve la conexión; la evidencia solo se elimina de la cola después de una confirmación del servidor.
- Si el servidor rechaza una evidencia —por ejemplo, si el OCR no reconoce el número de remito—, la app conserva la foto y muestra el motivo. El chofer puede revisar las pendientes desde la pantalla inicial y eliminar una evidencia únicamente tras confirmar la acción; luego puede volver a rendirla desde la ruta si sigue disponible.
- Los datos locales permanecen en el dispositivo y se borran al desinstalar la aplicación o limpiar sus datos.

## Comprobaciones

Desde `mobile/`:

```sh
flutter analyze
flutter test
```
