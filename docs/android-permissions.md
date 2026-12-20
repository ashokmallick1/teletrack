# Android Permissions & Policy Architecture

## 1. Permissions Declared in `AndroidManifest.xml`
- `READ_CALL_LOG` / `READ_PHONE_STATE`: Used solely for authorized enterprise/sideload call-log synchronization (`AuthorizedCallLogDataSource`). `CallStateReceiver` requires `android.permission.READ_PHONE_STATE`.
- `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`: Used strictly for **duty-bound field tracking** between user-initiated Check-In and Check-Out, with a prominent in-app disclosure modal and persistent notification (`LocationTrackingService`).
- `INTERNET`, `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS`: Batch upload and foreground service notification.
- **Explicitly removed / NOT requested**: `RECORD_AUDIO`, `READ_MEDIA_AUDIO`, `READ_EXTERNAL_STORAGE`, `READ_SMS`, `RECEIVE_SMS`.

## 2. Google Play Policy & Distribution Models
- Public Google Play restricts `READ_CALL_LOG` to Default Phone/Assistant/SMS handlers; enterprise business use does not qualify for an exception on consumer Play Store listings.
- Managed Google Play (EMM/company-owned devices) or direct enterprise sideloading permits `AuthorizedCallLogDataSource` with runtime consent.
- BYOD or permission-denied devices fall back gracefully to `ManualCallDataSource`.

## 3. Transport & Data-at-Rest Protection
- `res/xml/network_security_config.xml` disables cleartext HTTP traffic in release builds.
- `res/xml/data_extraction_rules.xml` and `res/xml/backup_rules.xml` exclude preferences and SQLite queues from cloud/device backups.
- API tokens and server URLs are stored in `EncryptedSharedPreferences` backed by Android Keystore `MasterKey`.
- `ApiClient` enforces HTTPS URLs in release and disables HTTP logging outside `BuildConfig.DEBUG`.

## 4. Real-Device Validation Checklist
1. Grant `READ_CALL_LOG` and confirm automated call-log sync; revoke it in Settings and confirm graceful fallback without crashes.
2. Tap **Check-In** and verify the prominent location disclosure appears before the OS permission dialog and persistent foreground notification.
3. Tap **Check-Out** and verify the foreground service stops immediately and no pings are sent while off duty.
4. Test OEM battery optimization exemptions (Samsung Never Sleeping Apps, Xiaomi Autostart/No Restrictions).
