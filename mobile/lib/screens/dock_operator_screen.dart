import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;

typedef JsonMap = Map<String, dynamic>;

class _ControlDefinition {
  const _ControlDefinition({
    required this.id,
    required this.label,
    required this.valueType,
    required this.isRequired,
  });

  final String id;
  final String label;
  final String valueType;
  final bool isRequired;

  factory _ControlDefinition.fromJson(JsonMap json) {
    return _ControlDefinition(
      id: json['id'].toString(),
      label: json['label'].toString(),
      valueType: json['value_type'].toString(),
      isRequired: json['is_required'] == true,
    );
  }
}

class DockOperatorScreen extends StatefulWidget {
  const DockOperatorScreen({super.key});

  @override
  State<DockOperatorScreen> createState() => _DockOperatorScreenState();
}

class _DockOperatorScreenState extends State<DockOperatorScreen> {
  final _apiUrlController = TextEditingController(
    text: const String.fromEnvironment(
      'API_BASE_URL',
      defaultValue: 'http://10.0.2.2:4000',
    ),
  );
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _plateController = TextEditingController();
  final _nonconformityCommentsController = TextEditingController();
  final _observationsController = TextEditingController();
  final _httpClient = http.Client();

  String? _token;
  String? _operatorName;
  String? _message;
  bool _messageIsError = false;
  bool _busy = false;
  bool _obscurePassword = true;
  List<JsonMap> _candidates = [];
  JsonMap? _selectedCandidate;
  List<_ControlDefinition> _vehicleControls = [];
  List<_ControlDefinition> _cargoControls = [];
  List<_ControlDefinition> _dockControls = [];
  final Map<String, bool?> _legalChecks = {
    'vtv': null,
    'insurance': null,
    'license': null,
  };
  final Map<String, String> _vehicleControlValues = {};
  final Map<String, String> _cargoControlValues = {};
  final Map<String, String> _dockControlValues = {};
  final Set<String> _verifiedRemitoIds = {};
  bool _loadConditionOk = false;
  bool _checkInComplete = false;
  bool _nonconformityRecorded = false;

  @override
  void dispose() {
    _apiUrlController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    _plateController.dispose();
    _nonconformityCommentsController.dispose();
    _observationsController.dispose();
    _httpClient.close();
    super.dispose();
  }

  Uri _apiUri(String path) {
    final base = _apiUrlController.text.trim().replaceFirst(RegExp(r'/+$'), '');
    final uri = Uri.tryParse('$base$path');
    if (uri == null ||
        !uri.hasScheme ||
        (uri.scheme != 'http' && uri.scheme != 'https') ||
        uri.host.isEmpty) {
      throw const FormatException('La URL del backend no es válida.');
    }
    return uri;
  }

  Future<JsonMap> _request(
    String path, {
    String method = 'GET',
    JsonMap? body,
    String? token,
  }) async {
    final request = http.Request(method, _apiUri(path));
    request.headers['Accept'] = 'application/json';
    if (token != null) {
      request.headers['Authorization'] = 'Bearer $token';
    }
    if (body != null) {
      request.headers['Content-Type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    final streamedResponse =
        await _httpClient.send(request).timeout(const Duration(seconds: 25));
    final response = await http.Response.fromStream(streamedResponse)
        .timeout(const Duration(seconds: 25));
    final decoded = jsonDecode(response.body);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('La respuesta del servidor no es válida.');
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        decoded['error']?.toString() ??
            'El servidor respondió con error (${response.statusCode}).',
      );
    }
    return decoded;
  }

  Future<void> _signIn() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      if (_emailController.text.trim().isEmpty ||
          _passwordController.text.isEmpty) {
        throw const FormatException('Ingresá tu correo y contraseña.');
      }
      final result = await _request(
        '/api/auth/login',
        method: 'POST',
        body: {
          'email': _emailController.text.trim(),
          'password': _passwordController.text,
        },
      );
      final user = result['user'];
      final token = result['token'];
      if (user is! Map<String, dynamic> || token is! String || token.isEmpty) {
        throw const FormatException(
            'El servidor no devolvió una sesión válida.');
      }
      final rawRoles = user['roles'];
      final roles = rawRoles is List
          ? rawRoles.map((role) => role.toString()).toSet()
          : <String>{user['role']?.toString() ?? ''};
      const allowedRoles = {'operario_deposito', 'admin', 'despachante'};
      if (roles.intersection(allowedRoles).isEmpty) {
        throw const FormatException(
          'Esta aplicación es para personal de andén. Tu usuario no tiene un rol habilitado.',
        );
      }

      final controls = await Future.wait([
        _request('/api/controls?category=vehicle', token: token),
        _request('/api/controls?category=cargo', token: token),
        _request('/api/controls?category=dock', token: token),
      ]);
      if (!mounted) return;
      setState(() {
        _token = token;
        _operatorName = user['full_name']?.toString();
        _vehicleControls = _parseControls(controls[0]);
        _cargoControls = _parseControls(controls[1]);
        _dockControls = _parseControls(controls[2]);
        _message = null;
      });
    } catch (error) {
      if (!mounted) return;
      _setMessage(error.toString().replaceFirst('Bad state: ', ''),
          isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  List<_ControlDefinition> _parseControls(JsonMap response) {
    final controls = response['controls'];
    if (controls is! List) return [];
    return controls
        .whereType<Map<String, dynamic>>()
        .where((control) => control['is_active'] == true)
        .map(_ControlDefinition.fromJson)
        .toList();
  }

  Future<void> _searchByPlate() async {
    if (_busy) return;
    final plate = _plateController.text.trim();
    if (plate.length < 3) {
      _setMessage('Ingresá una patente válida para buscar la ruta.',
          isError: true);
      return;
    }
    setState(() {
      _busy = true;
      _message = null;
      _selectedCandidate = null;
      _candidates = [];
    });
    try {
      final response = await _request(
        '/api/inspections/lookup?plate=${Uri.encodeQueryComponent(plate)}',
        token: _token,
      );
      final rawCandidates = response['candidates'];
      final candidates = rawCandidates is List
          ? rawCandidates
              .whereType<Map<String, dynamic>>()
              .toList(growable: false)
          : <JsonMap>[];
      if (!mounted) return;
      setState(() {
        _candidates = candidates;
        _message = candidates.isEmpty
            ? 'No hay rutas disponibles para esa patente.'
            : null;
      });
      if (candidates.length == 1) _selectCandidate(candidates.first);
    } catch (error) {
      if (!mounted) return;
      _setMessage(error.toString().replaceFirst('Bad state: ', ''),
          isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _selectCandidate(JsonMap candidate) {
    setState(() {
      _selectedCandidate = candidate;
      _message = null;
      _legalChecks.updateAll((_, __) => null);
      _vehicleControlValues.clear();
      _cargoControlValues.clear();
      _dockControlValues.clear();
      _verifiedRemitoIds.clear();
      _loadConditionOk = false;
      _checkInComplete = false;
      _nonconformityRecorded = false;
      _nonconformityCommentsController.clear();
      _observationsController.clear();
    });
  }

  bool get _hasPendingSecondControl =>
      _selectedCandidate?['dispatch_audit_status'] ==
      'en_espera_segundo_control';

  bool get _auditApproved =>
      _selectedCandidate?['dispatch_audit_status'] == 'aprobado';

  bool get _unitStepComplete =>
      _checkInComplete || _hasPendingSecondControl || _auditApproved;

  List<JsonMap> get _remitos {
    final raw = _selectedCandidate?['remitos'];
    if (raw is! List) return [];
    return raw.whereType<Map<String, dynamic>>().toList(growable: false);
  }

  Future<void> _submitUnitCheck() async {
    final candidate = _selectedCandidate;
    if (candidate == null || _busy) return;
    if (_legalChecks.values.any((value) => value == null)) {
      _setMessage('Marcá VTV, seguro y licencia antes de continuar.',
          isError: true);
      return;
    }
    final failedCheck = _legalChecks.values.any((value) => value == false);
    if (failedCheck && _nonconformityCommentsController.text.trim().isEmpty) {
      _setMessage(
        'Describí el desvío para registrar el informe de no conformidad.',
        isError: true,
      );
      return;
    }
    if (!_requiredControlsReady(_vehicleControls, _vehicleControlValues)) {
      _setMessage('Completá los controles obligatorios de la unidad.',
          isError: true);
      return;
    }

    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      if (failedCheck) {
        final response = await _request(
          '/api/inspections/nonconformity-reports',
          method: 'POST',
          token: _token,
          body: {
            'route_id': candidate['route_id'],
            'legal_checks': _legalChecks,
            'comments': _nonconformityCommentsController.text.trim(),
          },
        );
        if (!mounted) return;
        setState(() => _nonconformityRecorded = true);
        _setMessage(
          '${response['message'] ?? 'No conformidad registrada.'} La ruta queda bloqueada hasta reemplazar el recurso y repetir el control.',
        );
        return;
      }

      final response = await _request(
        '/api/inspections/check-in',
        method: 'POST',
        token: _token,
        body: {
          'vehicle_id': candidate['vehicle_id'],
          'driver_user_id': candidate['driver_user_id'],
          'route_id': candidate['route_id'],
          'plate': candidate['plate'],
          'carrier_company': candidate['carrier_company'],
          'legal_checks': _legalChecks,
          'control_values': _answers(_vehicleControls, _vehicleControlValues),
        },
      );
      if (!mounted) return;
      setState(() => _checkInComplete = response['success'] == true);
      _setMessage(
          response['message']?.toString() ?? 'Control de unidad registrado.');
    } catch (error) {
      if (!mounted) return;
      _setMessage(error.toString().replaceFirst('Bad state: ', ''),
          isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submitCargoAudit() async {
    final candidate = _selectedCandidate;
    if (candidate == null || _busy) return;
    if (_remitos.isEmpty) {
      _setMessage('La ruta no tiene remitos para verificar.', isError: true);
      return;
    }
    if (_verifiedRemitoIds.length != _remitos.length || !_loadConditionOk) {
      _setMessage(
        'Verificá cada remito y confirmá el estado general de la carga.',
        isError: true,
      );
      return;
    }
    if (!_requiredControlsReady(_cargoControls, _cargoControlValues) ||
        !_requiredControlsReady(_dockControls, _dockControlValues)) {
      _setMessage('Completá los controles obligatorios de carga y andén.',
          isError: true);
      return;
    }

    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      final response = await _request(
        '/api/audits/dispatch',
        method: 'POST',
        token: _token,
        body: {
          'route_id': candidate['route_id'],
          'observations': _observationsController.text.trim(),
          'cargo_verification': {
            'remito_ids': _verifiedRemitoIds.toList(),
            'load_condition_ok': _loadConditionOk,
          },
          'control_values': _answers(_cargoControls, _cargoControlValues),
          'dock_control_values': _answers(_dockControls, _dockControlValues),
        },
      );
      if (!mounted) return;
      setState(() {
        _selectedCandidate = {
          ...candidate,
          'dispatch_audit_status': response['status'],
        };
      });
      _setMessage(
          response['message']?.toString() ?? 'Control de carga registrado.');
    } catch (error) {
      if (!mounted) return;
      _setMessage(error.toString().replaceFirst('Bad state: ', ''),
          isError: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool _requiredControlsReady(
    List<_ControlDefinition> definitions,
    Map<String, String> values,
  ) {
    return definitions.every(
      (control) =>
          !control.isRequired ||
          (values[control.id]?.trim().isNotEmpty ?? false),
    );
  }

  List<JsonMap> _answers(
    List<_ControlDefinition> definitions,
    Map<String, String> values,
  ) {
    return definitions
        .where((control) => values[control.id]?.trim().isNotEmpty ?? false)
        .map(
          (control) => {
            'control_definition_id': control.id,
            'value': values[control.id]!.trim(),
          },
        )
        .toList(growable: false);
  }

  Future<void> _pickControlDate(
    _ControlDefinition control,
    Map<String, String> values,
  ) async {
    final now = DateTime.now();
    final selected = await showDatePicker(
      context: context,
      initialDate: now,
      firstDate: DateTime(2000),
      lastDate: DateTime(2100),
      helpText: control.label,
    );
    if (selected == null || !mounted) return;
    setState(() {
      values[control.id] = '${selected.year.toString().padLeft(4, '0')}-'
          '${selected.month.toString().padLeft(2, '0')}-'
          '${selected.day.toString().padLeft(2, '0')}';
    });
  }

  Widget _controlInput(
    _ControlDefinition control,
    Map<String, String> values,
  ) {
    final value = values[control.id] ?? '';
    final label = '${control.label}${control.isRequired ? ' *' : ''}';
    if (control.valueType == 'boolean') {
      return DropdownButtonFormField<String>(
        key: ValueKey('${_selectedCandidate?["route_id"]}:${control.id}'),
        initialValue: value.isEmpty ? null : value,
        decoration: InputDecoration(labelText: label),
        items: const [
          DropdownMenuItem(value: 'true', child: Text('Sí / Conforme')),
          DropdownMenuItem(value: 'false', child: Text('No / No conforme')),
        ],
        onChanged: _busy
            ? null
            : (selected) {
                if (selected == null) return;
                setState(() => values[control.id] = selected);
              },
      );
    }
    if (control.valueType == 'date') {
      return OutlinedButton.icon(
        onPressed: _busy ? null : () => _pickControlDate(control, values),
        icon: const Icon(Icons.calendar_month),
        label: Text(
            value.isEmpty ? '$label · Seleccionar fecha' : '$label · $value'),
      );
    }
    return TextFormField(
      key: ValueKey('${_selectedCandidate?["route_id"]}:${control.id}'),
      initialValue: value,
      maxLength: 2000,
      decoration: InputDecoration(
        labelText: label,
        border: const OutlineInputBorder(),
      ),
      onChanged: (text) => values[control.id] = text,
    );
  }

  void _setMessage(String message, {bool isError = false}) {
    if (!mounted) return;
    setState(() {
      _message = message;
      _messageIsError = isError;
    });
  }

  void _signOut() {
    setState(() {
      _token = null;
      _operatorName = null;
      _candidates = [];
      _selectedCandidate = null;
      _message = null;
      _plateController.clear();
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_token == null) return _buildLogin();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Control de Andén'),
        actions: [
          IconButton(
            tooltip: 'Cerrar sesión',
            onPressed: _busy ? null : _signOut,
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              _operatorName == null
                  ? 'Operaciones de piso'
                  : 'Hola, $_operatorName',
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 12),
            _buildPlateSearch(),
            if (_message != null) ...[
              const SizedBox(height: 12),
              _messageCard(),
            ],
            if (_candidates.length > 1) ...[
              const SizedBox(height: 16),
              Text('Seleccioná la ruta',
                  style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: 8),
              ..._candidates.map(_candidateTile),
            ],
            if (_selectedCandidate != null) ...[
              const SizedBox(height: 16),
              _buildSelectedRoute(),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildLogin() {
    return Scaffold(
      appBar: AppBar(title: const Text('Control de Andén')),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Icon(Icons.local_shipping_outlined, size: 60),
                  const SizedBox(height: 12),
                  Text(
                    'Ingreso de operadores',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 20),
                  TextField(
                    controller: _apiUrlController,
                    keyboardType: TextInputType.url,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'URL del servidor',
                      hintText: 'https://tu-backend.example.com',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _emailController,
                    keyboardType: TextInputType.emailAddress,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'Correo',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _passwordController,
                    obscureText: _obscurePassword,
                    decoration: InputDecoration(
                      labelText: 'Contraseña',
                      border: const OutlineInputBorder(),
                      suffixIcon: IconButton(
                        onPressed: () => setState(
                          () => _obscurePassword = !_obscurePassword,
                        ),
                        icon: Icon(
                          _obscurePassword
                              ? Icons.visibility
                              : Icons.visibility_off,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  if (_message != null) _messageCard(),
                  FilledButton(
                    onPressed: _busy ? null : _signIn,
                    child: _busy
                        ? const SizedBox(
                            width: 22,
                            height: 22,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Iniciar sesión'),
                  ),
                  const SizedBox(height: 12),
                  const Text(
                    'Requiere un usuario con rol de operario de depósito, administrador o despachante.',
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildPlateSearch() {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'Buscar despacho por patente',
              style: TextStyle(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _plateController,
              textCapitalization: TextCapitalization.characters,
              autocorrect: false,
              textInputAction: TextInputAction.search,
              onSubmitted: (_) => _searchByPlate(),
              decoration: const InputDecoration(
                labelText: 'Patente',
                hintText: 'Ej.: AB123CD',
                border: OutlineInputBorder(),
                prefixIcon: Icon(Icons.search),
              ),
            ),
            const SizedBox(height: 10),
            FilledButton.icon(
              onPressed: _busy ? null : _searchByPlate,
              icon: const Icon(Icons.manage_search),
              label: Text(_busy ? 'Consultando…' : 'Consultar'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _candidateTile(JsonMap candidate) {
    final isSelected = candidate['route_id'] == _selectedCandidate?['route_id'];
    return Card(
      child: ListTile(
        leading: const Icon(Icons.local_shipping),
        title: Text(
          '${candidate['plate'] ?? 'Sin patente'} · ${candidate['route_code'] ?? 'Ruta'}',
        ),
        subtitle: Text(
          '${candidate['driver_name'] ?? 'Sin chofer'} · ${candidate['scheduled_date'] ?? ''}',
        ),
        trailing: isSelected
            ? const Icon(Icons.check_circle)
            : const Icon(Icons.chevron_right),
        onTap: _busy ? null : () => _selectCandidate(candidate),
      ),
    );
  }

  Widget _buildSelectedRoute() {
    final candidate = _selectedCandidate!;
    final routeStatus = candidate['dispatch_audit_status']?.toString();
    final mode = candidate['dispatch_control_mode'] == 'doble_control'
        ? 'Doble control'
        : 'Control único';
    final statusLabel = _auditApproved
        ? 'Salida aprobada'
        : _hasPendingSecondControl
            ? 'Esperando segundo operador'
            : _nonconformityRecorded
                ? 'Bloqueada por no conformidad'
                : _unitStepComplete
                    ? 'Unidad controlada'
                    : 'Pendiente de control';

    return Card(
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(Icons.local_shipping_outlined, size: 32),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${candidate['plate'] ?? ''} · ${candidate['route_code'] ?? 'Ruta'}',
                        style: Theme.of(context).textTheme.titleLarge,
                      ),
                      Text(
                        '${candidate['driver_name'] ?? 'Sin chofer'} · ${candidate['carrier_company'] ?? 'Sin transportista'}',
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
                Chip(label: Text(mode)),
                Chip(label: Text(statusLabel)),
              ],
            ),
            const Divider(height: 28),
            if (routeStatus == 'rechazado')
              const Text(
                  'La auditoría fue rechazada y requiere revisión administrativa.')
            else if (_auditApproved)
              const Text('Los controles de andén ya fueron aprobados.')
            else if (_nonconformityRecorded)
              const Text(
                'Se registró una no conformidad. Reemplazá el recurso desde la gestión de andén y volvé a consultar.',
              )
            else if (!_unitStepComplete)
              _buildUnitControls(candidate)
            else
              _buildCargoControls(candidate),
          ],
        ),
      ),
    );
  }

  Widget _buildUnitControls(JsonMap candidate) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('1. Control de unidad',
            style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 6),
        Text(
            'VTV: ${candidate['vtv_expiration_date'] ?? 'sin vencimiento informado'}'),
        Text(
            'Seguro: ${candidate['insurance_expiration_date'] ?? 'sin vencimiento informado'}'),
        Text(
            'Licencia: ${candidate['license_expiration_date'] ?? 'sin vencimiento informado'}'),
        const SizedBox(height: 12),
        _legalCheck('VTV', 'vtv'),
        _legalCheck('Seguro', 'insurance'),
        _legalCheck('Licencia del chofer', 'license'),
        if (_vehicleControls.isNotEmpty) ...[
          const SizedBox(height: 12),
          const Text('Controles configurados para la unidad'),
          const SizedBox(height: 8),
          ..._vehicleControls.map(
            (control) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _controlInput(control, _vehicleControlValues),
            ),
          ),
        ],
        if (_legalChecks.values.any((value) => value == false)) ...[
          const SizedBox(height: 10),
          TextField(
            controller: _nonconformityCommentsController,
            maxLength: 2000,
            maxLines: 3,
            decoration: const InputDecoration(
              labelText: 'Motivo de la no conformidad *',
              border: OutlineInputBorder(),
            ),
          ),
        ],
        const SizedBox(height: 10),
        FilledButton.icon(
          onPressed: _busy ? null : _submitUnitCheck,
          icon: const Icon(Icons.fact_check_outlined),
          label: Text(
            _legalChecks.values.any((value) => value == false)
                ? 'Registrar no conformidad'
                : 'Aprobar control de unidad',
          ),
        ),
      ],
    );
  }

  Widget _legalCheck(String label, String key) {
    final value = _legalChecks[key];
    return Card(
      color: Colors.white,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        child: Row(
          children: [
            Expanded(
                child: Text(label,
                    style: const TextStyle(fontWeight: FontWeight.w600))),
            DropdownButton<bool?>(
              value: value,
              hint: const Text('Verificar'),
              items: const [
                DropdownMenuItem<bool?>(value: true, child: Text('Conforme')),
                DropdownMenuItem<bool?>(
                    value: false, child: Text('No conforme')),
              ],
              onChanged: _busy
                  ? null
                  : (selected) => setState(() => _legalChecks[key] = selected),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildCargoControls(JsonMap candidate) {
    final isSecondControl = _hasPendingSecondControl;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          isSecondControl
              ? '2. Segundo control de carga'
              : '2. Control de carga y andén',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 6),
        if (isSecondControl)
          const Card(
            color: Color(0xFFFFF7ED),
            child: Padding(
              padding: EdgeInsets.all(12),
              child: Text(
                'Este control debe hacerlo otra persona. Cerrá sesión y volvé a ingresar con el usuario del segundo operador.',
              ),
            ),
          ),
        const SizedBox(height: 4),
        const Text('Confirmá físicamente cada remito y su peso.'),
        const SizedBox(height: 8),
        ..._remitos.map(_remitoCheck),
        CheckboxListTile(
          contentPadding: EdgeInsets.zero,
          value: _loadConditionOk,
          title: const Text(
              'La carga está en condiciones y correctamente asegurada'),
          controlAffinity: ListTileControlAffinity.leading,
          onChanged: _busy
              ? null
              : (value) => setState(() => _loadConditionOk = value ?? false),
        ),
        if (_cargoControls.isNotEmpty) ...[
          const SizedBox(height: 8),
          const Text('Controles de carga'),
          const SizedBox(height: 8),
          ..._cargoControls.map(
            (control) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _controlInput(control, _cargoControlValues),
            ),
          ),
        ],
        if (_dockControls.isNotEmpty) ...[
          const SizedBox(height: 8),
          const Text('Controles de andén'),
          const SizedBox(height: 8),
          ..._dockControls.map(
            (control) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _controlInput(control, _dockControlValues),
            ),
          ),
        ],
        const SizedBox(height: 8),
        TextField(
          controller: _observationsController,
          maxLength: 2000,
          maxLines: 2,
          decoration: const InputDecoration(
            labelText: 'Observaciones (opcional)',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 8),
        FilledButton.icon(
          onPressed: _busy ? null : _submitCargoAudit,
          icon: const Icon(Icons.verified_outlined),
          label: Text(isSecondControl
              ? 'Completar segundo control'
              : 'Registrar control de carga'),
        ),
      ],
    );
  }

  Widget _remitoCheck(JsonMap remito) {
    final id = remito['id']?.toString() ?? '';
    final checked = _verifiedRemitoIds.contains(id);
    return Card(
      color: Colors.white,
      child: CheckboxListTile(
        value: checked,
        controlAffinity: ListTileControlAffinity.leading,
        title: Text('Remito ${remito['remito_number'] ?? ''}'),
        subtitle: Text(
          '${remito['client_name'] ?? ''} · ${remito['weight_kg'] ?? 0} kg',
        ),
        onChanged: _busy || id.isEmpty
            ? null
            : (value) {
                setState(() {
                  if (value == true) {
                    _verifiedRemitoIds.add(id);
                  } else {
                    _verifiedRemitoIds.remove(id);
                  }
                });
              },
      ),
    );
  }

  Widget _messageCard() {
    final isError = _messageIsError;
    return Card(
      color: isError ? const Color(0xFFFEF2F2) : const Color(0xFFECFDF5),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Text(
          _message ?? '',
          style: TextStyle(
            color: isError ? const Color(0xFF991B1B) : const Color(0xFF065F46),
          ),
        ),
      ),
    );
  }
}
