package io.teletrack.android.repository

import android.content.Context
import androidx.work.*
import io.teletrack.android.data.local.AppDatabase
import io.teletrack.android.data.local.QueuedCallEventEntity
import io.teletrack.android.data.model.CallRecord
import io.teletrack.android.data.model.DataSource
import io.teletrack.android.data.model.SyncStatus
import io.teletrack.android.data.remote.ApiClient
import io.teletrack.android.data.remote.AssignedLeadDto
import io.teletrack.android.data.remote.IngestBatchRequest
import io.teletrack.android.data.remote.IngestCallEventDto
import io.teletrack.android.data.remote.ServerHealthResponse
import io.teletrack.android.data.source.AuthorizedCallLogDataSource
import io.teletrack.android.data.source.CallDataSource
import io.teletrack.android.security.TokenStorage
import io.teletrack.android.tracking.LocationTrackingService
import io.teletrack.android.worker.CallSyncWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.TimeUnit

data class SyncOutcome(
    val success: Boolean,
    val retryable: Boolean,
    val message: String,
    val inserted: Int = 0,
    val duplicates: Int = 0
)

class CallRepository(
    context: Context,
    private val database: AppDatabase = AppDatabase.getInstance(context.applicationContext),
    val callLogDataSource: CallDataSource = AuthorizedCallLogDataSource()
) {

    private val appContext = context.applicationContext
    private val dao = database.queuedCallEventDao()
    private val tokenStorage = TokenStorage(appContext)

    fun observePendingCount(): Flow<Int> = dao.observePendingCount()

    fun observeRecentEvents(limit: Int = 20): Flow<List<QueuedCallEventEntity>> =
        dao.observeRecentEvents(limit)

    suspend fun pollCallLogAndQueue(forceAll: Boolean = false, triggerWorker: Boolean = true): Int = withContext(Dispatchers.IO) {
        if (!callLogDataSource.isAvailable(appContext)) {
            return@withContext 0
        }

        val latestTimestamp = if (forceAll) 0L else (dao.getLatestEventTimestamp() ?: 0L)

        val records = callLogDataSource.fetchCallEvents(
            context = appContext,
            sinceTimestamp = latestTimestamp,
            limit = 5000
        )

        if (records.isEmpty()) return@withContext 0

        val entities = records.map { r ->
            QueuedCallEventEntity(
                sourceCallId = r.sourceCallId,
                direction = r.direction,
                durationSeconds = r.durationSeconds,
                startedAt = r.startedAt,
                endedAt = r.endedAt,
                outcome = r.outcome,
                outcomeConfidence = r.outcomeConfidence,
                phoneNumber = r.phoneNumber,
                simSlot = r.simSlot,
                simCarrier = r.simCarrier,
                phoneAccount = r.phoneAccount,
                dataSource = r.dataSource,
                syncStatus = SyncStatus.PENDING
            )
        }

        val inserted = dao.insertAll(entities)
        val newCount = inserted.count { it > 0 }

        if (newCount > 0 && triggerWorker) {
            triggerBackgroundSync()
        }

        newCount
    }

    suspend fun recordManualCall(record: CallRecord): Long = withContext(Dispatchers.IO) {
        val entity = QueuedCallEventEntity(
            sourceCallId = record.sourceCallId,
            direction = record.direction,
            durationSeconds = record.durationSeconds,
            startedAt = record.startedAt,
            endedAt = record.endedAt,
            outcome = record.outcome,
            outcomeConfidence = 1.0f,
            phoneNumber = record.phoneNumber,
            dataSource = DataSource.MANUAL_ENTRY,
            syncStatus = SyncStatus.PENDING
        )
        val id = dao.insert(entity)
        if (id > 0) {
            triggerBackgroundSync()
        }
        id
    }

    suspend fun pingServer(targetUrl: String? = null): Result<ServerHealthResponse> = withContext(Dispatchers.IO) {
        try {
            val api = ApiClient.getService(targetUrl ?: tokenStorage.baseUrl)
            val response = api.checkHealth()
            if (response.isSuccessful && response.body() != null) {
                Result.success(response.body()!!)
            } else {
                Result.failure(Exception("HTTP ${response.code()}: ${response.message()}"))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun fetchAssignedLeads(): List<AssignedLeadDto> = withContext(Dispatchers.IO) {
        val apiKey = tokenStorage.deviceApiKey ?: return@withContext emptyList()
        try {
            val api = ApiClient.getService(tokenStorage.baseUrl)
            val response = api.getAssignedLeads(apiKey)
            if (response.isSuccessful && response.body() != null) {
                response.body()!!
            } else {
                emptyList()
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    suspend fun syncNowDirect(forceAll: Boolean = false): String =
        syncNowWithResult(forceAll).message

    suspend fun syncNowWithResult(forceAll: Boolean = false): SyncOutcome = withContext(Dispatchers.IO) {
        syncMutex.withLock {
            val apiKey = tokenStorage.deviceApiKey
            if (apiKey.isNullOrBlank()) {
                return@withLock SyncOutcome(false, false, "Error: Device not enrolled")
            }

            // Recover rows left stuck in SYNCING after process death
            dao.recoverStuckSyncing()

            if (forceAll) {
                dao.resetAllToPending()
            }

            // Do not re-enqueue a competing worker while already syncing
            val newPolled = pollCallLogAndQueue(forceAll = forceAll, triggerWorker = false)

            val isoFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }

            var totalUploaded = 0
            var totalDuplicates = 0
            var totalErrors = 0
            var lastError: String? = null
            var retryable = true

            while (true) {
                val pending = dao.getPendingEvents(limit = 100)
                if (pending.isEmpty()) break

                val ids = pending.map { it.id }
                dao.updateSyncStatus(ids, SyncStatus.SYNCING)

                val dtos = pending.map { evt ->
                    IngestCallEventDto(
                        sourceCallId = evt.sourceCallId,
                        direction = evt.direction.name,
                        durationSeconds = evt.durationSeconds,
                        startedAt = isoFormat.format(Date(evt.startedAt)),
                        endedAt = evt.endedAt?.let { isoFormat.format(Date(it)) },
                        outcome = evt.outcome.name,
                        outcomeConfidence = evt.outcomeConfidence,
                        phoneNumber = evt.phoneNumber,
                        simSlot = evt.simSlot,
                        simCarrier = evt.simCarrier,
                        phoneAccount = evt.phoneAccount,
                        dataSource = evt.dataSource.name
                    )
                }

                val request = IngestBatchRequest(
                    clientTimestamp = isoFormat.format(Date()),
                    events = dtos
                )

                try {
                    val apiService = ApiClient.getService(tokenStorage.baseUrl)
                    val response = apiService.uploadCallBatch(apiKey, request)
                    if (response.isSuccessful && response.body() != null) {
                        val body = response.body()!!
                        totalUploaded += body.inserted
                        totalDuplicates += body.duplicates
                        if (body.errors > 0) {
                            totalErrors += body.errors
                            val err = "Partial batch error: ${body.errors} event(s) rejected"
                            dao.markFailedWithRetry(ids, err)
                            lastError = err
                            break
                        } else {
                            dao.updateSyncStatus(ids, SyncStatus.SYNCED)
                        }
                    } else {
                        val err = "Upload failed: HTTP ${response.code()} ${response.message()}"
                        dao.markFailedWithRetry(ids, err)
                        lastError = err
                        if (response.code() == 401 || response.code() == 403) {
                            tokenStorage.clearSessionOnly()
                            cancelScheduledSync()
                            LocationTrackingService.stop(appContext)
                            retryable = false
                        }
                        break
                    }
                } catch (e: Exception) {
                    val err = "Upload error: ${e.localizedMessage ?: "Connection error"}"
                    dao.markFailedWithRetry(ids, err)
                    lastError = err
                    break
                }
            }

            if (lastError != null) {
                tokenStorage.lastSyncStatus = lastError
                return@withLock SyncOutcome(false, retryable, lastError, totalUploaded, totalDuplicates)
            }

            // Prune synced events older than 30 days to limit PII on device
            val thirtyDaysAgo = System.currentTimeMillis() - 30L * 24 * 60 * 60 * 1000
            dao.pruneOldSyncedEvents(thirtyDaysAgo)

            tokenStorage.lastSyncTimestamp = System.currentTimeMillis()
            val statusText = when {
                totalUploaded > 0 || totalDuplicates > 0 ->
                    "Synced $totalUploaded new call(s) ($totalDuplicates existing)"
                newPolled > 0 ->
                    "Found $newPolled calls (queued)"
                else ->
                    "All call records up to date"
            }
            tokenStorage.lastSyncStatus = statusText
            SyncOutcome(true, false, statusText, totalUploaded, totalDuplicates)
        }
    }

    suspend fun logoutAndWipe() = withContext(Dispatchers.IO) {
        cancelScheduledSync()
        tokenStorage.isTrackingOnDuty = false
        LocationTrackingService.stop(appContext)
        dao.clearAll()
        tokenStorage.clearAll()
    }

    fun triggerBackgroundSync(delaySeconds: Long = 0L) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val builder = OneTimeWorkRequestBuilder<CallSyncWorker>()
            .setConstraints(constraints)
            .setBackoffCriteria(
                BackoffPolicy.EXPONENTIAL,
                WorkRequest.MIN_BACKOFF_MILLIS,
                TimeUnit.MILLISECONDS
            )

        if (delaySeconds > 0L) {
            builder.setInitialDelay(delaySeconds, TimeUnit.SECONDS)
        }

        WorkManager.getInstance(appContext).enqueueUniqueWork(
            UNIQUE_ONE_TIME_WORK,
            ExistingWorkPolicy.KEEP,
            builder.build()
        )
    }

    fun schedulePeriodicSync(intervalMinutes: Long = 15) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val periodicWork = PeriodicWorkRequestBuilder<CallSyncWorker>(
            intervalMinutes,
            TimeUnit.MINUTES
        )
            .setConstraints(constraints)
            .setBackoffCriteria(
                BackoffPolicy.EXPONENTIAL,
                WorkRequest.MIN_BACKOFF_MILLIS,
                TimeUnit.MILLISECONDS
            )
            .build()

        WorkManager.getInstance(appContext).enqueueUniquePeriodicWork(
            UNIQUE_PERIODIC_WORK,
            ExistingPeriodicWorkPolicy.KEEP,
            periodicWork
        )
    }

    fun cancelScheduledSync() {
        val wm = WorkManager.getInstance(appContext)
        wm.cancelUniqueWork(UNIQUE_ONE_TIME_WORK)
        wm.cancelUniqueWork(UNIQUE_PERIODIC_WORK)
    }

    companion object {
        private val syncMutex = Mutex()
        const val UNIQUE_ONE_TIME_WORK = "TeleTrackCallSyncWork"
        const val UNIQUE_PERIODIC_WORK = "TeleTrackPeriodicCallSync"
    }
}
