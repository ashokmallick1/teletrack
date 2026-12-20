package io.teletrack.android.worker

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import io.teletrack.android.repository.CallRepository
import io.teletrack.android.security.TokenStorage

class CallSyncWorker(
    appContext: Context,
    workerParams: WorkerParameters
) : CoroutineWorker(appContext, workerParams) {

    private val tokenStorage = TokenStorage(appContext)

    override suspend fun doWork(): Result {
        if (!tokenStorage.isEnrolled) {
            tokenStorage.lastSyncStatus = "Failed: Device not enrolled"
            return Result.failure()
        }

        return try {
            val repository = CallRepository(applicationContext)
            val outcome = repository.syncNowWithResult()
            Log.d("TeleTrackWorker", "CallSyncWorker result: ${outcome.message} (success=${outcome.success}, retryable=${outcome.retryable})")
            when {
                outcome.success -> Result.success()
                outcome.retryable -> Result.retry()
                else -> Result.failure()
            }
        } catch (e: Exception) {
            Log.e("TeleTrackWorker", "CallSyncWorker error: ${e.message}", e)
            Result.retry()
        }
    }
}
