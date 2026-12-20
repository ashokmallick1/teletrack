package io.teletrack.android.data.remote

import io.teletrack.android.BuildConfig
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.util.concurrent.TimeUnit

object ApiClient {

    const val DEFAULT_BASE_URL = "https://teletrack.bhashaai.in/"
    const val ALT_API_URL = "https://teletrack-api.bhashaai.in/"
    const val EMULATOR_DEV_URL = "http://10.0.2.2:4100/"

    @Volatile
    private var retrofit: Retrofit? = null
    @Volatile
    private var currentBaseUrl: String = DEFAULT_BASE_URL

    private val sharedHttpClient: OkHttpClient by lazy {
        val logging = HttpLoggingInterceptor().apply {
            level = if (BuildConfig.DEBUG) {
                HttpLoggingInterceptor.Level.BASIC
            } else {
                HttpLoggingInterceptor.Level.NONE
            }
        }
        OkHttpClient.Builder()
            .connectTimeout(25, TimeUnit.SECONDS)
            .readTimeout(25, TimeUnit.SECONDS)
            .writeTimeout(25, TimeUnit.SECONDS)
            .addInterceptor(logging)
            .retryOnConnectionFailure(true)
            .build()
    }

    @Synchronized
    fun getService(baseUrl: String? = null): TeleTrackApiService {
        val targetUrl = normalizeUrl(if (!baseUrl.isNullOrBlank()) baseUrl else currentBaseUrl)

        if (retrofit == null || currentBaseUrl != targetUrl) {
            currentBaseUrl = targetUrl
            retrofit = Retrofit.Builder()
                .baseUrl(targetUrl)
                .client(sharedHttpClient)
                .addConverterFactory(GsonConverterFactory.create())
                .build()
        }

        return retrofit!!.create(TeleTrackApiService::class.java)
    }

    fun getOkHttpClient(): OkHttpClient = sharedHttpClient

    fun normalizeUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        val withScheme = if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
            "https://$trimmed"
        } else {
            trimmed
        }
        return if (withScheme.endsWith("/")) withScheme else "$withScheme/"
    }

    fun isValidServerUrl(rawUrl: String): Boolean {
        val normalized = normalizeUrl(rawUrl)
        return try {
            val uri = java.net.URI(normalized)
            val host = uri.host ?: return false
            val schemeOk = if (BuildConfig.DEBUG) {
                uri.scheme == "https" || uri.scheme == "http"
            } else {
                uri.scheme == "https"
            }
            schemeOk && host.isNotBlank()
        } catch (_: Exception) {
            false
        }
    }
}
