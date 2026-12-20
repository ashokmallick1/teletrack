import { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain } from 'electron';
import path from 'path';
import { DesktopTracker, ActiveWindowSample } from './tracker';
import { DesktopApiClient } from './api';
import { IngestDesktopActivityDto, WorkStatus } from '@teletrack/shared-types';

type ClockType = 'CLOCK_IN' | 'CLOCK_OUT' | 'BREAK_START' | 'BREAK_END';

interface QueuedClockEvent {
  type: ClockType;
  note?: string;
}

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let tracker: DesktopTracker | null = null;
let flushTimer: NodeJS.Timeout | null = null;
let flushInFlight = false;
let isQuitting = false;
const apiClient = new DesktopApiClient();

// Live State
let currentWorkStatus: WorkStatus = apiClient.isEnrolled() ? 'WORKING' : 'OFFLINE';
let liveSample: ActiveWindowSample | null = null;
const persisted = apiClient.loadQueue<QueuedClockEvent>();
let queuedSlots: IngestDesktopActivityDto[] = persisted.slots;
let queuedClockEvents: QueuedClockEvent[] = persisted.clockEvents;
let currentDayKey = new Date().toISOString().split('T')[0];
let todayActiveSeconds = 0;
let todayProductiveSeconds = 0;
let todayIdleSeconds = 0;

function resetCountersIfNewDay() {
  const today = new Date().toISOString().split('T')[0];
  if (today !== currentDayKey) {
    currentDayKey = today;
    todayActiveSeconds = 0;
    todayProductiveSeconds = 0;
    todayIdleSeconds = 0;
  }
}

function createTrayIcon(color = '#2563eb'): Electron.NativeImage {
  const size = 16;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect width="${size}" height="${size}" rx="4" fill="${color}"/>
    <text x="50%" y="72%" font-family="Arial, sans-serif" font-weight="bold" font-size="11" fill="white" text-anchor="middle">T</text>
  </svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function updateTrayMenu() {
  if (!tray) return;

  const isEnrolled = apiClient.isEnrolled();
  const employeeName = apiClient.config.employeeName || 'Not Logged In';

  const contextMenu = Menu.buildFromTemplate([
    { label: `TeleTrack: ${employeeName}`, enabled: false },
    { label: `Status: ${currentWorkStatus}`, enabled: false },
    { type: 'separator' },
    {
      label: currentWorkStatus === 'WORKING' ? 'Pause Work' : 'Clock In / Resume Work',
      enabled: isEnrolled,
      click: () => {
        void handleClockAction(currentWorkStatus === 'WORKING' ? 'CLOCK_OUT' : 'CLOCK_IN');
      }
    },
    {
      label: currentWorkStatus === 'ON_BREAK' ? 'End Break' : 'Take a Break',
      enabled: isEnrolled,
      click: () => {
        void handleClockAction(currentWorkStatus === 'ON_BREAK' ? 'BREAK_END' : 'BREAK_START');
      }
    },
    { type: 'separator' },
    {
      label: 'Open TeleTrack Window',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      }
    },
    {
      label: 'Quit Agent',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
  tray.setToolTip(`TeleTrack Desktop Agent (${currentWorkStatus})`);
}

function getAppState() {
  return {
    isEnrolled: apiClient.isEnrolled(),
    config: {
      apiUrl: apiClient.config.apiUrl,
      deviceId: apiClient.config.deviceId,
      organizationId: apiClient.config.organizationId,
      organizationName: apiClient.config.organizationName,
      employeeId: apiClient.config.employeeId,
      employeeName: apiClient.config.employeeName
    },
    workStatus: currentWorkStatus,
    liveSample,
    pendingSlotsCount: queuedSlots.length,
    todayStats: {
      activeSeconds: todayActiveSeconds,
      productiveSeconds: todayProductiveSeconds,
      idleSeconds: todayIdleSeconds,
      productivePercentage:
        todayActiveSeconds > 0 ? Math.round((todayProductiveSeconds / todayActiveSeconds) * 100) : 0
    }
  };
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state-update', getAppState());
  }
  updateTrayMenu();
}

function startTrackingLoop() {
  if (!apiClient.isEnrolled()) return;
  if (!tracker) {
    tracker = new DesktopTracker(180000);
  }
  tracker.start(sample => {
    resetCountersIfNewDay();
    liveSample = sample;

    if (currentWorkStatus === 'WORKING' || currentWorkStatus === 'IDLE') {
      if (sample.isIdle) {
        currentWorkStatus = 'IDLE';
        todayIdleSeconds += sample.elapsedSeconds;
      } else {
        currentWorkStatus = 'WORKING';
        todayActiveSeconds += sample.elapsedSeconds;
        if (sample.category === 'PRODUCTIVE') {
          todayProductiveSeconds += sample.elapsedSeconds;
        }
      }

      queuedSlots.push({
        startedAt: sample.timestamp,
        durationSeconds: sample.elapsedSeconds,
        processName: sample.processName,
        windowTitle: sample.windowTitle,
        category: sample.category,
        isIdle: sample.isIdle,
        idleSeconds: Math.round(sample.idleMs / 1000)
      });
      if (queuedSlots.length > 5000) {
        queuedSlots = queuedSlots.slice(-5000);
      }
      apiClient.saveQueue(queuedSlots, queuedClockEvents);
    }

    broadcastState();
  });
}

function stopTrackingAndClear() {
  tracker?.stop();
  liveSample = null;
  queuedSlots = [];
  queuedClockEvents = [];
  todayActiveSeconds = 0;
  todayProductiveSeconds = 0;
  todayIdleSeconds = 0;
  currentWorkStatus = 'OFFLINE';
}

function handleUnauthorized() {
  apiClient.clearConfig();
  stopTrackingAndClear();
  broadcastState();
}

async function handleClockAction(type: ClockType) {
  if (type === 'CLOCK_IN' || type === 'BREAK_END') {
    currentWorkStatus = 'WORKING';
  } else if (type === 'CLOCK_OUT') {
    currentWorkStatus = 'OFFLINE';
  } else if (type === 'BREAK_START') {
    currentWorkStatus = 'ON_BREAK';
  }

  const res = await apiClient.recordClock(type);
  if (res.unauthorized) {
    handleUnauthorized();
    return;
  }
  if (!res.ok) {
    queuedClockEvents.push({ type });
    apiClient.saveQueue(queuedSlots, queuedClockEvents);
  }
  broadcastState();
}

async function flushQueues() {
  if (flushInFlight || !apiClient.isEnrolled() || currentWorkStatus === 'OFFLINE') return;
  flushInFlight = true;
  try {
    // Flush deferred clock events first
    if (queuedClockEvents.length > 0) {
      const remaining: QueuedClockEvent[] = [];
      for (const evt of queuedClockEvents) {
        const res = await apiClient.recordClock(evt.type, evt.note);
        if (res.unauthorized) {
          handleUnauthorized();
          return;
        }
        if (!res.ok) remaining.push(evt);
      }
      queuedClockEvents = remaining;
      apiClient.saveQueue(queuedSlots, queuedClockEvents);
    }

    if (queuedSlots.length > 0) {
      const batch = queuedSlots.slice(0, 500);
      const rest = queuedSlots.slice(500);
      const res = await apiClient.uploadActivity(
        batch,
        currentWorkStatus,
        liveSample?.processName,
        liveSample?.windowTitle
      );
      if (res.unauthorized) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        queuedSlots = [...rest, ...queuedSlots.slice(batch.length + rest.length)];
        apiClient.saveQueue(queuedSlots, queuedClockEvents);
      }
    } else {
      const res = await apiClient.uploadActivity(
        [],
        currentWorkStatus,
        liveSample?.processName,
        liveSample?.windowTitle
      );
      if (res.unauthorized) handleUnauthorized();
    }
  } finally {
    flushInFlight = false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 440,
    height: 640,
    resizable: false,
    frame: false,
    show: true,
    title: 'TeleTrack Desktop Agent',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // Harden navigation & external popups
  mainWindow.webContents.on('will-navigate', event => {
    event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.loadFile(path.join(__dirname, 'renderer/index.html'));

  mainWindow.on('close', event => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  createWindow();

  tray = new Tray(createTrayIcon('#2563eb'));
  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  updateTrayMenu();

  if (apiClient.isEnrolled()) {
    startTrackingLoop();
  }

  flushTimer = setInterval(() => {
    void flushQueues();
  }, 30000);
});

app.on('before-quit', () => {
  isQuitting = true;
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
  apiClient.saveQueue(queuedSlots, queuedClockEvents);
  tracker?.stop();
});

// IPC Handlers
ipcMain.handle('get-state', () => getAppState());

ipcMain.handle('login', async (_event, data) => {
  const result = await apiClient.enroll(data.email, data.password, data.orgCode, data.apiUrl);
  currentWorkStatus = 'WORKING';
  startTrackingLoop();
  broadcastState();
  return {
    deviceId: result.deviceId,
    organizationName: result.organizationName,
    employeeName: result.employeeName
  };
});

ipcMain.handle('logout', () => {
  apiClient.clearConfig();
  stopTrackingAndClear();
  broadcastState();
  return { success: true };
});

ipcMain.handle('clock-action', async (_event, type: ClockType) => {
  await handleClockAction(type);
  return { success: true };
});

ipcMain.handle('minimize-to-tray', () => {
  mainWindow?.hide();
});

ipcMain.handle('quit-app', () => {
  isQuitting = true;
  app.quit();
});
