# Employee & Customer Privacy Architecture

## 1. Ethical Monitoring Principles
TeleTrack supports transparent business telecalling, attendance, and workstation productivity workflows while respecting employee boundaries and customer data privacy.

## 2. Customer Phone Number Masking
Organizations can enable `mask_phone_numbers` in Organization Settings:
- Employee and manager views mask middle digits (e.g. `+9198****1223`).
- Only `ORG_OWNER`, `ORG_ADMIN`, and `SUPER_ADMIN` can view unmasked numbers or clear demo records.

## 3. Data Collected by Each Agent
- **Android Agent (`apps/android`)**:
  - Call log metadata (`CallLog.Calls`) only when `READ_CALL_LOG` is granted (manual logging fallback otherwise).
  - **Duty-bound GPS location** (`ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION` / `FOREGROUND_SERVICE_LOCATION`) collected **strictly between user-initiated Check-In and Check-Out**, preceded by an in-app prominent disclosure prompt and accompanied by a persistent foreground notification.
  - **NOT collected**: Microphone / call audio (`RECORD_AUDIO` removed), SMS content, personal contact books, or unrelated app history.
- **Desktop Agent (`apps/desktop`)**:
  - Active foreground application name, window title, idle vs. active seconds, and voluntary clock/break events while signed in.
  - **NOT collected**: Screenshots, keystroke content, clipboard text, or webcam/audio streams.

## 4. Optional External Processing
- Call recording audio uploaded via API (e.g., from external telephony/PBX tools or authorized enterprise integrations) is processed by OpenAI Whisper/GPT only when `OPENAI_API_KEY` is explicitly configured by the operator.
- Playback links are short-lived HMAC-signed URLs (5 minutes) scoped to the tenant.

## 5. Retention
Organizations configure `retention_days` (7–365 days) in Settings. Android prunes synced local call records after 30 days.
