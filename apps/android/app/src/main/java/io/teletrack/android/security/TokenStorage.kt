package io.teletrack.android.security

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

class TokenStorage(context: Context) {

    private val appContext = context.applicationContext

    private val prefs: SharedPreferences = createEncryptedPrefs(appContext)

    private fun createEncryptedPrefs(ctx: Context): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(ctx)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                ctx,
                ENCRYPTED_PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (e: Exception) {
            Log.e("TokenStorage", "EncryptedSharedPreferences unavailable, falling back to private prefs", e)
            ctx.getSharedPreferences(FALLBACK_PREFS_NAME, Context.MODE_PRIVATE)
        }
    }

    var baseUrl: String
        get() = prefs.getString(KEY_BASE_URL, DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL
        set(value) = prefs.edit().putString(KEY_BASE_URL, value.trim()).apply()

    var deviceApiKey: String?
        get() = prefs.getString(KEY_DEVICE_API_KEY, null)
        set(value) = prefs.edit().putString(KEY_DEVICE_API_KEY, value).apply()

    var deviceId: String?
        get() = prefs.getString(KEY_DEVICE_ID, null)
        set(value) = prefs.edit().putString(KEY_DEVICE_ID, value).apply()

    var organizationId: String?
        get() = prefs.getString(KEY_ORG_ID, null)
        set(value) = prefs.edit().putString(KEY_ORG_ID, value).apply()

    var organizationName: String?
        get() = prefs.getString(KEY_ORG_NAME, null)
        set(value) = prefs.edit().putString(KEY_ORG_NAME, value).apply()

    var employeeId: String?
        get() = prefs.getString(KEY_EMPLOYEE_ID, null)
        set(value) = prefs.edit().putString(KEY_EMPLOYEE_ID, value).apply()

    var employeeName: String?
        get() = prefs.getString(KEY_EMPLOYEE_NAME, null)
        set(value) = prefs.edit().putString(KEY_EMPLOYEE_NAME, value).apply()

    var isTrackingOnDuty: Boolean
        get() = prefs.getBoolean(KEY_TRACKING_ON_DUTY, false)
        set(value) = prefs.edit().putBoolean(KEY_TRACKING_ON_DUTY, value).apply()

    var hasLocationConsent: Boolean
        get() = prefs.getBoolean(KEY_LOCATION_CONSENT, false)
        set(value) = prefs.edit().putBoolean(KEY_LOCATION_CONSENT, value).apply()

    var isEnrolled: Boolean
        get() = !deviceApiKey.isNullOrBlank() && !deviceId.isNullOrBlank()
        set(_) {}

    var lastSyncTimestamp: Long
        get() = prefs.getLong(KEY_LAST_SYNC, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_SYNC, value).apply()

    var lastSyncStatus: String
        get() = prefs.getString(KEY_LAST_SYNC_STATUS, "Never Synced") ?: "Never Synced"
        set(value) = prefs.edit().putString(KEY_LAST_SYNC_STATUS, value).apply()

    fun clearSessionOnly() {
        prefs.edit()
            .remove(KEY_DEVICE_API_KEY)
            .remove(KEY_DEVICE_ID)
            .remove(KEY_ORG_ID)
            .remove(KEY_ORG_NAME)
            .remove(KEY_EMPLOYEE_ID)
            .remove(KEY_EMPLOYEE_NAME)
            .putBoolean(KEY_TRACKING_ON_DUTY, false)
            .apply()
    }

    fun clearAll() {
        val currentUrl = baseUrl
        prefs.edit().clear().apply()
        baseUrl = currentUrl
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://teletrack.bhashaai.in"
        private const val ENCRYPTED_PREFS_NAME = "teletrack_encrypted_prefs"
        private const val FALLBACK_PREFS_NAME = "teletrack_secure_prefs"
        private const val KEY_BASE_URL = "key_base_url"
        private const val KEY_DEVICE_API_KEY = "key_device_api_key"
        private const val KEY_DEVICE_ID = "key_device_id"
        private const val KEY_ORG_ID = "key_org_id"
        private const val KEY_ORG_NAME = "key_org_name"
        private const val KEY_EMPLOYEE_ID = "key_employee_id"
        private const val KEY_EMPLOYEE_NAME = "key_employee_name"
        private const val KEY_LAST_SYNC = "key_last_sync"
        private const val KEY_LAST_SYNC_STATUS = "key_last_sync_status"
        private const val KEY_TRACKING_ON_DUTY = "key_tracking_on_duty"
        private const val KEY_LOCATION_CONSENT = "key_location_consent"
    }
}
