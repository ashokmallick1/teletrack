package io.teletrack.android.data.local

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import io.teletrack.android.data.model.CallDirection
import io.teletrack.android.data.model.CallOutcome
import io.teletrack.android.data.model.DataSource
import io.teletrack.android.data.model.SyncStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicLong

data class QueuedLocationPing(
    val id: Long = 0L,
    val latitude: Double,
    val longitude: Double,
    val accuracy: Double,
    val speed: Double,
    val heading: Double,
    val altitude: Double,
    val batteryLevel: Int?,
    val isCharging: Boolean,
    val isMockLocation: Boolean,
    val timestamp: String
)

open class AppDatabase(context: Context) : SQLiteOpenHelper(context.applicationContext, DATABASE_NAME, null, DATABASE_VERSION) {

    private val changeCounter = AtomicLong(0L)
    private val changeSignal = MutableStateFlow(0L)

    private val dao = object : QueuedCallEventDao {

        override suspend fun insert(event: QueuedCallEventEntity): Long = withContext(Dispatchers.IO) {
            val db = writableDatabase
            val values = ContentValues().apply {
                put("sourceCallId", event.sourceCallId)
                put("direction", event.direction.name)
                put("durationSeconds", event.durationSeconds)
                put("startedAt", event.startedAt)
                put("endedAt", event.endedAt)
                put("outcome", event.outcome.name)
                put("outcomeConfidence", event.outcomeConfidence)
                put("phoneNumber", event.phoneNumber)
                put("simSlot", event.simSlot)
                put("simCarrier", event.simCarrier)
                put("phoneAccount", event.phoneAccount)
                put("dataSource", event.dataSource.name)
                put("syncStatus", event.syncStatus.name)
                put("retryCount", event.retryCount)
                put("lastError", event.lastError)
                put("createdAt", event.createdAt)
            }
            val id = db.insertWithOnConflict("queued_call_events", null, values, SQLiteDatabase.CONFLICT_IGNORE)
            if (id > 0) notifyChanged()
            id
        }

        override suspend fun insertAll(events: List<QueuedCallEventEntity>): List<Long> = withContext(Dispatchers.IO) {
            val db = writableDatabase
            val results = mutableListOf<Long>()
            db.beginTransaction()
            try {
                for (event in events) {
                    val values = ContentValues().apply {
                        put("sourceCallId", event.sourceCallId)
                        put("direction", event.direction.name)
                        put("durationSeconds", event.durationSeconds)
                        put("startedAt", event.startedAt)
                        put("endedAt", event.endedAt)
                        put("outcome", event.outcome.name)
                        put("outcomeConfidence", event.outcomeConfidence)
                        put("phoneNumber", event.phoneNumber)
                        put("simSlot", event.simSlot)
                        put("simCarrier", event.simCarrier)
                        put("phoneAccount", event.phoneAccount)
                        put("dataSource", event.dataSource.name)
                        put("syncStatus", event.syncStatus.name)
                        put("retryCount", event.retryCount)
                        put("lastError", event.lastError)
                        put("createdAt", event.createdAt)
                    }
                    val id = db.insertWithOnConflict("queued_call_events", null, values, SQLiteDatabase.CONFLICT_IGNORE)
                    results.add(id)
                }
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
            notifyChanged()
            results
        }

        override suspend fun getPendingEvents(limit: Int): List<QueuedCallEventEntity> = withContext(Dispatchers.IO) {
            val db = readableDatabase
            val cursor = db.rawQuery(
                "SELECT * FROM queued_call_events WHERE syncStatus IN ('PENDING', 'FAILED') AND retryCount < ? ORDER BY startedAt ASC LIMIT ?",
                arrayOf(MAX_RETRY_COUNT.toString(), limit.toString())
            )
            cursor.use { parseEvents(it) }
        }

        override fun observeRecentEvents(limit: Int): Flow<List<QueuedCallEventEntity>> {
            return changeSignal.map {
                val db = readableDatabase
                val cursor = db.rawQuery(
                    "SELECT * FROM queued_call_events ORDER BY startedAt DESC LIMIT ?",
                    arrayOf(limit.toString())
                )
                cursor.use { parseEvents(it) }
            }.flowOn(Dispatchers.IO)
        }

        override fun observePendingCount(): Flow<Int> {
            return changeSignal.map {
                queryPendingCount()
            }.flowOn(Dispatchers.IO)
        }

        override suspend fun getPendingCount(): Int = withContext(Dispatchers.IO) {
            queryPendingCount()
        }

        private fun queryPendingCount(): Int {
            val db = readableDatabase
            val cursor = db.rawQuery(
                "SELECT COUNT(*) FROM queued_call_events WHERE syncStatus IN ('PENDING', 'FAILED') AND retryCount < ?",
                arrayOf(MAX_RETRY_COUNT.toString())
            )
            return cursor.use {
                if (it.moveToFirst()) it.getInt(0) else 0
            }
        }

        override suspend fun getLatestEventTimestamp(): Long? = withContext(Dispatchers.IO) {
            val db = readableDatabase
            // Only consider NATIVE_CALL_LOG rows so manual entries never mask older SIM calls
            val cursor = db.rawQuery(
                "SELECT MAX(startedAt) FROM queued_call_events WHERE dataSource = 'NATIVE_CALL_LOG'",
                null
            )
            cursor.use {
                if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) else null
            }
        }

        override suspend fun updateSyncStatus(ids: List<Long>, status: SyncStatus) = withContext(Dispatchers.IO) {
            if (ids.isEmpty()) return@withContext
            val db = writableDatabase
            val placeholders = ids.joinToString(",") { "?" }
            val args = arrayOf(status.name) + ids.map { it.toString() }.toTypedArray()
            db.execSQL("UPDATE queued_call_events SET syncStatus = ? WHERE id IN ($placeholders)", args)
            notifyChanged()
        }

        override suspend fun recoverStuckSyncing() = withContext(Dispatchers.IO) {
            val db = writableDatabase
            db.execSQL("UPDATE queued_call_events SET syncStatus = 'PENDING' WHERE syncStatus = 'SYNCING'")
            notifyChanged()
        }

        override suspend fun resetAllToPending() = withContext(Dispatchers.IO) {
            val db = writableDatabase
            db.execSQL("UPDATE queued_call_events SET syncStatus = 'PENDING', retryCount = 0")
            notifyChanged()
        }

        override suspend fun markFailedWithRetry(ids: List<Long>, error: String) = withContext(Dispatchers.IO) {
            if (ids.isEmpty()) return@withContext
            val db = writableDatabase
            val placeholders = ids.joinToString(",") { "?" }
            val args = arrayOf(error) + ids.map { it.toString() }.toTypedArray()
            db.execSQL(
                "UPDATE queued_call_events SET syncStatus = 'FAILED', retryCount = retryCount + 1, lastError = ? WHERE id IN ($placeholders)",
                args
            )
            notifyChanged()
        }

        override suspend fun pruneOldSyncedEvents(olderThanTimestamp: Long) = withContext(Dispatchers.IO) {
            val db = writableDatabase
            db.delete(
                "queued_call_events",
                "syncStatus = 'SYNCED' AND createdAt < ?",
                arrayOf(olderThanTimestamp.toString())
            )
            notifyChanged()
        }

        override suspend fun clearAll() = withContext(Dispatchers.IO) {
            val db = writableDatabase
            db.delete("queued_call_events", null, null)
            db.delete("queued_location_pings", null, null)
            notifyChanged()
        }
    }

    fun insertLocationPing(ping: QueuedLocationPing): Long {
        val values = ContentValues().apply {
            put("latitude", ping.latitude)
            put("longitude", ping.longitude)
            put("accuracy", ping.accuracy)
            put("speed", ping.speed)
            put("heading", ping.heading)
            put("altitude", ping.altitude)
            if (ping.batteryLevel != null) put("batteryLevel", ping.batteryLevel) else putNull("batteryLevel")
            put("isCharging", if (ping.isCharging) 1 else 0)
            put("isMockLocation", if (ping.isMockLocation) 1 else 0)
            put("timestamp", ping.timestamp)
        }
        return writableDatabase.insert("queued_location_pings", null, values)
    }

    fun getQueuedLocationPings(limit: Int = 100): List<QueuedLocationPing> {
        val list = mutableListOf<QueuedLocationPing>()
        val cursor = readableDatabase.rawQuery(
            "SELECT * FROM queued_location_pings ORDER BY id ASC LIMIT ?",
            arrayOf(limit.toString())
        )
        cursor.use { c ->
            while (c.moveToNext()) {
                val batteryIdx = c.getColumnIndex("batteryLevel")
                list.add(
                    QueuedLocationPing(
                        id = c.getLong(c.getColumnIndexOrThrow("id")),
                        latitude = c.getDouble(c.getColumnIndexOrThrow("latitude")),
                        longitude = c.getDouble(c.getColumnIndexOrThrow("longitude")),
                        accuracy = c.getDouble(c.getColumnIndexOrThrow("accuracy")),
                        speed = c.getDouble(c.getColumnIndexOrThrow("speed")),
                        heading = c.getDouble(c.getColumnIndexOrThrow("heading")),
                        altitude = c.getDouble(c.getColumnIndexOrThrow("altitude")),
                        batteryLevel = if (batteryIdx >= 0 && !c.isNull(batteryIdx)) c.getInt(batteryIdx) else null,
                        isCharging = c.getInt(c.getColumnIndexOrThrow("isCharging")) == 1,
                        isMockLocation = c.getInt(c.getColumnIndexOrThrow("isMockLocation")) == 1,
                        timestamp = c.getString(c.getColumnIndexOrThrow("timestamp"))
                    )
                )
            }
        }
        return list
    }

    fun deleteQueuedLocationPings(ids: List<Long>) {
        if (ids.isEmpty()) return
        val placeholders = ids.joinToString(",") { "?" }
        writableDatabase.execSQL(
            "DELETE FROM queued_location_pings WHERE id IN ($placeholders)",
            ids.map { it.toString() }.toTypedArray()
        )
    }

    private fun notifyChanged() {
        changeSignal.value = changeCounter.incrementAndGet()
    }

    private fun createLocationQueueTable(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS queued_location_pings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                accuracy REAL NOT NULL DEFAULT 0,
                speed REAL NOT NULL DEFAULT 0,
                heading REAL NOT NULL DEFAULT 0,
                altitude REAL NOT NULL DEFAULT 0,
                batteryLevel INTEGER,
                isCharging INTEGER NOT NULL DEFAULT 0,
                isMockLocation INTEGER NOT NULL DEFAULT 0,
                timestamp TEXT NOT NULL
            )
            """.trimIndent()
        )
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS queued_call_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sourceCallId TEXT UNIQUE,
                direction TEXT NOT NULL,
                durationSeconds INTEGER NOT NULL,
                startedAt INTEGER NOT NULL,
                endedAt INTEGER,
                outcome TEXT NOT NULL,
                outcomeConfidence REAL NOT NULL DEFAULT 1.0,
                phoneNumber TEXT NOT NULL,
                simSlot INTEGER,
                simCarrier TEXT,
                phoneAccount TEXT,
                dataSource TEXT NOT NULL,
                syncStatus TEXT NOT NULL,
                retryCount INTEGER NOT NULL DEFAULT 0,
                lastError TEXT,
                createdAt INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_sync_time ON queued_call_events(syncStatus, startedAt)")
        createLocationQueueTable(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        // Non-destructive additive migrations to preserve unsynced offline records
        if (oldVersion < 2) {
            createLocationQueueTable(db)
        }
    }

    open fun queuedCallEventDao(): QueuedCallEventDao = dao

    companion object {
        private const val DATABASE_NAME = "teletrack_agent.db"
        private const val DATABASE_VERSION = 2
        const val MAX_RETRY_COUNT = 8

        @Volatile
        private var INSTANCE: AppDatabase? = null

        fun getInstance(context: Context): AppDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: AppDatabase(context.applicationContext).also { INSTANCE = it }
            }
        }

        private fun parseEvents(c: Cursor): List<QueuedCallEventEntity> {
            val list = mutableListOf<QueuedCallEventEntity>()
            val idIdx = c.getColumnIndex("id")
            val sourceIdIdx = c.getColumnIndex("sourceCallId")
            val dirIdx = c.getColumnIndex("direction")
            val durIdx = c.getColumnIndex("durationSeconds")
            val startIdx = c.getColumnIndex("startedAt")
            val endIdx = c.getColumnIndex("endedAt")
            val outIdx = c.getColumnIndex("outcome")
            val confIdx = c.getColumnIndex("outcomeConfidence")
            val phoneIdx = c.getColumnIndex("phoneNumber")
            val simSlotIdx = c.getColumnIndex("simSlot")
            val simCarrierIdx = c.getColumnIndex("simCarrier")
            val accountIdx = c.getColumnIndex("phoneAccount")
            val sourceIdx = c.getColumnIndex("dataSource")
            val statusIdx = c.getColumnIndex("syncStatus")
            val retryIdx = c.getColumnIndex("retryCount")
            val errIdx = c.getColumnIndex("lastError")
            val createdIdx = c.getColumnIndex("createdAt")

            while (c.moveToNext()) {
                val dirStr = if (dirIdx >= 0 && !c.isNull(dirIdx)) c.getString(dirIdx) else "UNKNOWN"
                val outStr = if (outIdx >= 0 && !c.isNull(outIdx)) c.getString(outIdx) else "UNKNOWN"
                val sourceStr = if (sourceIdx >= 0 && !c.isNull(sourceIdx)) c.getString(sourceIdx) else "NATIVE_CALL_LOG"
                val statusStr = if (statusIdx >= 0 && !c.isNull(statusIdx)) c.getString(statusIdx) else "PENDING"
                val sourceCallId = if (sourceIdIdx >= 0 && !c.isNull(sourceIdIdx)) c.getString(sourceIdIdx) else ""

                list.add(
                    QueuedCallEventEntity(
                        id = if (idIdx >= 0) c.getLong(idIdx) else 0L,
                        sourceCallId = sourceCallId,
                        direction = try { CallDirection.valueOf(dirStr) } catch (_: Exception) { CallDirection.UNKNOWN },
                        durationSeconds = if (durIdx >= 0) c.getLong(durIdx) else 0L,
                        startedAt = if (startIdx >= 0) c.getLong(startIdx) else 0L,
                        endedAt = if (endIdx >= 0 && !c.isNull(endIdx)) c.getLong(endIdx) else null,
                        outcome = try { CallOutcome.valueOf(outStr) } catch (_: Exception) { CallOutcome.UNKNOWN },
                        outcomeConfidence = if (confIdx >= 0) c.getFloat(confIdx) else 1.0f,
                        phoneNumber = if (phoneIdx >= 0 && !c.isNull(phoneIdx)) c.getString(phoneIdx) else "",
                        simSlot = if (simSlotIdx >= 0 && !c.isNull(simSlotIdx)) c.getInt(simSlotIdx) else null,
                        simCarrier = if (simCarrierIdx >= 0 && !c.isNull(simCarrierIdx)) c.getString(simCarrierIdx) else null,
                        phoneAccount = if (accountIdx >= 0 && !c.isNull(accountIdx)) c.getString(accountIdx) else null,
                        dataSource = try { DataSource.valueOf(sourceStr) } catch (_: Exception) { DataSource.NATIVE_CALL_LOG },
                        syncStatus = try { SyncStatus.valueOf(statusStr) } catch (_: Exception) { SyncStatus.PENDING },
                        retryCount = if (retryIdx >= 0) c.getInt(retryIdx) else 0,
                        lastError = if (errIdx >= 0 && !c.isNull(errIdx)) c.getString(errIdx) else null,
                        createdAt = if (createdIdx >= 0) c.getLong(createdIdx) else System.currentTimeMillis()
                    )
                )
            }
            return list
        }
    }
}
