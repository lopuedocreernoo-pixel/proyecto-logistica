import 'package:flutter/material.dart';

import 'screens/dock_operator_screen.dart';

void main() {
  runApp(const DockOperatorApp());
}

class DockOperatorApp extends StatelessWidget {
  const DockOperatorApp({super.key});

  @override
  Widget build(BuildContext context) {
    const teal = Color(0xFF0F766E);
    return MaterialApp(
      title: 'Control de Andén',
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: teal,
          surface: const Color(0xFFF8FAFC),
        ),
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
        appBarTheme: const AppBarTheme(
          backgroundColor: Colors.white,
          surfaceTintColor: Colors.white,
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            minimumSize: const Size.fromHeight(52),
            backgroundColor: teal,
            foregroundColor: Colors.white,
            textStyle: const TextStyle(fontWeight: FontWeight.w700),
          ),
        ),
        useMaterial3: true,
      ),
      home: const DockOperatorScreen(),
    );
  }
}
