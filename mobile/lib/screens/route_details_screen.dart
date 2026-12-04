import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'package:image_picker/image_picker.dart';

import '../data/delivery_queue.dart';
import '../data/route_cache.dart';

const _deliveryOptions = <String, String>{
  'entregado_conforme': 'ENTREGADO',
  'rechazado_total': 'NO ENTREGADO',
  'entrega_parcial': 'ENTREGA PARCIAL',
};

const _reasonOptions = <String, List<String>>{
  'rechazado_total': [
    'Cliente cerrado',
    'Domicilio incorrecto',
    'Rechazo del cliente',
    'Unidad con desperfecto',
    'Otro motivo',
  ],
  'entrega_parcial': [
    'Faltante de mercadería',
    'Mercadería dañada',
    'Recepción parcial autorizada',
    'Otro motivo',
  ],
};

class RouteDetailsScreen extends StatefulWidget {
  const RouteDetailsScreen({
    required this.route,
    required this.isOffline,
    required this.apiBaseUrl,
    required this.authToken,
    super.key,
  });

  final Map<String, dynamic> route;
  final bool isOffline;
  final String apiBaseUrl;
  final String authToken;

  @override
  State<RouteDetailsScreen> createState() => _RouteDetailsScreenState();
}

class _RouteDetailsScreenState extends State<RouteDetailsScreen> {
  final ImagePicker _imagePicker = ImagePicker();
  final Set<String> _submittingRemitos = {};
  final Set<String> _queuedRemitos = {};
  final Map<String, String> _selectedStatuses = {};
  final Map<String, String> _selectedReasons = {};
  final Map<String, TextEditingController> _customReasonControllers = {};
  StreamSubscription<Position>? _trackingSubscription;
  late final List<Map<String, dynamic>> _remitos;
  bool _isOffline = false;
  bool _trackingConsentGiven = false;
  bool _trackingEnabled = false;
  bool _trackingBusy = false;
  bool _locationSending = false;
  String? _trackingError;

  @override
  void initState() {
    super.initState();
    _isOffline = widget.isOffline;
    _remitos = (widget.route['remitos'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .toList();
    _loadPendingDeliveries();
    _restoreTrackingConsent();
  }

  @override
  void dispose() {
    unawaited(_trackingSubscription?.cancel());
    for (final controller in _customReasonControllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _loadPendingDeliveries() async {
    final routeId = widget.route['route_id']?.toString();
    if (routeId == null) return;
    final pending = await DeliveryQueue.instance.findForRoute(routeId);
    if (!mounted) return;
    setState(() {
      _queuedRemitos.addAll(pending.map((item) => item.remitoId));
    });
  }

  bool _isCompleted(Map<String, dynamic> remito) =>
      ['entregado', 'parcial', 'rechazado'].contains(remito['status']);

  TextEditingController _customReasonController(String remitoId) =>
      _customReasonControllers.putIfAbsent(
        remitoId,
        TextEditingController.new,
      );

  Uri _endpoint(String path) {
    final baseUri = Uri.tryParse(widget.apiBaseUrl.trim());
    if (baseUri == null ||
        !baseUri.hasScheme ||
        (baseUri.scheme != 'http' && baseUri.scheme != 'https') ||
        baseUri.host.isEmpty) {
      throw const FormatException('La URL del backend no es válida.');
    }
    return baseUri.replace(
      path: '${baseUri.path.replaceFirst(RegExp(r'/$'), '')}$path',
      query: null,
      fragment: null,
    );
  }

  bool get _routeIsActive => widget.route['route_status'] == 'en_curso';

  Future<void> _restoreTrackingConsent() async {
    final routeId = widget.route['route_id']?.toString();
    if (!_routeIsActive ||
        _isOffline ||
        widget.authToken.isEmpty ||
        routeId == null) {
      return;
    }
    try {
      final response = await http.get(
        _endpoint('/api/routes/$routeId/tracking/consent'),
        headers: {'Authorization': '******'},
      ).timeout(const Duration(seconds: 15));
      final body = jsonDecode(response.body);
      if (response.statusCode < 200 ||
          response.statusCode >= 300 ||
          body is! Map<String, dynamic> ||
          body['tracking_enabled'] != true) {
        return;
      }
      if (!mounted) return;
      setState(() => _trackingConsentGiven = true);
      final permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.always ||
          permission == LocationPermission.whileInUse) {
        await _startLocationStream();
      }
    } on Exception catch (error) {
      if (mounted) {
        setState(() => _trackingError = 'No se pudo consultar el consentimiento: $error');
      }
    }
  }

  Future<LocationPermission?> _requestLocationPermission() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      _showMessage('Activá los servicios de ubicación del dispositivo.', isError: true);
      return null;
    }
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    if (permission == LocationPermission.deniedForever) {
      _showMessage(
        'El permiso de ubicación está bloqueado. Habilitalo desde los ajustes de la app.',
        isError: true,
      );
      await Geolocator.openAppSettings();
      return null;
    }
    if (permission == LocationPermission.denied) {
      _showMessage('Se necesita permiso de ubicación para compartir la ruta.', isError: true);
      return null;
    }
    return permission;
  }

  Future<void> _enableTracking() async {
    final routeId = widget.route['route_id']?.toString();
    if (!_routeIsActive ||
        routeId == null ||
        _isOffline ||
        widget.authToken.isEmpty) {
      _showMessage(
        'El seguimiento requiere una ruta activa y conexión al servidor.',
        isError: true,
      );
      return;
    }
    final accepted = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Activar seguimiento de esta ruta'),
        content: const Text(
          'La ubicación se compartirá aproximadamente cada minuto mientras esta ruta esté activa. '
          'Los clientes autorizados podrán ver el avance de sus propias entregas. '
          'Podés detener y revocar el seguimiento en cualquier momento.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Ahora no'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Acepto y continuar'),
          ),
        ],
      ),
    );
    if (accepted != true || !mounted) return;

    setState(() {
      _trackingBusy = true;
      _trackingError = null;
    });
    try {
      final permission = await _requestLocationPermission();
      if (permission == null || !mounted) return;
      final response = await http.put(
        _endpoint('/api/routes/$routeId/tracking/consent'),
        headers: {
          'Authorization': '******',
          'Content-Type': 'application/json',
        },
        body: jsonEncode({'accepted': true}),
      ).timeout(const Duration(seconds: 15));
      final body = jsonDecode(response.body);
      if (response.statusCode < 200 ||
          response.statusCode >= 300 ||
          body is! Map<String, dynamic>) {
        throw StateError(
          body is Map<String, dynamic>
              ? body['error']?.toString() ?? 'No se pudo registrar el consentimiento.'
              : 'El servidor devolvió una respuesta inválida.',
        );
      }
      setState(() => _trackingConsentGiven = true);
      await _startLocationStream();
      _showMessage('Seguimiento activado para esta ruta.');
    } on SocketException {
      _showMessage('Sin conexión: no se pudo registrar el consentimiento.', isError: true);
    } on TimeoutException {
      _showMessage('El servidor tardó demasiado al activar el seguimiento.', isError: true);
    } on StateError catch (error) {
      _showMessage(error.message, isError: true);
    } on Exception catch (error) {
      _showMessage('No se pudo activar el seguimiento: $error', isError: true);
    } finally {
      if (mounted) setState(() => _trackingBusy = false);
    }
  }

  Future<void> _startLocationStream() async {
    await _trackingSubscription?.cancel();
    final settings = Platform.isAndroid
        ? AndroidSettings(
            accuracy: LocationAccuracy.high,
            distanceFilter: 0,
            intervalDuration: const Duration(minutes: 1),
            foregroundNotificationConfig: const ForegroundNotificationConfig(
              notificationTitle: 'Seguimiento de ruta activo',
              notificationText: 'Se comparte la ubicación de esta ruta.',
              enableWakeLock: true,
              setOngoing: true,
            ),
          )
        : Platform.isIOS
            ? AppleSettings(
                accuracy: LocationAccuracy.high,
                distanceFilter: 0,
                activityType: ActivityType.automotiveNavigation,
                pauseLocationUpdatesAutomatically: false,
                allowBackgroundLocationUpdates: true,
                showBackgroundLocationIndicator: true,
              )
            : const LocationSettings(
                accuracy: LocationAccuracy.high,
                distanceFilter: 0,
                timeLimit: Duration(minutes: 2),
              );
    _trackingSubscription = Geolocator.getPositionStream(
      locationSettings: settings,
    ).listen(
      (position) => unawaited(_sendLocation(position)),
      onError: (Object error) {
        if (mounted) {
          setState(() => _trackingError = 'Error de ubicación: $error');
        }
      },
    );
    if (mounted) {
      setState(() {
        _trackingEnabled = true;
        _trackingError = null;
      });
    }
  }

  Future<void> _sendLocation(Position position) async {
    if (_locationSending || !_trackingEnabled || !mounted) return;
    final routeId = widget.route['route_id']?.toString();
    if (routeId == null) return;
    _locationSending = true;
    try {
      final response = await http.post(
        _endpoint('/api/routes/$routeId/tracking/location'),
        headers: {
          'Authorization': '******',
          'Content-Type': 'application/json',
        },
        body: jsonEncode({
          'latitude': position.latitude,
          'longitude': position.longitude,
          'accuracy_m': position.accuracy,
          'captured_at': position.timestamp.toUtc().toIso8601String(),
        }),
      ).timeout(const Duration(seconds: 15));
      final body = jsonDecode(response.body);
      if (response.statusCode == 403 || response.statusCode == 404) {
        await _trackingSubscription?.cancel();
        if (mounted) {
          setState(() {
            _trackingSubscription = null;
            _trackingEnabled = false;
            _trackingError =
                'La ruta dejó de aceptar ubicaciones; el seguimiento se detuvo.';
          });
        }
        return;
      }
      if (response.statusCode < 200 ||
          response.statusCode >= 300 ||
          body is! Map<String, dynamic>) {
        throw StateError(
          body is Map<String, dynamic>
              ? body['error']?.toString() ?? 'No se pudo enviar la ubicación.'
              : 'El servidor devolvió una respuesta inválida.',
        );
      }
      if (mounted && _trackingError != null) {
        setState(() => _trackingError = null);
      }
    } on Exception catch (error) {
      if (mounted) {
        setState(() => _trackingError = 'Ubicación pendiente de sincronización: $error');
      }
    } finally {
      _locationSending = false;
    }
  }

  Future<void> _revokeTracking() async {
    final routeId = widget.route['route_id']?.toString();
    await _trackingSubscription?.cancel();
    if (mounted) {
      setState(() {
        _trackingSubscription = null;
        _trackingEnabled = false;
        _trackingBusy = true;
      });
    }
    if (routeId == null || _isOffline || widget.authToken.isEmpty) {
      if (mounted) {
        setState(() => _trackingBusy = false);
        _showMessage(
          'Seguimiento detenido en el dispositivo; la revocación quedó pendiente.',
          isError: true,
        );
      }
      return;
    }
    try {
      final response = await http.put(
        _endpoint('/api/routes/$routeId/tracking/consent'),
        headers: {
          'Authorization': '******',
          'Content-Type': 'application/json',
        },
        body: jsonEncode({'accepted': false}),
      ).timeout(const Duration(seconds: 15));
      final body = jsonDecode(response.body);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw StateError(
          body is Map<String, dynamic>
              ? body['error']?.toString() ?? 'No se pudo revocar el consentimiento.'
              : 'No se pudo revocar el consentimiento.',
        );
      }
      if (mounted) {
        setState(() {
          _trackingConsentGiven = false;
          _trackingError = null;
        });
        _showMessage('Seguimiento detenido y consentimiento revocado.');
      }
    } on Exception catch (error) {
      if (mounted) {
        setState(() => _trackingError =
            'Seguimiento detenido localmente; no se confirmó la revocación: $error');
      }
    } finally {
      if (mounted) setState(() => _trackingBusy = false);
    }
  }

  Future<void> _captureAndSubmit(Map<String, dynamic> remito) async {
    final remitoId = remito['id']?.toString();
    final routeId = widget.route['route_id']?.toString();
    final status = _selectedStatuses[remitoId];
    if (remitoId == null || routeId == null || status == null) {
      _showMessage('Elegí un resultado antes de rendir el remito.');
      return;
    }
    final reasons = _reasonOptions[status];
    final reason = _selectedReasons[remitoId];
    if (reasons != null && reason == null) {
      _showMessage('Seleccioná el motivo de la incidencia.');
      return;
    }
    final customReason = reason == 'Otro motivo'
        ? _customReasonController(remitoId).text.trim()
        : null;
    if (reason == 'Otro motivo' &&
        (customReason == null || customReason.isEmpty)) {
      _showMessage('Describí brevemente el otro motivo.');
      return;
    }

    final XFile? photo;
    try {
      photo = await _imagePicker.pickImage(
        source: ImageSource.camera,
        imageQuality: 85,
      );
    } catch (error) {
      _showMessage('No se pudo abrir la cámara: $error', isError: true);
      return;
    }
    if (photo == null || !mounted) return;

    setState(() => _submittingRemitos.add(remitoId));
    try {
      if (_isOffline || widget.authToken.isEmpty) {
        await _enqueueDelivery(
          routeId: routeId,
          remitoId: remitoId,
          photoPath: photo.path,
          status: status,
          reasonCode: reason,
          customReason: customReason,
        );
        return;
      }

      try {
        final response = await _sendEvidence(
          routeId: routeId,
          remitoId: remitoId,
          photoPath: photo.path,
          status: status,
          reasonCode: reason,
          customReason: customReason,
        );
        _markRemitoSubmitted(remito, response['status']?.toString() ?? '');
        final savedStatus = response['status'];
        if (savedStatus is String) {
          await RouteCache.instance.updateRemitoStatus(
            routeId,
            remitoId,
            savedStatus,
          );
        }
        _showMessage(
          'Comprobante validado. PDF: ${response['file_saved'] ?? ''}',
        );
      } on SocketException {
        await _enqueueDelivery(
          routeId: routeId,
          remitoId: remitoId,
          photoPath: photo.path,
          status: status,
          reasonCode: reason,
          customReason: customReason,
        );
      } on TimeoutException {
        await _enqueueDelivery(
          routeId: routeId,
          remitoId: remitoId,
          photoPath: photo.path,
          status: status,
          reasonCode: reason,
          customReason: customReason,
        );
      } on http.ClientException {
        await _enqueueDelivery(
          routeId: routeId,
          remitoId: remitoId,
          photoPath: photo.path,
          status: status,
          reasonCode: reason,
          customReason: customReason,
        );
      }
    } on StateError catch (error) {
      _showMessage(error.message, isError: true);
    } on Exception catch (error) {
      _showMessage('No se pudo rendir el remito: $error', isError: true);
    } finally {
      if (mounted) setState(() => _submittingRemitos.remove(remitoId));
    }
  }

  Future<Map<String, dynamic>> _sendEvidence({
    required String routeId,
    required String remitoId,
    required String photoPath,
    required String status,
    String? reasonCode,
    String? customReason,
  }) async {
    final request = http.MultipartRequest(
      'POST',
      _endpoint('/api/deliveries/events/with-evidence'),
    )
      ..headers['Authorization'] = 'Bearer ${widget.authToken}'
      ..fields['route_id'] = routeId
      ..fields['remito_id'] = remitoId
      ..fields['status'] = status;
    if (reasonCode != null) request.fields['reason_code'] = reasonCode;
    if (customReason != null) request.fields['custom_reason'] = customReason;
    request.files.add(
      await http.MultipartFile.fromPath(
        'photo',
        photoPath,
        filename: 'remito.jpg',
        contentType: MediaType('image', 'jpeg'),
      ),
    );

    final streamedResponse =
        await request.send().timeout(const Duration(seconds: 90));
    final response = await http.Response.fromStream(streamedResponse);
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('La respuesta del servidor no es válida.');
    }
    final body = decoded;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        body['message']?.toString() ??
            body['error']?.toString() ??
            'No se pudo validar la foto del remito.',
      );
    }
    return body;
  }

  Future<void> _enqueueDelivery({
    required String routeId,
    required String remitoId,
    required String photoPath,
    required String status,
    String? reasonCode,
    String? customReason,
  }) async {
    await DeliveryQueue.instance.enqueue(
      routeId: routeId,
      remitoId: remitoId,
      sourcePath: photoPath,
      status: status,
      reasonCode: reasonCode,
      customReason: customReason,
    );
    if (!mounted) return;
    setState(() {
      _queuedRemitos.add(remitoId);
      _isOffline = true;
    });
    _showMessage(
      'Rendición guardada localmente. No se marcará como entregada hasta validar el OCR al sincronizar.',
    );
  }

  void _markRemitoSubmitted(Map<String, dynamic> remito, String status) {
    if (!mounted) return;
    setState(() {
      remito['status'] = status;
      _queuedRemitos.remove(remito['id']?.toString());
    });
  }

  void _showMessage(String message, {bool isError = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          backgroundColor:
              isError ? const Color(0xFFEF4444) : const Color(0xFF10B981),
          content: Text(message),
        ),
      );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text('Ruta ${widget.route['route_code'] ?? ''}'),
        actions: [
          if (_queuedRemitos.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(right: 14),
              child: Center(
                child: Chip(
                  avatar: const Icon(Icons.sync, size: 18),
                  label: Text('${_queuedRemitos.length} pendientes'),
                ),
              ),
            ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
        children: [
          if (_isOffline)
            Card(
              color: const Color(0xFFFFFBEB),
              child: const ListTile(
                leading: Icon(Icons.cloud_off, color: Color(0xFFB45309)),
                title: Text('Modo offline'),
                subtitle: Text(
                  'Las rendiciones se guardan en el dispositivo y se validan al sincronizar.',
                ),
              ),
            ),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${widget.route['route_code'] ?? 'Hoja de ruta'}',
                    style: Theme.of(context).textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                  ),
                  const SizedBox(height: 8),
                  _RouteDetailLine(
                    icon: Icons.event_outlined,
                    text:
                        'Viaje: ${widget.route['scheduled_date'] ?? 'Sin fecha'}',
                  ),
                  _RouteDetailLine(
                    icon: Icons.warehouse_outlined,
                    text:
                        'Origen: ${widget.route['origin_warehouse_name'] ?? 'No informado'}',
                  ),
                  _RouteDetailLine(
                    icon: Icons.local_shipping_outlined,
                    text:
                        'Transportista: ${widget.route['carrier_company'] ?? 'No informado'}',
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(
                        _trackingEnabled ? Icons.gps_fixed : Icons.gps_not_fixed,
                        color: _trackingEnabled
                            ? const Color(0xFF10B981)
                            : const Color(0xFF4F46E5),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          _trackingEnabled
                              ? 'Seguimiento de ruta activo'
                              : _trackingConsentGiven
                                  ? 'Seguimiento autorizado'
                                  : 'Seguimiento de ubicación',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                      if (_trackingBusy)
                        const SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      else if (_trackingEnabled)
                        TextButton(
                          onPressed: _revokeTracking,
                          child: const Text('Detener'),
                        )
                      else
                        TextButton(
                          onPressed: _routeIsActive && !_isOffline
                              ? _enableTracking
                              : null,
                          child: Text(
                            _trackingConsentGiven ? 'Reanudar' : 'Activar',
                          ),
                        ),
                    ],
                  ),
                  Text(
                    !_routeIsActive
                        ? 'Disponible cuando el control de andén habilite la ruta.'
                        : _isOffline
                            ? 'Conectate para registrar el consentimiento y compartir la ubicación.'
                            : _trackingEnabled
                                ? 'La app envía la ubicación aproximadamente cada minuto.'
                                : 'Solo se comparte la ubicación de esta ruta y podés revocar el permiso.',
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  if (_trackingError != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      _trackingError!,
                      style: const TextStyle(color: Color(0xFFEF4444)),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          Text(
            'Paradas · ${_remitos.length}',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
          ),
          if (_remitos.isEmpty)
            const Card(
              child:
                  ListTile(title: Text('Esta ruta todavía no tiene paradas.')),
            ),
          ..._remitos.map((remito) {
            final id = remito['id']?.toString() ?? '';
            final selectedStatus = _selectedStatuses[id];
            final availableReasons =
                selectedStatus == null ? null : _reasonOptions[selectedStatus];
            final reason = _selectedReasons[id];
            final isQueued = _queuedRemitos.contains(id);
            final isCompleted = _isCompleted(remito);
            final isSubmitting = _submittingRemitos.contains(id);
            final remitoNumber =
                remito['remito_number']?.toString() ?? 'Sin número';
            return Card(
              margin: const EdgeInsets.only(top: 10),
              clipBehavior: Clip.antiAlias,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        CircleAvatar(
                          backgroundColor: isCompleted
                              ? const Color(0xFFECFDF5)
                              : const Color(0xFFEEF2FF),
                          foregroundColor: isCompleted
                              ? const Color(0xFF10B981)
                              : const Color(0xFF4F46E5),
                          child: Icon(
                            isCompleted
                                ? Icons.check_circle_outline
                                : Icons.place_outlined,
                          ),
                        ),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                remito['client_name']?.toString() ??
                                    'Cliente sin razón social',
                                style: const TextStyle(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              if (remito['client_warehouse_name'] != null)
                                Text(
                                  remito['client_warehouse_name'].toString(),
                                  style: const TextStyle(
                                    color: Color(0xFF64748B),
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              const SizedBox(height: 5),
                              Text(
                                'Remito #$remitoNumber',
                                style: const TextStyle(
                                  color: Color(0xFF334155),
                                  fontSize: 16,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              Text(
                                remito['address']?.toString() ??
                                    'Sin dirección',
                                style:
                                    const TextStyle(color: Color(0xFF64748B)),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        _MetricPill(
                          icon: Icons.scale_outlined,
                          label: '${remito['weight_kg'] ?? 0} kg',
                        ),
                        _MetricPill(
                          icon: Icons.inventory_2_outlined,
                          label: '${remito['volume_m3'] ?? 0} m³',
                        ),
                        _StatusPill(
                          label: isQueued
                              ? 'PENDIENTE DE VALIDACIÓN'
                              : remito['status']?.toString() ?? 'PENDIENTE',
                          queued: isQueued,
                          status: remito['status']?.toString() ?? '',
                        ),
                      ],
                    ),
                    if (!isCompleted && !isQueued) ...[
                      const SizedBox(height: 16),
                      const Text(
                        'Resultado de la visita',
                        style: TextStyle(fontWeight: FontWeight.w800),
                      ),
                      const SizedBox(height: 8),
                      LayoutBuilder(
                        builder: (context, constraints) {
                          final width = (constraints.maxWidth - 24) / 3;
                          return Row(
                            children: _deliveryOptions.entries.map((entry) {
                              final isSelected = selectedStatus == entry.key;
                              final color = switch (entry.key) {
                                'entregado_conforme' => const Color(0xFF10B981),
                                'rechazado_total' => const Color(0xFFEF4444),
                                _ => const Color(0xFFD97706),
                              };
                              return Padding(
                                padding: const EdgeInsets.only(right: 8),
                                child: SizedBox(
                                  width: width,
                                  child: OutlinedButton(
                                    onPressed: isSubmitting
                                        ? null
                                        : () => setState(() {
                                              _selectedStatuses[id] = entry.key;
                                              _selectedReasons.remove(id);
                                            }),
                                    style: OutlinedButton.styleFrom(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 3,
                                        vertical: 12,
                                      ),
                                      foregroundColor: color,
                                      backgroundColor: isSelected
                                          ? color.withValues(alpha: 0.1)
                                          : null,
                                      side: BorderSide(
                                        color: isSelected
                                            ? color
                                            : color.withValues(alpha: 0.5),
                                        width: isSelected ? 2 : 1,
                                      ),
                                      textStyle: const TextStyle(
                                        fontSize: 10,
                                        fontWeight: FontWeight.w800,
                                      ),
                                    ),
                                    child: Text(
                                      entry.value,
                                      textAlign: TextAlign.center,
                                    ),
                                  ),
                                ),
                              );
                            }).toList(),
                          );
                        },
                      ),
                      if (availableReasons != null) ...[
                        const SizedBox(height: 10),
                        DropdownButtonFormField<String>(
                          initialValue: reason,
                          decoration: const InputDecoration(
                            labelText: 'Motivo tipificado',
                            border: OutlineInputBorder(),
                          ),
                          items: availableReasons
                              .map(
                                (item) => DropdownMenuItem(
                                  value: item,
                                  child: Text(item),
                                ),
                              )
                              .toList(),
                          onChanged: isSubmitting
                              ? null
                              : (value) => setState(() {
                                    if (value == null) {
                                      _selectedReasons.remove(id);
                                    } else {
                                      _selectedReasons[id] = value;
                                    }
                                  }),
                        ),
                      ],
                      if (reason == 'Otro motivo') ...[
                        const SizedBox(height: 10),
                        TextField(
                          controller: _customReasonController(id),
                          maxLength: 2000,
                          decoration: const InputDecoration(
                            labelText: 'Detalle del motivo',
                            border: OutlineInputBorder(),
                          ),
                        ),
                      ],
                      const SizedBox(height: 12),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.icon(
                          onPressed: isSubmitting || selectedStatus == null
                              ? null
                              : () => _captureAndSubmit(remito),
                          icon: isSubmitting
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : const Icon(Icons.camera_alt_outlined),
                          label: Text(
                            isSubmitting
                                ? 'Validando comprobante...'
                                : _isOffline
                                    ? 'Guardar rendición offline'
                                    : 'Fotografiar remito y rendir',
                          ),
                        ),
                      ),
                    ],
                    if (isQueued)
                      const Padding(
                        padding: EdgeInsets.only(top: 12),
                        child: Text(
                          'Guardado localmente. La entrega quedará confirmada al pasar la validación OCR.',
                          style: TextStyle(
                            color: Color(0xFFB45309),
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            );
          }),
        ],
      ),
    );
  }
}

class _RouteDetailLine extends StatelessWidget {
  const _RouteDetailLine({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 5),
        child: Row(
          children: [
            Icon(icon, size: 18, color: const Color(0xFF64748B)),
            const SizedBox(width: 8),
            Expanded(child: Text(text)),
          ],
        ),
      );
}

class _MetricPill extends StatelessWidget {
  const _MetricPill({required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) => Chip(
        avatar: Icon(icon, size: 17),
        label: Text(label),
        visualDensity: VisualDensity.compact,
      );
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({
    required this.label,
    required this.queued,
    required this.status,
  });

  final String label;
  final bool queued;
  final String status;

  @override
  Widget build(BuildContext context) {
    final color = queued
        ? const Color(0xFFD97706)
        : switch (status) {
            'entregado' => const Color(0xFF10B981),
            'parcial' => const Color(0xFFD97706),
            'rechazado' => const Color(0xFFEF4444),
            _ => const Color(0xFF64748B),
          };
    return Chip(
      avatar: Icon(
        queued
            ? Icons.sync
            : status == 'entregado'
                ? Icons.check_circle_outline
                : status == 'rechazado'
                    ? Icons.cancel_outlined
                    : status == 'parcial'
                        ? Icons.warning_amber_outlined
                        : Icons.pending_outlined,
        size: 17,
        color: color,
      ),
      label: Text(label.toUpperCase()),
      labelStyle: TextStyle(
        color: color,
        fontWeight: FontWeight.w800,
        fontSize: 10,
      ),
      backgroundColor: color.withValues(alpha: 0.1),
      side: BorderSide.none,
      visualDensity: VisualDensity.compact,
    );
  }
}
