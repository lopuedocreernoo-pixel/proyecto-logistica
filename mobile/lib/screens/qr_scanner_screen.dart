import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:mobile_scanner/mobile_scanner.dart';

import '../data/route_cache.dart';
import 'route_details_screen.dart';

class QrScannerScreen extends StatefulWidget {
  const QrScannerScreen({
    required this.apiBaseUrl,
    required this.authToken,
    super.key,
  });

  final String apiBaseUrl;
  final String authToken;

  @override
  State<QrScannerScreen> createState() => _QrScannerScreenState();
}

class _QrScannerScreenState extends State<QrScannerScreen> {
  static final RegExp _routeTokenPattern = RegExp(
    r'^ROUTE-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    caseSensitive: false,
  );
  final MobileScannerController _controller = MobileScannerController();
  bool _isProcessing = false;

  Future<void> _handleQrScan(String rawValue) async {
    if (_isProcessing) return;
    final routeToken = rawValue.trim();
    if (!_routeTokenPattern.hasMatch(routeToken)) {
      _showError('El QR no contiene un token de hoja de ruta válido.');
      return;
    }

    setState(() => _isProcessing = true);
    await HapticFeedback.selectionClick();
    await _controller.stop();

    try {
      final route = await _downloadRoute(routeToken);
      await RouteCache.instance.save(routeToken, route);
      await _openRoute(route, isOffline: false);
    } on SocketException {
      await _openCachedRoute(routeToken);
    } on TimeoutException {
      await _openCachedRoute(routeToken);
    } on http.ClientException {
      await _openCachedRoute(routeToken);
    } on FormatException catch (error) {
      _showError(error.message);
    } catch (error) {
      _showError('No se pudo cargar la hoja de ruta: $error');
    } finally {
      if (mounted) {
        setState(() => _isProcessing = false);
        await _controller.start();
      }
    }
  }

  Future<Map<String, dynamic>> _downloadRoute(String routeToken) async {
    final baseUri = Uri.tryParse(widget.apiBaseUrl.trim());
    if (baseUri == null ||
        !baseUri.hasScheme ||
        (baseUri.scheme != 'http' && baseUri.scheme != 'https') ||
        baseUri.host.isEmpty) {
      throw const FormatException('La URL del backend no es válida.');
    }
    if (widget.authToken.trim().isEmpty) {
      throw const FormatException(
          'Ingresá el token de autenticación del chofer.');
    }

    final uri = baseUri.replace(
      path:
          '${baseUri.path.replaceFirst(RegExp(r'/$'), '')}/api/routes/token/$routeToken',
      query: null,
      fragment: null,
    );
    final response = await http.get(
      uri,
      headers: {'Authorization': 'Bearer ${widget.authToken.trim()}'},
    ).timeout(const Duration(seconds: 15));

    if (response.statusCode != 200) {
      final message = _readErrorMessage(response.body) ??
          'El servidor respondió con el estado ${response.statusCode}.';
      throw StateError(message);
    }

    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic> ||
        decoded['route_id'] is! String ||
        decoded['route_code'] is! String ||
        decoded['remitos'] is! List) {
      throw const FormatException(
          'El servidor devolvió una hoja de ruta incompleta.');
    }
    return decoded;
  }

  String? _readErrorMessage(String body) {
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic> && decoded['error'] is String) {
        return decoded['error'] as String;
      }
    } on FormatException {
      return null;
    }
    return null;
  }

  Future<void> _openCachedRoute(String routeToken) async {
    try {
      final route = await RouteCache.instance.find(routeToken);
      if (route == null) {
        _showError(
          'No hay conexión y esta hoja de ruta todavía no fue descargada en este dispositivo.',
        );
        return;
      }
      await _openRoute(route, isOffline: true);
    } catch (error) {
      _showError('No se pudo leer la hoja de ruta local: $error');
    }
  }

  Future<void> _openRoute(
    Map<String, dynamic> route, {
    required bool isOffline,
  }) async {
    if (!mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => RouteDetailsScreen(
          route: route,
          isOffline: isOffline,
          apiBaseUrl: widget.apiBaseUrl,
          authToken: widget.authToken,
        ),
      ),
    );
  }

  void _showError(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Escanear hoja de ruta'),
        actions: [
          IconButton(
            tooltip: 'Cambiar cámara',
            onPressed: () => _controller.switchCamera(),
            icon: const Icon(Icons.cameraswitch),
          ),
          IconButton(
            tooltip: 'Linterna',
            onPressed: () => _controller.toggleTorch(),
            icon: const Icon(Icons.flash_on),
          ),
        ],
      ),
      body: Stack(
        fit: StackFit.expand,
        children: [
          MobileScanner(
            controller: _controller,
            onDetect: (capture) {
              for (final barcode in capture.barcodes) {
                final rawValue = barcode.rawValue;
                if (rawValue != null) {
                  _handleQrScan(rawValue);
                  break;
                }
              }
            },
          ),
          Center(
            child: IgnorePointer(
              child: Container(
                width: 270,
                height: 270,
                decoration: BoxDecoration(
                  border: Border.all(color: Colors.white, width: 3),
                  borderRadius: BorderRadius.circular(22),
                ),
              ),
            ),
          ),
          Align(
            alignment: Alignment.bottomCenter,
            child: Container(
              width: double.infinity,
              color: Colors.black54,
              padding: const EdgeInsets.all(16),
              child: Text(
                _isProcessing
                    ? 'Cargando hoja de ruta...'
                    : 'Apuntá la cámara al código QR de la hoja de ruta.',
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white, fontSize: 16),
              ),
            ),
          ),
          if (_isProcessing)
            const Align(
              alignment: Alignment.topCenter,
              child: LinearProgressIndicator(),
            ),
        ],
      ),
    );
  }
}
