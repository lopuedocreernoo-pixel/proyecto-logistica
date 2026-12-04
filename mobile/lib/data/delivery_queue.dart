import 'dart:io';

import 'package:sqflite/sqflite.dart';

import 'route_cache.dart';

class PendingDelivery {
  const PendingDelivery({
    required this.id,
    required this.routeId,
    required this.remitoId,
    required this.photoPath,
    required this.status,
    required this.reasonCode,
    required this.customReason,
    required this.createdAt,
  });

  final int id;
  final String routeId;
  final String remitoId;
  final String photoPath;
  final String status;
  final String? reasonCode;
  final String? customReason;
  final String createdAt;
}

class DeliveryQueue {
  DeliveryQueue._();

  static final DeliveryQueue instance = DeliveryQueue._();

  Future<Database> get _db => RouteCache.instance.database;

  Future<PendingDelivery> enqueue({
    required String routeId,
    required String remitoId,
    required String sourcePath,
    required String status,
    String? reasonCode,
    String? customReason,
  }) async {
    final db = await _db;
    final queueDirectory = Directory(
      '${await getDatabasesPath()}${Platform.pathSeparator}pending_deliveries',
    );
    await queueDirectory.create(recursive: true);
    final createdAt = DateTime.now().toUtc().toIso8601String();
    final filename = '${DateTime.now().microsecondsSinceEpoch}_$remitoId.jpg';
    final destination =
        '${queueDirectory.path}${Platform.pathSeparator}$filename';
    await File(sourcePath).copy(destination);
    try {
      final id = await db.insert('delivery_queue', {
        'route_id': routeId,
        'remito_id': remitoId,
        'photo_path': destination,
        'status': status,
        'reason_code': reasonCode,
        'custom_reason': customReason,
        'created_at': createdAt,
      });
      return PendingDelivery(
        id: id,
        routeId: routeId,
        remitoId: remitoId,
        photoPath: destination,
        status: status,
        reasonCode: reasonCode,
        customReason: customReason,
        createdAt: createdAt,
      );
    } catch (_) {
      await File(destination).delete();
      rethrow;
    }
  }

  Future<List<PendingDelivery>> findForRoute(String routeId) async {
    final db = await _db;
    final rows = await db.query(
      'delivery_queue',
      where: 'route_id = ?',
      whereArgs: [routeId],
      orderBy: 'created_at',
    );
    return rows
        .map(
          (row) => PendingDelivery(
            id: row['id']! as int,
            routeId: row['route_id']! as String,
            remitoId: row['remito_id']! as String,
            photoPath: row['photo_path']! as String,
            status: row['status']! as String,
            reasonCode: row['reason_code'] as String?,
            customReason: row['custom_reason'] as String?,
            createdAt: row['created_at']! as String,
          ),
        )
        .toList();
  }

  Future<List<PendingDelivery>> findAll() async {
    final db = await _db;
    final rows = await db.query('delivery_queue', orderBy: 'created_at');
    return rows
        .map(
          (row) => PendingDelivery(
            id: row['id']! as int,
            routeId: row['route_id']! as String,
            remitoId: row['remito_id']! as String,
            photoPath: row['photo_path']! as String,
            status: row['status']! as String,
            reasonCode: row['reason_code'] as String?,
            customReason: row['custom_reason'] as String?,
            createdAt: row['created_at']! as String,
          ),
        )
        .toList();
  }

  Future<void> remove(PendingDelivery delivery) async {
    final db = await _db;
    await db.delete(
      'delivery_queue',
      where: 'id = ?',
      whereArgs: [delivery.id],
    );
    final file = File(delivery.photoPath);
    if (await file.exists()) await file.delete();
  }
}
