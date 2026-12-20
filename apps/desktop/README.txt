========================================
TeleTrack Cross-Platform Desktop Agent
========================================

Prerequisites:
- Node.js >= 20 LTS (https://nodejs.org)
- Internet access on first run to install Electron runtime dependencies

Note: This archive is a lightweight runner bundle (not a standalone native
installer). Native .exe / .dmg / .AppImage binaries can be built per OS using
apps/desktop/electron-builder.yml.

Windows:
1. Extract the .zip archive to a folder.
2. Double-click "run-teletrack.bat" (first launch runs npm install).
3. Sign in with your TeleTrack API URL, email/user ID, password, and
   Organization Join Code.

macOS (Apple Silicon & Intel):
1. Extract the .zip archive.
2. In Terminal: chmod +x run-teletrack.sh && ./run-teletrack.sh
3. Grant Accessibility permission to Terminal / Electron in System Settings ->
   Privacy & Security -> Accessibility so active window titles can be read.

Linux (X11):
1. Extract: tar -xzf teletrack-linux.tar.gz
2. Install optional tools for window/idle detection:
   sudo apt install xdotool xprintidle
3. Run: chmod +x run-teletrack.sh && ./run-teletrack.sh
   (Note: Wayland compositors restrict cross-app window inspection.)
