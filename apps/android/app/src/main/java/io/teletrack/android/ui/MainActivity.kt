package io.teletrack.android.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.lifecycle.lifecycleScope
import io.teletrack.android.repository.CallRepository
import io.teletrack.android.security.TokenStorage
import io.teletrack.android.ui.screens.diagnostics.SyncDiagnosticsScreen
import io.teletrack.android.ui.screens.enrollment.EnrollmentScreen
import io.teletrack.android.ui.screens.home.HomeScreen
import io.teletrack.android.ui.screens.manual.ManualCallLogScreen
import io.teletrack.android.ui.screens.settings.SettingsScreen
import io.teletrack.android.ui.theme.TeleTrackTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {

    private lateinit var tokenStorage: TokenStorage
    private lateinit var repository: CallRepository

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        tokenStorage = TokenStorage(applicationContext)
        repository = CallRepository(applicationContext)

        if (tokenStorage.isEnrolled) {
            repository.schedulePeriodicSync(15)
        }

        setContent {
            TeleTrackTheme {
                var currentScreen by rememberSaveable {
                    mutableStateOf(if (tokenStorage.isEnrolled) "home" else "enrollment")
                }

                // Return to home on system back from sub-screens
                BackHandler(enabled = currentScreen != "home" && currentScreen != "enrollment") {
                    currentScreen = "home"
                }

                when (currentScreen) {
                    "enrollment" -> {
                        EnrollmentScreen(
                            onEnrollmentSuccess = {
                                repository.schedulePeriodicSync(15)
                                repository.triggerBackgroundSync()
                                currentScreen = "home"
                            }
                        )
                    }
                    "home" -> {
                        HomeScreen(
                            onNavigateToManualLog = { currentScreen = "manual" },
                            onNavigateToDiagnostics = { currentScreen = "diagnostics" },
                            onNavigateToSettings = { currentScreen = "settings" },
                            onReEnroll = { currentScreen = "enrollment" }
                        )
                    }
                    "manual" -> {
                        ManualCallLogScreen(
                            onNavigateBack = { currentScreen = "home" }
                        )
                    }
                    "diagnostics" -> {
                        SyncDiagnosticsScreen(
                            onNavigateBack = { currentScreen = "home" }
                        )
                    }
                    "settings" -> {
                        SettingsScreen(
                            onNavigateBack = { currentScreen = "home" },
                            onLogout = { currentScreen = "enrollment" }
                        )
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (::tokenStorage.isInitialized && tokenStorage.isEnrolled && ::repository.isInitialized) {
            lifecycleScope.launch(Dispatchers.IO) {
                repository.syncNowDirect()
            }
        }
    }
}
