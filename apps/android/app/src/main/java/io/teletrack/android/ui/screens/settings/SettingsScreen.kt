package io.teletrack.android.ui.screens.settings

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import io.teletrack.android.data.remote.ApiClient
import io.teletrack.android.repository.CallRepository
import io.teletrack.android.security.TokenStorage
import io.teletrack.android.tracking.LocationTrackingService
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    onNavigateBack: () -> Unit,
    onLogout: () -> Unit
) {
    val context = LocalContext.current
    val tokenStorage = remember { TokenStorage(context.applicationContext) }
    val repository = remember { CallRepository(context.applicationContext) }
    val scope = rememberCoroutineScope()
    val scrollState = rememberScrollState()

    var serverUrl by remember { mutableStateOf(tokenStorage.baseUrl) }
    var saveFeedback by remember { mutableStateOf<String?>(null) }
    var urlError by remember { mutableStateOf<String?>(null) }
    var isOnDuty by remember { mutableStateOf(tokenStorage.isTrackingOnDuty) }
    var showLocationDisclosure by remember { mutableStateOf(false) }

    val locationPermissions = remember {
        buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            add(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
        }.toTypedArray()
    }

    val locationLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        val granted = results[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            results[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if (granted) {
            tokenStorage.hasLocationConsent = true
            tokenStorage.isTrackingOnDuty = true
            isOnDuty = true
            LocationTrackingService.start(context)
        }
    }

    if (showLocationDisclosure) {
        AlertDialog(
            onDismissRequest = { showLocationDisclosure = false },
            title = { Text("Field Location Tracking Notice") },
            text = {
                Text(
                    "TeleTrack collects your device location only while your shift is Checked In (On Duty) to record attendance and field travel routes. " +
                    "A persistent notification stays visible whenever tracking is active, and tracking stops immediately when you Check Out."
                )
            },
            confirmButton = {
                Button(onClick = {
                    showLocationDisclosure = false
                    val hasFine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                    val hasCoarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
                    if (hasFine || hasCoarse) {
                        tokenStorage.hasLocationConsent = true
                        tokenStorage.isTrackingOnDuty = true
                        isOnDuty = true
                        LocationTrackingService.start(context)
                    } else {
                        locationLauncher.launch(locationPermissions)
                    }
                }) {
                    Text("Agree & Check In")
                }
            },
            dismissButton = {
                TextButton(onClick = { showLocationDisclosure = false }) {
                    Text("Cancel")
                }
            }
        )
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Settings & Connection", fontSize = 18.sp, fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    TextButton(onClick = onNavigateBack) { Text("Back") }
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(scrollState)
                .padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Enrolled Identity Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                elevation = CardDefaults.cardElevation(1.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("ENROLLED TELECALLER IDENTITY", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.Gray)
                    Text("Employee: ${tokenStorage.employeeName ?: "Unknown"}", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    Text("Organization: ${tokenStorage.organizationName ?: "Unknown"}", fontSize = 13.sp, color = Color.DarkGray)
                    Text("Device ID: ${tokenStorage.deviceId ?: "None"}", fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = Color.Gray)
                }
            }

            // Duty-Bound Location Tracking Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                elevation = CardDefaults.cardElevation(1.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("FIELD TRACKING & ATTENDANCE (TRACKHR)", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.Gray)
                    Text(
                        if (isOnDuty) "Shift active — location pings are streaming while on duty."
                        else "Off duty — location tracking is stopped.",
                        fontSize = 13.sp,
                        color = if (isOnDuty) Color(0xFF047857) else Color.DarkGray
                    )
                    Button(
                        onClick = {
                            if (isOnDuty) {
                                tokenStorage.isTrackingOnDuty = false
                                isOnDuty = false
                                LocationTrackingService.stop(context)
                            } else {
                                showLocationDisclosure = true
                            }
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = if (isOnDuty) Color(0xFFD97706) else Color(0xFF059669)
                        ),
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(if (isOnDuty) "Check Out & Stop Location Tracking" else "Check In & Start Field Tracking", fontSize = 13.sp)
                    }
                }
            }

            // Web Server Connection Configuration
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                elevation = CardDefaults.cardElevation(1.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("TARGET WEB SAAS ENDPOINT", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.Gray)

                    OutlinedTextField(
                        value = serverUrl,
                        onValueChange = {
                            serverUrl = it
                            saveFeedback = null
                            urlError = null
                        },
                        label = { Text("Server URL (HTTPS required)") },
                        singleLine = true,
                        isError = urlError != null,
                        supportingText = urlError?.let { err -> { Text(err) } },
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Button(
                            onClick = {
                                if (!ApiClient.isValidServerUrl(serverUrl)) {
                                    urlError = "Please enter a valid HTTPS server URL."
                                } else {
                                    val normalized = ApiClient.normalizeUrl(serverUrl).trimEnd('/')
                                    serverUrl = normalized
                                    tokenStorage.baseUrl = normalized
                                    urlError = null
                                    saveFeedback = "Saved!"
                                }
                            },
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.weight(1f)
                        ) {
                            Text(saveFeedback ?: "Update Server URL", fontSize = 12.sp)
                        }

                        OutlinedButton(
                            onClick = {
                                serverUrl = TokenStorage.DEFAULT_BASE_URL
                                tokenStorage.baseUrl = serverUrl
                                urlError = null
                                saveFeedback = "Saved!"
                            },
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.weight(1f)
                        ) {
                            Text("Reset to Cloud", fontSize = 12.sp)
                        }
                    }
                }
            }

            // Compliance & Privacy Card (aligned accurately with AndroidManifest permissions)
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                elevation = CardDefaults.cardElevation(1.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("DATA PRIVACY & COMPLIANCE", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color.Gray)
                    Text("• Call log sync collects call metadata only (duration, timestamp, outcome, phone number).", fontSize = 12.sp, color = Color.DarkGray)
                    Text("• Location tracking runs exclusively between user-initiated Check-In and Check-Out with an ongoing notification.", fontSize = 12.sp, color = Color.DarkGray)
                    Text("• No microphone capture, SMS, personal contacts, or browsing history are accessed.", fontSize = 12.sp, color = Color.DarkGray)
                    Text("• Credentials are encrypted on-device and telemetry uses HTTPS in release builds.", fontSize = 12.sp, color = Color.DarkGray)
                }
            }

            Spacer(modifier = Modifier.height(10.dp))

            Button(
                onClick = {
                    scope.launch {
                        repository.logoutAndWipe()
                        onLogout()
                    }
                },
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFDC2626)),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
            ) {
                Text("Unlink Handset & Log Out", fontSize = 15.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}
