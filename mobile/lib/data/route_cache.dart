import 'dart:convert';
import 'dart:io';

import 'package:sqflite/sqflite.dart';

class RouteCache {
  RouteCache._();

  static final RouteCache instance = RouteCache._();

  Future<Database>? _database;

  Future<Database> get _db => _database ??= _openDatabase();
  Future<Database> get database => _db;

  Future<Database> _openDatabase() async {
    final path =
        '${await getDatabasesPath()}${Platform.pathSeparator}tms_mobile.db';
    return openDatabase(
      path,
      version: 3,
      onCreate: (db, version) async {
        await db.execute('''
          CREATE TABLE route_cache (
            route_token TEXT PRIMARY KEY,
            route_json TEXT NOT NULL,
            cached_at TEXT NOT NULL
          )
        ''');
        await db.execute('''
          CREATE TABLE delivery_queue (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            route_id TEXT NOT NULL,
            remito_id TEXT NOT NULL,
            photo_path TEXT NOT NULL,
            status TEXT NOT NULL,
            reason_code TEXT,
            custom_reason TEXT,
            created_at TEXT NOT NULL
          )
        ''');
      },
      onUpgrade: (db, oldVersion, newVersion) async {
        if (oldVersion < 2) {
          await db.execute('''
            CREATE TABLE delivery_queue (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              route_id TEXT NOT NULL,
              remito_id TEXT NOT NULL,
              photo_path TEXT NOT NULL,
              status TEXT NOT NULL,
              reason_code TEXT,
              created_at TEXT NOT NULL
            )
          ''');
        }
        if (oldVersion < 3) {
          await db.execute(
            'ALTER TABLE delivery_queue ADD COLUMN custom_reason TEXT',
          );
        }
      },
    );
  }

  Future<void> save(String routeToken, Map<String, dynamic> route) async {
    final db = await _db;
    await db.insert(
      'route_cache',
      {
        'route_token': routeToken,
        'route_json': jsonEncode(route),
        'cached_at': DateTime.now().toUtc().toIso8601String(),
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<Map<String, dynamic>?> find(String routeToken) async {
    final db = await _db;
    final rows = await db.query(
      'route_cache',
      columns: ['route_json'],
      where: 'route_token = ?',
      whereArgs: [routeToken],
      limit: 1,
    );
    if (rows.isEmpty) return null;

    final decoded = jsonDecode(rows.single['route_json']! as String);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException(
          'La hoja de ruta guardada localmente no es válida.');
    }
    return decoded;
  }

  Future<List<Map<String, dynamic>>> findAllRoutes() async {
    final db = await _db;
    final rows = await db.query(
      'route_cache',
      columns: ['route_json'],
      orderBy: 'cached_at DESC',
    );
    final routes = <Map<String, dynamic>>[];
    for (final row in rows) {
      final decoded = jsonDecode(row['route_json']! as String);
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException(
          'Una hoja de ruta guardada localmente no es válida.',
        );
      }
      routes.add(decoded);
    }
    return routes;
  }

  Future<void> updateRemitoStatus(
    String routeId,
    String remitoId,
    String status,
  ) async {
    final db = await _db;
    final rows = await db.query(
      'route_cache',
      columns: ['route_token', 'route_json'],
    );
    for (final row in rows) {
      final decoded = jsonDecode(row['route_json']! as String);
      if (decoded is! Map<String, dynamic> ||
          decoded['route_id']?.toString() != routeId) {
        continue;
      }
      final remitos = decoded['remitos'];
      if (remitos is! List) continue;
      for (final item in remitos) {
        if (item is Map<String, dynamic> &&
            item['id']?.toString() == remitoId) {
          item['status'] = status;
        }
      }
      await save(row['route_token']! as String, decoded);
    }
  }
}
