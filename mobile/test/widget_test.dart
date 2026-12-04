import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:tms_mobile/main.dart';
import 'package:tms_mobile/screens/route_details_screen.dart';

void main() {
  testWidgets('shows login and route synchronization setup', (tester) async {
    await tester.pumpWidget(const TmsMobileApp());

    expect(find.text('URL del backend'), findsOneWidget);
    expect(find.text('Correo del chofer'), findsOneWidget);
    expect(find.text('Contraseña'), findsOneWidget);
    expect(find.text('Iniciar sesión para escanear QR'), findsOneWidget);
    expect(find.text('Sincronizar rutas del día'), findsOneWidget);
    expect(find.text('Escanear QR de una ruta'), findsNothing);
  });

  testWidgets('shows all delivery results and offline evidence capture',
      (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: RouteDetailsScreen(
          route: {
            'route_id': 'route-id',
            'route_code': 'RUTA-001',
            'route_status': 'planificada',
            'scheduled_date': '2026-10-29',
            'remitos': [
              {
                'id': 'remito-id',
                'remito_number': '0001-00045891',
                'client_name': 'Cliente de prueba',
                'address': 'Dirección de prueba',
                'status': 'asignado',
              },
            ],
          },
          isOffline: true,
          apiBaseUrl: 'http://localhost:4000',
          authToken: 'test-token',
        ),
      ),
    );

    expect(find.text('Remito #0001-00045891'), findsOneWidget);
    expect(find.text('ENTREGADO'), findsOneWidget);
    expect(find.text('NO ENTREGADO'), findsOneWidget);
    expect(find.text('ENTREGA PARCIAL'), findsOneWidget);
    await tester.ensureVisible(find.text('NO ENTREGADO'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('NO ENTREGADO'));
    await tester.pump();
    final reasonDropdown = find.byType(DropdownButtonFormField<String>);
    expect(reasonDropdown, findsOneWidget);
    await tester.ensureVisible(reasonDropdown);
    await tester.pumpAndSettle();
    await tester.tap(reasonDropdown);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Otro motivo').last);
    await tester.pumpAndSettle();
    await tester.enterText(
        find.byType(TextField).last, 'Cliente sin recepción');
    expect(find.text('Guardar rendición offline'), findsOneWidget);
    final button = tester.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'Guardar rendición offline'),
    );
    expect(button.onPressed, isNotNull);
  });
}
