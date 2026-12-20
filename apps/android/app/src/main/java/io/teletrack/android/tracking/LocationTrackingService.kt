package io.teletrack.android.tracking

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import io.teletrack.android.data.local.AppDatabase
import io.teletrack.android.data.local.QueuedLocationPing
import io.teletrack.android.data.remote.ApiClient
import io.teletrack.android.security.TokenStorage
import io.teletrack.android.ui.MainActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * TrackHR-style Persistent Foreground Service for Mobile Geolocation & Attendance.
 * Operates strictly between user-initiated Check-In and Check-Out.
 * Uses x-device-api-key authentication and an offline SQLite queue for batch flushing.
 */
class LocationTrackingService : Service(), LocationListener {

    private val serviceScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private var locationManager: LocationManager? = null
    private lateinit var tokenStorage: TokenStorage
    private lateinit var database: AppDatabase

    companion object {
        const val TAG = "TeleTrackLocation"
        const val CHANNEL_ID = "teletrack_field_tracking_channel"
        const val NOTIFICATION_ID = 2026

        const val ACTION_START_TRACKING = "io.teletrack.android.START_LOCATION_TRACKING"
        const val ACTION_STOP_TRACKING = "io.teletrack.android.STOP_LOCATION_TRACKING"

        fun start(context: Context) {
            val intent = Intent(context.applicationContext, LocationTrackingService::class.java).apply {
                action = ACTION_START_TRACKING
            }
            ContextCompat.startForegroundService(context.applicationContext, intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context.applicationContext, LocationTrackingService::class.java).apply {
                action = ACTION_STOP_TRACKING
            }
            context.applicationContext.startService(intent)
        }
    }

    override fun onCreate() {
        super.onCreate()
        tokenStorage = TokenStorage(applicationContext)
        database = AppDatabase.getInstance(applicationContext)
        createNotificationChannel()
        locationManager = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Handle STOP explicitly
        if (intent?.action == ACTION_STOP_TRACKING) {
            tokenStorage.isTrackingOnDuty = false
            stopLocationUpdates()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            Log.i(TAG, "TeleTrack Location Tracking Service Stopped")
            return START_NOT_STICKY
        }

        // For START or START_STICKY restart (intent == null), verify enrollment & active shift
        if (!tokenStorage.isEnrolled || !tokenStorage.isTrackingOnDuty) {
            Log.i(TAG, "Tracking service skipped (enrolled=${tokenStorage.isEnrolled}, onDuty=${tokenStorage.isTrackingOnDuty})")
            stopSelf()
            return START_NOT_STICKY
        }

        if (!hasLocationPermission()) {
            Log.w(TAG, "Location permission missing; cannot start foreground location service")
            stopSelf()
            return START_NOT_STICKY
        }

        try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            } else {
                0
            }
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                buildForegroundNotification("On Duty • Location tracking active"),
                type
            )
            startLocationUpdates()
            serviceScope.launch { flushQueuedPings() }
            Log.i(TAG, "TeleTrack Location Tracking Service Started")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to enter foreground tracking state: ${e.message}", e)
            stopSelf()
            return START_NOT_STICKY
        }

        return START_STICKY
    }

    private fun hasLocationPermission(): Boolean {
        val fine = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarse = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        return fine || coarse
    }

    private fun startLocationUpdates() {
        try {
            locationManager?.let { lm ->
                if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 30_000L, 15f, this)
                }
                if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 30_000L, 15f, this)
                }
            }
        } catch (e: SecurityException) {
            Log.e(TAG, "Location permission missing: ${e.message}")
        }
    }

    private fun stopLocationUpdates() {
        try {
            locationManager?.removeUpdates(this)
        } catch (e: SecurityException) {
            Log.e(TAG, "Error removing location updates: ${e.message}")
        }
    }

    override fun onLocationChanged(location: Location) {
        val isMock = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            location.isMock
        } else {
            @Suppress("DEPRECATION")
            location.isFromMockProvider
        }

        val (batteryLevel, isCharging) = getBatteryInfo()
        val isoDate = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date(location.time.takeIf { it > 0 } ?: System.currentTimeMillis()))

        val ping = QueuedLocationPing(
            latitude = location.latitude,
            longitude = location.longitude,
            accuracy = if (location.hasAccuracy()) location.accuracy.toDouble() else 0.0,
            speed = if (location.hasSpeed()) (location.speed * 3.6f).toDouble() else 0.0,
            heading = if (location.hasBearing()) location.bearing.toDouble() else 0.0,
            altitude = if (location.hasAltitude()) location.altitude else 0.0,
            batteryLevel = batteryLevel,
            isCharging = isCharging,
            isMockLocation = isMock,
            timestamp = isoDate
        )

        serviceScope.launch {
            database.insertLocationPing(ping)
            flushQueuedPings()
        }
    }

    private fun getBatteryInfo(): Pair<Int?, Boolean> {
        return try {
            val batteryIntent = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
            val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
            val percentage = if (level >= 0 && scale > 0) ((level.toFloat() / scale.toFloat()) * 100).toInt() else null
            Pair(percentage, isCharging)
        } catch (_: Exception) {
            Pair(null, false)
        }
    }

    private fun flushQueuedPings() {
        val apiKey = tokenStorage.deviceApiKey ?: return
        val baseUrl = tokenStorage.baseUrl
        if (!ApiClient.isValidServerUrl(baseUrl)) {
            Log.w(TAG, "Refusing to flush pings to invalid server URL")
            return
        }

        val queued = database.getQueuedLocationPings(limit = 100)
        if (queued.isEmpty()) return

        val pingsArray = JSONArray()
        for (p in queued) {
            val obj = JSONObject().apply {
                put("latitude", p.latitude)
                put("longitude", p.longitude)
                put("accuracy", p.accuracy)
                put("speed", p.speed)
                put("heading", p.heading)
                put("altitude", p.altitude)
                if (p.batteryLevel != null) put("batteryLevel", p.batteryLevel)
                put("isCharging", p.isCharging)
                put("isMockLocation", p.isMockLocation)
                put("timestamp", p.timestamp)
            }
            pingsArray.put(obj)
        }

        val bodyJson = JSONObject().apply {
            put("pings", pingsArray)
        }

        val endpoint = "${ApiClient.normalizeUrl(baseUrl)}api/v1/tracking/location/pings"
        val request = Request.Builder()
            .url(endpoint)
            .addHeader("x-device-api-key", apiKey)
            .post(bodyJson.toString().toRequestBody("application/json".toMediaType()))
            .build()

        try {
            ApiClient.getOkHttpClient().newCall(request).execute().use { response ->
                if (response.isSuccessful) {
                    database.deleteQueuedLocationPings(queued.map { it.id })
                    Log.d(TAG, "Flushed ${queued.size} location ping(s)")
                } else {
                    Log.w(TAG, "Location batch rejected: HTTP ${response.code}; retained in SQLite queue")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Location batch deferred offline: ${e.message}")
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "TeleTrack Field Tracking",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Displays live tracking status while your field shift is checked in"
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(statusText: String): Notification {
        val launchIntent = Intent(this, MainActivity::class.java)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
                .setContentTitle("TeleTrack Field Tracking")
                .setContentText(statusText)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentIntent(pendingIntent)
                .setOngoing(true)
                .build()
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
                .setContentTitle("TeleTrack Field Tracking")
                .setContentText(statusText)
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentIntent(pendingIntent)
                .setOngoing(true)
                .build()
        }
    }

    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        stopLocationUpdates()
        serviceScope.cancel()
        super.onDestroy()
        Log.i(TAG, "TeleTrack Location Tracking Service Destroyed")
    }
}
