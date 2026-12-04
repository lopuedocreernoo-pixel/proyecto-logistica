import 'dart:convert';
import 'dart:io';
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

import 'data/delivery_queue.dart';
import 'data/route_cache.dart';
import 'screens/qr_scanner_screen.dart';
import 'screens/route_details_screen.dart';

void main() {
  runApp(const TmsMobileApp());
}

class TmsMobileApp extends StatelessWidget {
  const TmsMobileApp({super.key});

  @override
  Widget build(BuildContext context) {
    const indigo = Color(0xFF4F46E5);
    return MaterialApp(
      title: 'TMS Chofer',
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: indigo,
          surface: const Color(0xFFF8FAFC),
        ),
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
        appBarTheme: const AppBarTheme(
          backgroundColor: Colors.white,
          surfaceTintColor: Colors.white,
          centerTitle: false,
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            minimumSize: const Size.fromHeight(56),
            backgroundColor: indigo,
            foregroundColor: Colors.white,
            textStyle: const TextStyle(fontWeight: FontWeight.w700),
          ),
        ),
        useMaterial3: true,
      ),
      home: const DriverHomeScreen(),
    );
  }
}

class DriverHomeScreen extends StatefulWidget {
  const DriverHomeScreen({super.key});

  @override
  State<DriverHomeScreen> createState() => _DriverHomeScreenState();
}

class _DriverHomeScreenState extends State<DriverHomeScreen> {
  final _apiUrlController = TextEditingController(
    text: const String.fromEnvironment(
      'API_BASE_URL',
      defaultValue: 'http://10.0.2.2:4000',
    ),
  );
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  String? _authToken;
  List<Map<String, dynamic>> _routes = [];
  int _pendingDeliveries = 0;
  bool _isOffline = false;
  bool _isBusy = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _loadCachedRoutes();
  }

  @override
  void dispose() {
    _apiUrlController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Uri _apiUri(String path) {
    final baseUri = Uri.tryParse(_apiUrlController.text.trim());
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

  Future<void> _loadCachedRoutes() async {
    try {
      final routes = await RouteCache.instance.findAllRoutes();
      final pending = await DeliveryQueue.instance.findAll();
      if (!mounted) return;
      setState(() {
        _routes = routes;
        _pendingDeliveries = pending.length;
        _isOffline = routes.isNotEmpty;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() =>
          _errorMessage = 'No se pudieron leer los datos locales: $error');
    }
  }

  Future<String> _login() async {
    final response = await http
        .post(
          _apiUri('/api/auth/login'),
          headers: {'Content-Type': 'application/json'},
          body: jsonEncode({
            'email': _emailController.text.trim(),
            'password': _passwordController.text,
          }),
        )
        .timeout(const Duration(seconds: 20));
    final decoded = _decodeResponse(response.body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        decoded['error']?.toString() ?? 'No se pudo iniciar sesión.',
      );
    }
    final token = decoded['token'];
    if (token is! String || token.isEmpty) {
      throw const FormatException('El servidor no devolvió un token válido.');
    }
    return token;
  }

  Map<String, dynamic> _decodeResponse(String responseBody) {
    final decoded = jsonDecode(responseBody);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('La respuesta del servidor no es válida.');
    }
    return decoded;
  }

  Future<void> _loginOnly() async {
    if (_isBusy) return;
    setState(() {
      _isBusy = true;
      _errorMessage = null;
    });

    try {
      if (_emailController.text.trim().isEmpty ||
          _passwordController.text.isEmpty) {
        throw const FormatException(
          'Ingresá tu correo y contraseña para iniciar sesión.',
        );
      }
      final token = await _login();
      if (!mounted) return;
      setState(() => _authToken = token);
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          const SnackBar(
            content: Text(
              'Sesión iniciada. Ya podés escanear el QR sin sincronizar las rutas.',
            ),
          ),
        );
    } on SocketException {
      if (mounted) {
        setState(() => _errorMessage = 'No se pudo conectar al servidor.');
      }
    } on http.ClientException {
      if (mounted) {
        setState(() => _errorMessage = 'No se pudo conectar al servidor.');
      }
    } on TimeoutException {
      if (mounted) {
        setState(
            () => _errorMessage = 'El servidor tardó demasiado en responder.');
      }
    } on StateError catch (error) {
      if (mounted) setState(() => _errorMessage = error.message);
    } on FormatException catch (error) {
      if (mounted) setState(() => _errorMessage = error.message);
    } on Exception catch (error) {
      if (mounted) {
        setState(() => _errorMessage = 'No se pudo iniciar sesión: $error');
      }
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _syncRoutes() async {
    if (_isBusy) return;
    setState(() {
      _isBusy = true;
      _errorMessage = null;
    });

    try {
      var token = _authToken;
      if (token == null) {
        if (_emailController.text.trim().isEmpty ||
            _passwordController.text.isEmpty) {
          throw const FormatException(
            'Ingresá tu correo y contraseña para sincronizar.',
          );
        }
        token = await _login();
        _authToken = token;
      }

      final response = await http.get(
        _apiUri('/api/routes/today'),
        headers: {'Authorization': 'Bearer $token'},
      ).timeout(const Duration(seconds: 25));
      final body = _decodeResponse(response.body);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw StateError(
          body['error']?.toString() ?? 'No se pudieron sincronizar las rutas.',
        );
      }

      final routeData = body['routes'];
      if (routeData is! List) {
        throw const FormatException(
            'La lista de rutas del servidor no es válida.');
      }
      final routes = routeData.whereType<Map<String, dynamic>>().toList();
      for (final route in routes) {
        final routeToken = route['qr_code_token'];
        if (routeToken is String) {
          await RouteCache.instance.save(routeToken, route);
        }
      }

      await _syncPendingDeliveries(token);
      if (!mounted) return;
      setState(() {
        _routes = routes;
        _isOffline = false;
      });
      await _refreshPendingCount();
    } on SocketException {
      await _showCachedRoutes();
    } on http.ClientException {
      await _showCachedRoutes();
    } on TimeoutException {
      await _showCachedRoutes(
        errorMessage:
            'El servidor tardó demasiado; se muestran las rutas guardadas.',
      );
    } on StateError catch (error) {
      if (error.message.contains('Failed host lookup') ||
          error.message.contains('Connection refused')) {
        await _showCachedRoutes();
      } else {
        if (mounted) setState(() => _errorMessage = error.message);
      }
    } on FormatException catch (error) {
      if (mounted) setState(() => _errorMessage = error.message);
    } on Exception catch (error) {
      if (mounted) {
        setState(() => _errorMessage = 'No se pudo sincronizar: $error');
      }
    } finally {
      if (mounted) setState(() => _isBusy = false);
    }
  }

  Future<void> _syncPendingDeliveries(String token) async {
    final pending = await DeliveryQueue.instance.findAll();
    for (final delivery in pending) {
      try {
        final result = await _sendEvidence(
          token: token,
          routeId: delivery.routeId,
          remitoId: delivery.remitoId,
          photoPath: delivery.photoPath,
          status: delivery.status,
          reasonCode: delivery.reasonCode,
          customReason: delivery.customReason,
        );
        if (result['success'] == true) {
          final status = result['status'];
          if (status is String) {
            await RouteCache.instance.updateRemitoStatus(
              delivery.routeId,
              delivery.remitoId,
              status,
            );
          }
          await DeliveryQueue.instance.remove(delivery);
        } else {
          if (mounted) {
            setState(() {
              _errorMessage =
                  'El servidor no confirmó una rendición; quedan archivos pendientes de sincronización.';
            });
          }
          break;
        }
      } on StateError catch (error) {
        if (mounted) {
          setState(() {
            _errorMessage =
                'No se pudo sincronizar ${_pendingLabel(delivery)}: '
                '${error.message}. La evidencia permanece guardada; '
                'revisala antes de eliminarla.';
          });
        }
        continue;
      } on SocketException {
        if (mounted) {
          setState(() {
            _errorMessage =
                'Se perdió la conexión; las rendiciones siguen guardadas en el dispositivo.';
          });
        }
        break;
      } on http.ClientException {
        if (mounted) {
          setState(() {
            _errorMessage =
                'No se pudo conectar al servidor; las rendiciones siguen pendientes.';
          });
        }
        break;
      } on Exception catch (error) {
        if (mounted) {
          setState(() {
            _errorMessage = 'No se pudo sincronizar la rendición: $error';
          });
        }
        break;
      }
    }
  }

  Future<Map<String, dynamic>> _sendEvidence({
    required String token,
    required String routeId,
    required String remitoId,
    required String photoPath,
    required String status,
    String? reasonCode,
    String? customReason,
  }) async {
    final request = http.MultipartRequest(
      'POST',
      _apiUri('/api/deliveries/events/with-evidence'),
    )
      ..headers['Authorization'] = 'Bearer $token'
      ..fields['route_id'] = routeId
      ..fields['remito_id'] = remitoId
      ..fields['status'] = status
      ..files.add(await http.MultipartFile.fromPath('photo', photoPath));
    if (reasonCode != null) request.fields['reason_code'] = reasonCode;
    if (customReason != null) request.fields['custom_reason'] = customReason;
    final streamedResponse =
        await request.send().timeout(const Duration(seconds: 90));
    final response = await http.Response.fromStream(streamedResponse);
    final body = _decodeResponse(response.body);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        body['message']?.toString() ??
            body['error']?.toString() ??
            'No se pudo validar la evidencia.',
      );
    }
    return body;
  }

  Future<void> _showCachedRoutes({String? errorMessage}) async {
    await _loadCachedRoutes();
    if (!mounted) return;
    setState(() {
      _isOffline = true;
      _errorMessage = _routes.isEmpty
          ? 'Sin conexión y todavía no hay rutas guardadas en este dispositivo.'
          : errorMessage;
    });
  }

  Future<void> _refreshPendingCount() async {
    final pending = await DeliveryQueue.instance.findAll();
    if (mounted) setState(() => _pendingDeliveries = pending.length);
  }

  String _pendingLabel(PendingDelivery delivery) {
    for (final route in _routes) {
      if (route['route_id']?.toString() != delivery.routeId) continue;
      final remitos = (route['remitos'] as List<dynamic>? ?? [])
          .whereType<Map<String, dynamic>>();
      for (final remito in remitos) {
        if (remito['id']?.toString() == delivery.remitoId) {
          return '${route['route_code'] ?? 'Ruta'} · '
              'Remito #${remito['remito_number'] ?? delivery.remitoId}';
        }
      }
      return '${route['route_code'] ?? 'Ruta'} · Remito ${delivery.remitoId}';
    }
    return 'Ruta ${delivery.routeId} · Remito ${delivery.remitoId}';
  }

  Future<void> _showPendingDeliveries() async {
    final pending = await DeliveryQueue.instance.findAll();
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Rendiciones pendientes'),
          content: SizedBox(
            width: double.maxFinite,
            child: pending.isEmpty
                ? const Text('No hay evidencias pendientes de sincronización.')
                : ListView.separated(
                    shrinkWrap: true,
                    itemCount: pending.length,
                    separatorBuilder: (_, __) => const Divider(height: 1),
                    itemBuilder: (context, index) {
                      final delivery = pending[index];
                      return ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(_pendingLabel(delivery)),
                        subtitle: Text(
                          '${delivery.status} · ${delivery.createdAt}'
                          '${delivery.customReason == null ? '' : '\n${delivery.customReason}'}',
                        ),
                        trailing: IconButton(
                          tooltip: 'Eliminar evidencia local',
                          icon: const Icon(Icons.delete_outline),
                          onPressed: () async {
                            final shouldDiscard = await showDialog<bool>(
                              context: dialogContext,
                              builder: (confirmContext) => AlertDialog(
                                title: const Text('Eliminar evidencia local'),
                                content: const Text(
                                  'Se eliminarán la foto y la rendición guardadas '
                                  'en este dispositivo. Podrás volver a tomar la '
                                  'foto desde la ruta si sigue disponible.',
                                ),
                                actions: [
                                  TextButton(
                                    onPressed: () =>
                                        Navigator.pop(confirmContext, false),
                                    child: const Text('Cancelar'),
                                  ),
                                  FilledButton(
                                    onPressed: () =>
                                        Navigator.pop(confirmContext, true),
                                    child: const Text('Eliminar'),
                                  ),
                                ],
                              ),
                            );
                            if (shouldDiscard != true) return;
                            try {
                              await DeliveryQueue.instance.remove(delivery);
                              if (!dialogContext.mounted) return;
                              setDialogState(
                                () => pending.removeAt(index),
                              );
                              await _refreshPendingCount();
                            } catch (error) {
                              if (mounted) {
                                setState(() {
                                  _errorMessage =
                                      'No se pudo eliminar la evidencia local: $error';
                                });
                              }
                            }
                          },
                        ),
                      );
                    },
                  ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Cerrar'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _openRoute(
    Map<String, dynamic> route, {
    required bool offline,
  }) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => RouteDetailsScreen(
          route: route,
          isOffline: offline,
          apiBaseUrl: _apiUrlController.text,
          authToken: _authToken ?? '',
        ),
      ),
    );
    await _refreshPendingCount();
    await _loadCachedRoutes();
  }

  Future<void> _openScanner() async {
    if (_authToken == null) {
      setState(() => _errorMessage = 'Iniciá sesión para escanear una ruta.');
      return;
    }
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => QrScannerScreen(
          apiBaseUrl: _apiUrlController.text,
          authToken: _authToken!,
        ),
      ),
    );
    await _loadCachedRoutes();
  }

  @override
  Widget build(BuildContext context) {
    final activeRoutes = _routes.where((route) {
      final status = route['route_status'];
      return status == 'planificada' || status == 'en_curso';
    }).toList();

    return Scaffold(
      appBar: AppBar(
        title: const Text('Operación de ruta'),
        actions: [
          IconButton(
            tooltip: 'Escanear QR',
            onPressed: _authToken == null ? null : _openScanner,
            icon: const Icon(Icons.qr_code_scanner),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Container(
            padding: const EdgeInsets.all(20),
            decoration: BoxDecoration(
              color: const Color(0xFF4F46E5),
              borderRadius: BorderRadius.circular(20),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(Icons.local_shipping_outlined,
                    color: Colors.white, size: 34),
                const SizedBox(height: 12),
                const Text(
                  'Tus rutas, listas para salir',
                  style: TextStyle(
                    color: Colors.white,
                    fontSize: 23,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  '${activeRoutes.length} rutas activas para hoy',
                  style: const TextStyle(color: Colors.white70),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          TextField(
            controller: _apiUrlController,
            keyboardType: TextInputType.url,
            decoration: const InputDecoration(
              labelText: 'URL del backend',
              helperText: 'Emulador Android: http://10.0.2.2:4000. '
                  'Teléfono físico: usá la IP local del equipo y habilitá el acceso LAN.',
              prefixIcon: Icon(Icons.link),
              border: OutlineInputBorder(),
            ),
          ),
          if (_authToken == null) ...[
            const SizedBox(height: 12),
            TextField(
              controller: _emailController,
              keyboardType: TextInputType.emailAddress,
              decoration: const InputDecoration(
                labelText: 'Correo del chofer',
                prefixIcon: Icon(Icons.person_outline),
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _passwordController,
              obscureText: true,
              decoration: const InputDecoration(
                labelText: 'Contraseña',
                prefixIcon: Icon(Icons.lock_outline),
                border: OutlineInputBorder(),
              ),
            ),
          ],
          const SizedBox(height: 14),
          if (_authToken == null)
            OutlinedButton.icon(
              onPressed: _isBusy ? null : _loginOnly,
              icon: const Icon(Icons.login),
              label: const Text('Iniciar sesión para escanear QR'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
              ),
            ),
          if (_authToken == null) const SizedBox(height: 10),
          FilledButton.icon(
            onPressed: _isBusy ? null : _syncRoutes,
            icon: _isBusy
                ? const SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  )
                : const Icon(Icons.sync),
            label: Text(
                _isBusy ? 'Sincronizando...' : 'Sincronizar rutas del día'),
          ),
          if (_authToken != null) ...[
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: _openScanner,
              icon: const Icon(Icons.qr_code_scanner),
              label: const Text('Escanear QR de una ruta'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(52),
              ),
            ),
          ],
          const SizedBox(height: 14),
          _ConnectionBadge(isOffline: _isOffline),
          if (_pendingDeliveries > 0) ...[
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: _showPendingDeliveries,
                icon: const Icon(Icons.sync_problem_outlined),
                label: Text(
                  '$_pendingDeliveries rendición(es) pendiente(s) · Revisar',
                ),
                style: TextButton.styleFrom(
                  foregroundColor: const Color(0xFFB45309),
                  padding: EdgeInsets.zero,
                ),
              ),
            ),
          ],
          if (_errorMessage != null) ...[
            const SizedBox(height: 12),
            _ErrorBanner(message: _errorMessage!),
          ],
          const SizedBox(height: 24),
          Row(
            children: [
              Expanded(
                child: Text(
                  _isOffline ? 'Rutas guardadas' : 'Rutas de hoy',
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                ),
              ),
              Text('${_routes.length}'),
            ],
          ),
          const SizedBox(height: 10),
          if (_routes.isEmpty)
            const Card(
              child: ListTile(
                leading: Icon(Icons.route_outlined),
                title: Text('No hay rutas cargadas.'),
                subtitle: Text('Iniciá sesión y sincronizá para continuar.'),
              ),
            ),
          ..._routes.map(
            (route) => Card(
              clipBehavior: Clip.antiAlias,
              child: ListTile(
                contentPadding:
                    const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                leading: CircleAvatar(
                  backgroundColor: const Color(0xFFEEF2FF),
                  foregroundColor: const Color(0xFF4F46E5),
                  child: const Icon(Icons.route),
                ),
                title: Text(
                  route['route_code']?.toString() ?? 'Hoja de ruta',
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
                subtitle: Text(
                  '${route['scheduled_date'] ?? ''} · '
                  '${(route['remitos'] as List<dynamic>? ?? []).length} paradas · '
                  '${route['route_status'] ?? ''}',
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => _openRoute(route, offline: _isOffline),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ConnectionBadge extends StatelessWidget {
  const _ConnectionBadge({required this.isOffline});

  final bool isOffline;

  @override
  Widget build(BuildContext context) {
    final color = isOffline ? const Color(0xFFB45309) : const Color(0xFF10B981);
    return Row(
      children: [
        Icon(
          isOffline ? Icons.cloud_off_outlined : Icons.cloud_done_outlined,
          color: color,
          size: 19,
        ),
        const SizedBox(width: 8),
        Text(
          isOffline
              ? 'Modo Offline Activado (Datos locales seguros)'
              : 'Conexión sincronizada',
          style: TextStyle(color: color, fontWeight: FontWeight.w700),
        ),
      ],
    );
  }
}

class _ErrorBanner extends StatelessWidget {
  const _ErrorBanner({required this.message});

  final String message;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: const Color(0xFFFEF2F2),
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: const Color(0xFFFECACA)),
        ),
        child: Text(
          message,
          style: const TextStyle(
            color: Color(0xFFB91C1C),
            fontWeight: FontWeight.w600,
          ),
        ),
      );
}
