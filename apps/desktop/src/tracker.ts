import { execFile, spawn, ChildProcess } from 'child_process';
import { promisify } from 'util';
import { categorizeActivity } from './categorizer';
import { ActivityCategory } from '@teletrack/shared-types';

const execFileAsync = promisify(execFile);

export interface ActiveWindowSample {
  processName: string;
  windowTitle: string;
  idleMs: number;
  isIdle: boolean;
  category: ActivityCategory;
  timestamp: string;
  elapsedSeconds: number;
}

const WINDOWS_CSHARP_HELPER = `
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class TeleTrackWin32 {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO {
        public uint cbSize;
        public uint dwTime;
    }

    public static object GetSample() {
        IntPtr hwnd = GetForegroundWindow();
        string title = "";
        string proc = "idle";
        if (hwnd != IntPtr.Zero) {
            StringBuilder sb = new StringBuilder(1024);
            int len = GetWindowText(hwnd, sb, sb.Capacity);
            if (len > 0) title = sb.ToString();
            uint pid = 0;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid > 0) {
                try {
                    proc = Process.GetProcessById((int)pid).ProcessName;
                } catch {}
            }
        }
        LASTINPUTINFO lii = new LASTINPUTINFO();
        lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        uint idle = 0;
        if (GetLastInputInfo(ref lii)) {
            idle = unchecked((uint)Environment.TickCount - lii.dwTime);
        }
        return new { process = proc, title = title, idleMs = idle };
    }
}
`;

export class DesktopTracker {
  private child: ChildProcess | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private shouldRun = false;
  private onSampleCallback?: (sample: ActiveWindowSample) => void;
  private idleThresholdMs = 180000; // 3 minutes idle threshold
  private lastSampleMs = 0;

  constructor(idleThresholdMs = 180000) {
    this.idleThresholdMs = idleThresholdMs;
  }

  public start(onSample: (sample: ActiveWindowSample) => void) {
    if (this.shouldRun) return;
    this.shouldRun = true;
    this.onSampleCallback = onSample;
    this.lastSampleMs = Date.now();

    if (process.platform === 'win32') {
      this.startWindowsTracker();
    } else if (process.platform === 'darwin') {
      this.startPollingTracker(() => this.sampleMacOnce());
    } else {
      this.startPollingTracker(() => this.sampleLinuxOnce());
    }
  }

  private emit(processName: string, windowTitle: string, idleMs: number) {
    if (!this.shouldRun || !this.onSampleCallback) return;
    const now = Date.now();
    const elapsedSeconds = this.lastSampleMs > 0
      ? Math.min(60, Math.max(1, Math.round((now - this.lastSampleMs) / 1000)))
      : 5;
    this.lastSampleMs = now;

    const safeIdle = Number.isFinite(idleMs) && idleMs >= 0 ? idleMs : 0;
    const isIdle = safeIdle >= this.idleThresholdMs;
    const proc = (processName || 'idle').trim() || 'idle';
    const title = (windowTitle || '').trim();
    const category: ActivityCategory = isIdle ? 'NEUTRAL' : categorizeActivity(proc, title);

    this.onSampleCallback({
      processName: proc,
      windowTitle: title,
      idleMs: safeIdle,
      isIdle,
      category,
      timestamp: new Date(now).toISOString(),
      elapsedSeconds
    });
  }

  /**
   * Windows Native Activity Tracker using PowerShell -EncodedCommand + ConvertTo-Json
   * (zero string-escaping errors inside C# or JSON).
   */
  private startWindowsTracker() {
    const psScript = [
      `$code = @'\n${WINDOWS_CSHARP_HELPER}\n'@`,
      `Add-Type -TypeDefinition $code -Language CSharp -ErrorAction Stop`,
      `while ($true) {`,
      `  try {`,
      `    $sample = [TeleTrackWin32]::GetSample()`,
      `    [Console]::WriteLine(($sample | ConvertTo-Json -Compress))`,
      `  } catch {`,
      `    [Console]::Error.WriteLine($_.Exception.Message)`,
      `    [Console]::WriteLine('{"process":"unknown","title":"","idleMs":0}')`,
      `  }`,
      `  Start-Sleep -Seconds 5`,
      `}`
    ].join('\n');

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

    try {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      this.child = child;

      let buffer = '';
      child.stdout?.on('data', chunk => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{')) continue;
          try {
            const parsed = JSON.parse(trimmed);
            this.emit(parsed.process, parsed.title, Number(parsed.idleMs));
          } catch {
            // ignore malformed partial line
          }
        }
      });

      child.stderr?.on('data', err => {
        const msg = err.toString('utf8').trim();
        if (msg) console.warn('[DesktopTracker:win32]', msg);
      });

      child.on('exit', code => {
        this.child = null;
        if (this.shouldRun) {
          console.warn(`[DesktopTracker:win32] exited (code=${code}); restarting in 5s`);
          setTimeout(() => {
            if (this.shouldRun) this.startWindowsTracker();
          }, 5000);
        }
      });
    } catch (err) {
      console.error('[DesktopTracker:win32] Failed to spawn PowerShell tracker:', err);
    }
  }

  private startPollingTracker(sampler: () => Promise<{ process: string; title: string; idleMs: number }>) {
    const tick = async () => {
      if (!this.shouldRun || this.pollInFlight) return;
      this.pollInFlight = true;
      try {
        const s = await sampler();
        this.emit(s.process, s.title, s.idleMs);
      } catch (err: any) {
        console.warn('[DesktopTracker] Sample failed:', err?.message || err);
      } finally {
        this.pollInFlight = false;
      }
    };

    void tick();
    this.pollTimer = setInterval(() => {
      void tick();
    }, 5000);
  }

  /**
   * macOS Tracker via direct execFile (no shell interpolation, real JSON serialization in Node).
   */
  private async sampleMacOnce(): Promise<{ process: string; title: string; idleMs: number }> {
    let idleMs = 0;
    try {
      const { stdout } = await execFileAsync('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { timeout: 3000 });
      const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(stdout);
      if (match) idleMs = Math.floor(Number(match[1]) / 1_000_000);
    } catch (err: any) {
      console.warn('[DesktopTracker:darwin] ioreg idle check failed:', err?.message);
    }

    const script = [
      'tell application "System Events"',
      '  set frontApp to first application process whose frontmost is true',
      '  set appName to name of frontApp',
      '  set winTitle to ""',
      '  try',
      '    set winTitle to name of front window of frontApp',
      '  end try',
      '  return appName & linefeed & winTitle',
      'end tell'
    ].join('\n');

    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 3000 });
      const [proc = 'unknown', ...rest] = stdout.replace(/\r/g, '').split('\n');
      return { process: proc.trim() || 'unknown', title: rest.join(' ').trim(), idleMs };
    } catch (err: any) {
      // Surface Accessibility / Automation (TCC) permission denials visibly
      console.warn('[DesktopTracker:darwin] osascript failed (check Accessibility permission):', err?.stderr || err?.message);
      return { process: 'unknown', title: '', idleMs };
    }
  }

  /**
   * Linux Tracker (X11 via xprintidle/xdotool/xprop; reports Wayland status clearly).
   */
  private async sampleLinuxOnce(): Promise<{ process: string; title: string; idleMs: number }> {
    const isWayland = process.env.XDG_SESSION_TYPE === 'wayland' && !process.env.DISPLAY;
    if (isWayland) {
      console.warn('[DesktopTracker:linux] Pure Wayland session without XWayland DISPLAY is not supported for window title capture.');
      return { process: 'wayland-session', title: '', idleMs: 0 };
    }

    let idleMs = 0;
    try {
      const { stdout } = await execFileAsync('xprintidle', [], { timeout: 2000 });
      const parsed = Number.parseInt(stdout.trim(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) idleMs = parsed;
    } catch {
      // xprintidle not installed
    }

    let winId = '';
    try {
      const { stdout } = await execFileAsync('xdotool', ['getactivewindow'], { timeout: 2000 });
      winId = stdout.trim();
    } catch {
      return { process: 'unknown', title: '', idleMs };
    }

    if (!winId || !/^\d+$/.test(winId)) {
      return { process: 'unknown', title: '', idleMs };
    }

    let proc = 'unknown';
    let title = '';
    try {
      const { stdout } = await execFileAsync('xprop', ['-id', winId, 'WM_CLASS'], { timeout: 2000 });
      const matches = stdout.match(/"([^"]*)"/g);
      if (matches && matches.length > 0) {
        proc = matches[matches.length - 1].replace(/^"|"$/g, '');
      }
    } catch {
      // ignore
    }

    try {
      const { stdout } = await execFileAsync('xprop', ['-id', winId, '_NET_WM_NAME'], { timeout: 2000 });
      const eqIdx = stdout.indexOf('=');
      if (eqIdx !== -1) {
        title = stdout.slice(eqIdx + 1).trim().replace(/^"|"$/g, '').replace(/\\"/g, '"');
      }
    } catch {
      // ignore
    }

    return { process: proc || 'unknown', title, idleMs };
  }

  public stop() {
    this.shouldRun = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
  }
}
