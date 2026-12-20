import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { QrCodeCanvas } from '../components/QrCodeCanvas';
import {
  Smartphone,
  Monitor,
  Apple,
  Terminal,
  Download,
  QrCode,
  ShieldCheck,
  CheckCircle2,
  Copy,
  ExternalLink,
  Cpu,
  HardDrive,
  Globe,
  Radio,
  FileCode,
  Sparkles
} from 'lucide-react';

export const Downloads: React.FC = () => {
  const { activeOrg } = useAuth();
  const [copiedLink, setCopiedLink] = useState<string | null>(null);

  const orgSlug = activeOrg?.slug || 'your-org-code';
  const webDomain = typeof window !== 'undefined' ? window.location.origin : 'https://teletrack.bhashaai.in';
  const apiDomain = `${webDomain}/api/v1`;

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedLink(key);
    setTimeout(() => setCopiedLink(null), 2500);
  };

  const platforms = [
    {
      id: 'android',
      title: 'Android Mobile App',
      tagline: 'Enterprise Field & Telephony Client',
      os: 'Android 8.0 - 15 (API 26+)',
      version: 'v1.0.0 (Debug Build)',
      size: '11.80 MB',
      icon: Smartphone,
      color: 'emerald',
      downloadUrl: '/teletrack.apk',
      absoluteUrl: `${webDomain}/teletrack.apk`,
      filename: 'teletrack.apk',
      features: [
        'Native Call Log & Manual Fallback Sync',
        'Duty-Bound Check-In / Check-Out Location Tracking (TrackHR)',
        'GPS Breadcrumb Streaming & Distance Calculation',
        'Client Meeting & Field Visit Geotagged Logger',
        'Mock Location & Accuracy Integrity Filtering',
        'Offline SQLite Queue with Encrypted Token Storage',
        'HTTPS-Only Release Transport Security'
      ],
      instructions: [
        'Download the APK directly or scan the QR code with your Android phone.',
        'Tap "Install" (allow installation from this source if prompted).',
        'Sign in with your employee credentials or enrollment token.',
        'Grant Phone State / Call Log and (when checking in) Location permissions.'
      ]
    },
    {
      id: 'windows',
      title: 'Windows Desktop Agent',
      tagline: 'Telecaller & Screen Productivity Runner Bundle',
      os: 'Windows 10 / 11 (64-bit) • Node.js 20+',
      version: 'v1.0.0 Runner',
      size: 'Runner Bundle (.zip)',
      icon: Monitor,
      color: 'blue',
      downloadUrl: '/teletrack-windows.zip',
      absoluteUrl: `${webDomain}/teletrack-windows.zip`,
      filename: 'teletrack-windows.zip',
      features: [
        'Native Win32 Foreground Window Title Monitor',
        'GetLastInputInfo Idle vs Active Time Detection',
        'Electron safeStorage Encrypted Credentials',
        'Offline Slot & Clock Event Disk Queue',
        'One-Click run-teletrack.bat Launcher (auto npm install)',
        'Build native NSIS .exe via electron-builder.yml'
      ],
      instructions: [
        'Ensure Node.js 20 LTS or newer is installed on Windows.',
        'Extract `teletrack-windows.zip` to a local folder.',
        'Double-click `run-teletrack.bat` and sign in with your TeleTrack credentials.'
      ]
    },
    {
      id: 'mac',
      title: 'macOS Desktop Agent',
      tagline: 'Apple Silicon & Intel Runner Bundle',
      os: 'macOS 12.0+ • Node.js 20+',
      version: 'v1.0.0 Runner',
      size: 'Runner Bundle (.zip)',
      icon: Apple,
      color: 'slate',
      downloadUrl: '/teletrack-mac.zip',
      absoluteUrl: `${webDomain}/teletrack-mac.zip`,
      filename: 'teletrack-mac.zip',
      features: [
        'Native AppleScript frontmost Application Tracking',
        'ioreg HIDIdleTime Hardware Idle Monitoring',
        'Apple Silicon ARM64 & Intel x86_64 Compatible',
        'run-teletrack.sh Launcher with Automatic Setup',
        'Electron safeStorage Keychain Credential Protection',
        'Build native .dmg via electron-builder.yml'
      ],
      instructions: [
        'Ensure Node.js 20 LTS or newer is installed on macOS.',
        'Extract `teletrack-mac.zip` and run: `chmod +x run-teletrack.sh && ./run-teletrack.sh`.',
        'Grant Accessibility permission in System Settings → Privacy & Security → Accessibility.'
      ]
    },
    {
      id: 'linux',
      title: 'Linux Workstation Agent',
      tagline: 'X11 Desktop Tracker & Systemd User Unit',
      os: 'Ubuntu 20.04+, Debian 11+, Fedora • Node.js 20+',
      version: 'v1.0.0 Runner',
      size: 'Runner Bundle (.tar.gz)',
      icon: Terminal,
      color: 'amber',
      downloadUrl: '/teletrack-linux.tar.gz',
      absoluteUrl: `${webDomain}/teletrack-linux.tar.gz`,
      filename: 'teletrack-linux.tar.gz',
      features: [
        'X11 Active Window Tracking (xdotool; Wayland limitations surfaced)',
        'xprintidle Hardware Inactivity Detection',
        'User-space systemd Unit File (teletrack.service) Included',
        'Offline Slot & Clock Event Queue Persistence',
        'Runs as Standard Non-Root User'
      ],
      instructions: [
        'Install Node.js 20+ and optional X11 tools: `sudo apt install xdotool xprintidle`.',
        'Extract `tar -xzf teletrack-linux.tar.gz` and run `./run-teletrack.sh`.',
        'Optional: copy `teletrack.service` to `~/.config/systemd/user/` for AppImage auto-start.'
      ]
    }
  ];

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div>
        <div className="flex items-center gap-2.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Download TeleTrack Native Apps & Binaries
          </h1>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800 border border-blue-200">
            Multi-Platform Cloud
          </span>
        </div>
        <p className="text-sm text-slate-500 mt-1 max-w-3xl">
          Equip your field sales executives, telecallers, and remote teams with native TeleTrack tracking clients. All binaries connect securely to your Cloudflare-secured TeleTrack cloud infrastructure.
        </p>
      </div>

      {/* Cloud Server Connectivity Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 rounded-2xl p-6 text-white shadow-md border border-slate-800">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-ping"></span>
              <span className="text-xs font-bold tracking-wider uppercase text-emerald-400">
                Production Server Online
              </span>
            </div>
            <h3 className="text-lg font-bold">Connected to Oracle Cloud & Cloudflare Tunnel</h3>
            <p className="text-xs text-slate-300 max-w-2xl">
              Clients auto-route through single-origin edge endpoints. No manual proxy configuration required.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="bg-slate-800/80 border border-slate-700/60 rounded-xl px-4 py-2.5">
              <span className="text-[10px] text-slate-400 block uppercase font-semibold">Web Portal</span>
              <span className="text-xs font-mono font-medium text-blue-300">{webDomain}</span>
            </div>
            <div className="bg-slate-800/80 border border-slate-700/60 rounded-xl px-4 py-2.5">
              <span className="text-[10px] text-slate-400 block uppercase font-semibold">REST API Engine</span>
              <span className="text-xs font-mono font-medium text-emerald-300">{apiDomain}</span>
            </div>
          </div>
        </div>
      </div>

      {/* 4 Multi-OS Download Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {platforms.map(platform => {
          const Icon = platform.icon;
          const isCopied = copiedLink === platform.id;

          return (
            <div
              key={platform.id}
              className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col justify-between hover:border-slate-300 transition"
            >
              <div>
                {/* Header of Card */}
                <div className="p-6 border-b border-slate-100 bg-slate-50/50 flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <div className="h-12 w-12 rounded-xl bg-slate-900 text-white flex items-center justify-center shadow-md">
                      <Icon className="h-6 w-6 text-blue-400" />
                    </div>
                    <div>
                      <h3 className="font-bold text-slate-900 text-base">{platform.title}</h3>
                      <p className="text-xs text-slate-500">{platform.tagline}</p>
                    </div>
                  </div>

                  <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
                    {platform.version}
                  </span>
                </div>

                {/* Body Content */}
                <div className="p-6 space-y-5">
                  {/* Meta Pills */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="bg-slate-100 text-slate-700 px-2.5 py-1 rounded-md font-medium">
                      OS: {platform.os}
                    </span>
                    <span className="bg-blue-50 text-blue-700 px-2.5 py-1 rounded-md font-medium">
                      Size: {platform.size}
                    </span>
                    <span className="bg-emerald-50 text-emerald-700 px-2.5 py-1 rounded-md font-medium">
                      Status: Ready
                    </span>
                  </div>

                  {/* Real Scannable Android APK QR Code */}
                  {platform.id === 'android' && (
                    <div className="bg-emerald-50/60 border border-emerald-200/80 rounded-xl p-4 flex items-center gap-4">
                      <div className="bg-white p-1.5 rounded-lg shadow-sm border border-emerald-100 shrink-0">
                        <QrCodeCanvas
                          value={`${webDomain}/teletrack.apk`}
                          size={96}
                          alt="Scan to download TeleTrack Android APK"
                        />
                      </div>

                      <div className="space-y-1">
                        <span className="text-xs font-bold text-emerald-950 block">Instant Phone Camera Install</span>
                        <p className="text-[11px] text-emerald-800 leading-relaxed">
                          Scan with any phone camera to download <span className="font-mono">{webDomain}/teletrack.apk</span> directly.
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Capabilities List */}
                  <div>
                    <span className="text-xs font-semibold text-slate-800 uppercase tracking-wider block mb-2.5">
                      Key Capabilities Included:
                    </span>
                    <ul className="space-y-1.5 text-xs text-slate-600">
                      {platform.features.map((feat, idx) => (
                        <li key={idx} className="flex items-center gap-2">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Quick Setup Instructions */}
                  <div className="bg-slate-50 rounded-xl p-3.5 border border-slate-100">
                    <span className="text-[11px] font-semibold text-slate-700 block mb-1.5">
                      Quick Setup:
                    </span>
                    <ol className="list-decimal list-inside space-y-1 text-[11px] text-slate-500 leading-relaxed">
                      {platform.instructions.map((ins, idx) => (
                        <li key={idx}>{ins}</li>
                      ))}
                    </ol>
                  </div>
                </div>
              </div>

              {/* Card Footer Actions */}
              <div className="p-6 bg-slate-50/50 border-t border-slate-100 flex items-center gap-3">
                <a
                  href={platform.downloadUrl}
                  download={platform.filename}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold rounded-xl bg-blue-600 hover:bg-blue-700 text-white shadow-sm transition"
                >
                  <Download className="h-4 w-4" />
                  Download {platform.filename}
                </a>

                <button
                  onClick={() => copyToClipboard(platform.absoluteUrl, platform.id)}
                  className="px-3.5 py-2.5 text-xs font-semibold rounded-xl border border-slate-300 hover:bg-slate-100 text-slate-700 flex items-center gap-1.5 transition"
                  title="Copy direct download link"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {isCopied ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Organization Enrollment Helper Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm">
        <h3 className="font-bold text-slate-900 text-base mb-2 flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-blue-600" />
          Employee Device Enrollment Credentials
        </h3>
        <p className="text-xs text-slate-500 mb-4">
          Share these organization connection details with employees when setting up their new Android or Desktop clients.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
            <span className="text-[10px] text-slate-400 font-bold uppercase block">Organization Code</span>
            <span className="text-sm font-bold font-mono text-slate-800">{orgSlug}</span>
          </div>

          <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
            <span className="text-[10px] text-slate-400 font-bold uppercase block">Production Cloud Domain</span>
            <span className="text-sm font-semibold font-mono text-blue-600">teletrack.bhashaai.in</span>
          </div>

          <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
            <span className="text-[10px] text-slate-400 font-bold uppercase block">API Gateway URL</span>
            <span className="text-sm font-semibold font-mono text-emerald-600">teletrack-api.bhashaai.in</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Downloads;
