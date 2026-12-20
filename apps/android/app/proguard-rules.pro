# Keep Retrofit & Gson DTOs intact under R8/ProGuard
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod
-keep class io.teletrack.android.data.remote.** { *; }
-keep class io.teletrack.android.data.model.** { *; }
-keep class io.teletrack.android.data.local.** { *; }
-dontwarn okhttp3.**
-dontwarn okio.**
