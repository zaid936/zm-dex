// ZM DeX — runs Samsung DeX on a Windows PC through scrcpy (cable or Wi-Fi).
// Main process: finds the phone, starts/stops DeX, keeps a background watcher in the tray,
// and updates itself from GitHub Releases (electron-updater).
const { app, BrowserWindow, ipcMain, screen, nativeImage, Tray, Menu, shell, Notification } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const I18N = require('./i18n');
const CONFIG = require('./config');

// ---------- paths ----------
const BIN = app.isPackaged ? path.join(process.resourcesPath, 'scrcpy') : path.join(__dirname, '..', 'vendor', 'scrcpy');
const ADB = path.join(BIN, 'adb.exe');
const SCRCPY = path.join(BIN, 'scrcpy.exe');

// Installed on a drive other than Windows' (e.g. A:)? Keep all app data on that drive too.
(function pickDataDir() {
  if (!app.isPackaged) { app.setPath('userData', path.join(__dirname, '..', '.data')); return; }
  const drive = path.parse(process.execPath).root.replace(/\\$/, '');
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  if (drive.toUpperCase() !== sys) {
    const d = path.join(drive + '\\', 'ZM DeX Data');
    try { fs.mkdirSync(d, { recursive: true }); app.setPath('userData', d); } catch {}
  }
})();
const DATA = app.getPath('userData');
const F = { settings: path.join(DATA, 'settings.json'), log: path.join(DATA, 'log.txt'), wifi: path.join(DATA, 'last-wifi.txt') };
// one adb for everything (two adb versions knock the phone offline); Windows USB driver is steadier
const ENV = { ...process.env, ADB, ADB_LIBUSB: '0' };

app.setAppUserModelId('com.zm.dex');

const DEFAULTS = {
  lang: null, textSize: 'medium', quality: 'high', fps: 60, fullscreen: true, resolution: 'screen', audio: true,
  startWithWindows: true, runInBackground: true, autoStart: true, autoReconnect: true,
  bgNoticeShown: false, launches: 0, rated: false,
};
let settings = loadSettings();
if (!settings.lang) { settings.lang = I18N.pick(app.getLocale()); saveSettings({}); }
const t = (k, v) => I18N.t(settings.lang, k, v);

function loadSettings() { try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(F.settings, 'utf8')) }; } catch { return { ...DEFAULTS }; } }
function saveSettings(s) { settings = { ...settings, ...s }; try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(F.settings, JSON.stringify(settings, null, 2)); } catch {} return settings; }

function log(m) {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  try {
    const st = fs.statSync(F.log); if (st.size > 1e6) fs.unlinkSync(F.log);
  } catch {}
  try { fs.appendFileSync(F.log, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}  ${m}\r\n`); } catch {}
}

function run(file, args, timeout = 8000) {
  return new Promise(res => execFile(file, args, { env: ENV, timeout, windowsHide: true, encoding: 'utf8' },
    (err, out, errOut) => res(((out || '') + (errOut || '')).trim())));
}
const adb = (args, to) => run(ADB, args, to);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- discovery ----------
async function devices() {
  const out = await adb(['devices']);
  return out.split(/\r?\n/).map(l => l.match(/^(\S+)\t(\S+)$/)).filter(Boolean)
    .map(m => ({ serial: m[1], state: m[2], wifi: m[1].includes(':') || m[1].includes('_adb-tls-connect') }));
}
async function mdns() {
  const out = await adb(['mdns', 'services'], 4000);
  const r = { connect: null, pairing: null };
  for (const l of out.split(/\r?\n/)) {
    let m = l.match(/_adb-tls-connect\._tcp\S*\s+(\d+\.\d+\.\d+\.\d+:\d+)/); if (m) r.connect = m[1];
    m = l.match(/_adb-tls-pairing\._tcp\S*\s+(\d+\.\d+\.\d+\.\d+:\d+)/); if (m) r.pairing = m[1];
  }
  return r;
}
// Is a Samsung phone on the cable at all (even before USB debugging is allowed)? Cached: PowerShell is slow.
let plugCache = { at: 0, v: false };
async function plugged() {
  if (Date.now() - plugCache.at < 2500) return plugCache.v;
  const out = await run('powershell.exe', ['-NoProfile', '-Command',
    "[bool](Get-CimInstance Win32_PnPEntity -Filter \"DeviceID LIKE 'USB\\\\VID_04E8%'\" | Select-Object -First 1)"], 6000);
  plugCache = { at: Date.now(), v: /True/i.test(out) };
  return plugCache.v;
}
async function connectAddr(addr) {
  const out = await adb(['connect', addr], 6000);
  await sleep(500);
  const w = (await devices()).find(d => d.wifi && d.state === 'device');
  if (w) try { fs.writeFileSync(F.wifi, addr); } catch {}
  return { serial: w ? w.serial : null, out };
}
async function connectWifi(waitMs = 6000) {
  const w = (await devices()).find(d => d.wifi && d.state === 'device');
  if (w) return w.serial;
  const tries = []; try { tries.push(fs.readFileSync(F.wifi, 'utf8').trim()); } catch {}
  const end = Date.now() + waitMs;
  do {
    const svc = (await mdns()).connect;
    if (svc && !tries.includes(svc)) tries.unshift(svc);
    for (const a of tries) { if (!a) continue; const r = await connectAddr(a); if (r.serial) return r.serial; }
    await sleep(1000);
  } while (Date.now() < end);
  return null;
}

const st = { offline: 0, lastTry: 0, pairNeeded: false };
async function status() {
  const [devs, svc, plug] = await Promise.all([devices(), mdns(), plugged()]);
  const usb = devs.find(d => !d.wifi);
  let wifi = devs.find(d => d.wifi && d.state === 'device');
  if (usb && usb.state === 'offline') { if (++st.offline === 4) adb(['reconnect', 'offline']); } else st.offline = 0;
  if (!wifi && svc.connect && Date.now() - st.lastTry > 6000) {
    st.lastTry = Date.now();
    const r = await connectAddr(svc.connect);
    if (r.serial) { wifi = { serial: r.serial }; st.pairNeeded = false; } else st.pairNeeded = true;
  }
  if (wifi) st.pairNeeded = false;
  return {
    plugged: plug, usb: usb ? { serial: usb.serial, state: usb.state } : null, wifi: wifi ? { serial: wifi.serial } : null,
    connectSvc: svc.connect, pairSvc: svc.pairing, pairNeeded: st.pairNeeded,
    dexOpen: !!dex.proc, dexMode: dex.proc ? (dex.wifi ? 'wifi' : 'usb') : null,
  };
}

// ---------- phone info ----------
const MODELS = { 'SM-F966': 'Galaxy Z Fold7', 'SM-F766': 'Galaxy Z Flip7', 'SM-F956': 'Galaxy Z Fold6', 'SM-F741': 'Galaxy Z Flip6',
  'SM-F946': 'Galaxy Z Fold5', 'SM-F731': 'Galaxy Z Flip5', 'SM-S938': 'Galaxy S25 Ultra', 'SM-S936': 'Galaxy S25+', 'SM-S931': 'Galaxy S25',
  'SM-S928': 'Galaxy S24 Ultra', 'SM-S926': 'Galaxy S24+', 'SM-S921': 'Galaxy S24', 'SM-X': 'Galaxy Tab' };
async function info(serial) {
  const t0 = Date.now();
  await adb(['-s', serial, 'shell', 'echo', '1'], 5000);
  const ping = Date.now() - t0;
  const sh = [
    'echo "NAME=$(settings get global device_name)"', 'echo "MARKET=$(getprop ro.product.marketname)"',
    'echo "MODEL=$(getprop ro.product.model)"', 'echo "ANDROID=$(getprop ro.build.version.release)"',
    'dumpsys battery | grep -E "^  (level|status|temperature):"', 'dumpsys wifi | grep -m1 -o "RSSI: -[0-9]*"', 'df /data | tail -1',
  ].join('; ');
  const out = await adb(['-s', serial, 'shell', sh], 8000);
  const g = re => { const m = out.match(re); return m ? m[1].trim() : null; };
  const model = g(/MODEL=(.*)/);
  const market = g(/MARKET=(.*)/) || (model && Object.entries(MODELS).find(([k]) => model.startsWith(k))?.[1]) || null;
  return {
    name: g(/NAME=(.*)/), market, model, android: g(/ANDROID=(.*)/),
    battery: +g(/level:\s*(\d+)/) || null, charging: g(/status:\s*(\d+)/) === '2',
    temp: g(/temperature:\s*(\d+)/) ? +g(/temperature:\s*(\d+)/) / 10 : null,
    rssi: g(/RSSI: (-\d+)/) ? +g(/RSSI: (-\d+)/) : null,
    storageUsed: g(/(\d+)%\s+\/data/) ? +g(/(\d+)%\s+\/data/) : null, ping,
  };
}

// ---------- DeX (scrcpy) ----------
const dex = { proc: null, serial: null, wifi: false, userStopped: false, closedByUser: false, pending: false, retries: 0 };

function dexArgs(wifi) {
  const s = settings, d = screen.getPrimaryDisplay();
  let w = Math.round(d.size.width * d.scaleFactor), h = Math.round(d.size.height * d.scaleFactor);
  if (s.resolution === '1080') { w = 1920; h = 1080; } else if (s.resolution === '720') { w = 1280; h = 720; }
  const dpi = Math.round(({ small: 135, medium: 160, large: 200 }[s.textSize] || 160) * h / 1080);
  const rate = (wifi ? { normal: 4, high: 8, max: 16 } : { normal: 8, high: 16, max: 32 })[s.quality] || 8;
  const a = [`--new-display=${w}x${h}/${dpi}`, '--window-title=DeX', '--stay-awake', `--max-fps=${s.fps}`, `--video-bit-rate=${rate}M`];
  if (s.fullscreen) a.push('--fullscreen'); else a.push(`--window-width=${Math.round(d.size.width * .8)}`, `--window-height=${Math.round(d.size.height * .8)}`);
  if (!s.audio) a.push('--no-audio');
  return a;
}

async function startDex(serial, wifi) {
  if (dex.proc) return;
  await adb(['-s', serial, 'shell', 'settings', 'put', 'global', 'force_desktop_mode_on_external_displays', '1']);
  const args = dexArgs(wifi);
  // scrcpy is a console program: run it inside a hidden cmd so no black window appears,
  // and don't hide scrcpy itself (that would hide the DeX window too).
  const line = `""${SCRCPY}" -s ${serial} ${args.join(' ')}"`;
  const p = spawn('cmd.exe', ['/c', line], { env: ENV, windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore' });
  Object.assign(dex, { proc: p, serial, wifi, userStopped: false, closedByUser: false, pending: false });
  log(`DeX started ${wifi ? 'wifi' : 'usb'} ${serial} ${args.join(' ')}`);
  saveSettings({ launches: (settings.launches || 0) + 1 });
  p.on('exit', code => {
    log(`DeX exited code ${code}${dex.userStopped ? ' (stopped)' : ''}`);
    dex.proc = null;
    if (dex.userStopped || code === 0) { dex.closedByUser = true; dex.pending = false; }
    else { dex.pending = true; dex.retries = 0; }
    dex.userStopped = false;
    refreshTray(); send('changed');
  });
  refreshTray(); send('changed');
  // after a few good launches, ask once for a rating
  if (settings.launches === 5 && !settings.rated) setTimeout(() => send('ask-rating'), 15000);
}
async function stopDex() {
  if (!dex.proc) return;
  dex.userStopped = true;
  await run('taskkill', ['/IM', 'scrcpy.exe']);            // polite close (like pressing X)
  for (let i = 0; i < 15 && dex.proc; i++) await sleep(200);
  if (dex.proc) await run('taskkill', ['/F', '/T', '/PID', String(dex.proc.pid)]);
}

async function startMode(mode) {
  if (dex.proc) return { ok: true };
  if (mode === 'usb') {
    const d = (await devices()).find(x => !x.wifi && x.state === 'device');
    if (!d) return { ok: false, msg: t('err.usb') };
    await startDex(d.serial, false); return { ok: true };
  }
  const s = await connectWifi(5000);
  if (!s) return { ok: false, msg: t('err.wifi') };
  await startDex(s, true); return { ok: true };
}

// background watcher: open DeX when the cable is plugged in, bring it back if it drops
let hadUsb = null;
async function watch() {
  try {
    const usb = (await devices()).find(d => !d.wifi && d.state === 'device');
    if (hadUsb === null) hadUsb = !!usb;
    if (usb && !hadUsb) {
      dex.closedByUser = false;
      if (settings.autoStart && !dex.proc) { log('cable plugged in'); await sleep(1500); await startDex(usb.serial, false); }
    } else if (!dex.proc && dex.pending && settings.autoReconnect && !dex.closedByUser) {
      const serial = dex.wifi ? await connectWifi(3000) : (usb && usb.serial);
      if (serial) await startDex(serial, dex.wifi);
      else if (++dex.retries > 40) dex.pending = false;
    }
    if (!usb && hadUsb) dex.closedByUser = false;
    hadUsb = !!usb;
  } catch (e) { log('watch error ' + e.message); }
  setTimeout(watch, 3000);
}

// ---------- window + tray ----------
let win = null, tray = null, quitting = false;
const startHidden = process.argv.includes('--hidden');
const icon = () => nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

function createWindow() {
  win = new BrowserWindow({
    width: 1040, height: 680, resizable: false, maximizable: false, frame: false, show: false,
    backgroundColor: '#060914', title: 'ZM DeX', icon: icon(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.on('close', e => {
    if (quitting || !settings.runInBackground) return;
    e.preventDefault(); win.hide();
    if (!settings.bgNoticeShown && Notification.isSupported()) {
      new Notification({ title: t('tray.bgTitle'), body: t('tray.bgText'), icon: icon() }).show();
      saveSettings({ bgNoticeShown: true });
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
function showWindow() { if (!win) createWindow(); win.show(); if (win.isMinimized()) win.restore(); win.focus(); }

function refreshTray() {
  if (!tray) return;
  tray.setToolTip(dex.proc ? `ZM DeX — ${t('foot.running')}` : 'ZM DeX');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('tray.open'), click: showWindow },
    { type: 'separator' },
    { label: t('tray.usb'), enabled: !dex.proc, click: () => startMode('usb') },
    { label: t('tray.wifi'), enabled: !dex.proc, click: () => startMode('wifi') },
    { label: t('tray.stop'), enabled: !!dex.proc, click: () => stopDex() },
    { type: 'separator' },
    { label: t('tray.quit'), click: () => { quitting = true; app.quit(); } },
  ]));
}
function applyLoginItem() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: !!settings.startWithWindows, args: ['--hidden'] });
}

// ---------- updates ----------
let updater = null, upd = { state: 'idle' };
function setUpd(u) { upd = { ...upd, ...u }; send('update', upd); }
function initUpdater() {
  if (!app.isPackaged) { upd = { state: 'dev' }; return; }
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => setUpd({ state: 'checking' }));
  updater.on('update-not-available', () => setUpd({ state: 'latest', checkedAt: Date.now() }));
  updater.on('update-available', i => setUpd({ state: 'available', version: i.version, notes: notesText(i.releaseNotes) }));
  updater.on('download-progress', p => setUpd({ state: 'downloading', percent: Math.round(p.percent) }));
  updater.on('update-downloaded', i => {
    setUpd({ state: 'ready', version: i.version, notes: notesText(i.releaseNotes) });
    if (Notification.isSupported()) new Notification({ title: t('upd.notifyTitle'), body: t('upd.notifyText', { v: i.version }), icon: icon() }).show();
  });
  updater.on('error', e => { log('update error ' + (e && e.message)); setUpd({ state: 'error' }); });
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 8000);
  setInterval(check, 4 * 60 * 60 * 1000);
}
function notesText(n) {
  if (!n) return '';
  const s = Array.isArray(n) ? n.map(x => x.note).join('\n') : String(n);
  return s.replace(/<[^>]+>/g, '').trim();
}

// ---------- app ----------
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(() => {
    adb(['start-server']);
    createWindow();
    tray = new Tray(icon().resize({ width: 16, height: 16 }));
    tray.on('click', showWindow);
    refreshTray();
    applyLoginItem();
    initUpdater();
    watch();
    log(`app started v${app.getVersion()}`);
  });
}
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!settings.runInBackground) app.quit(); });

ipcMain.handle('status', () => status());
ipcMain.handle('info', (e, serial) => info(serial));
ipcMain.handle('start', (e, mode) => startMode(mode));
ipcMain.handle('stop', () => stopDex());
ipcMain.handle('restart', async () => {
  const { serial, wifi } = dex;
  await stopDex();
  if (serial) { await sleep(600); await startDex(serial, wifi); }
  return { ok: true };
});
ipcMain.handle('pair', async (e, { addr, code }) => {
  addr = String(addr || '').replace(/\s/g, ''); code = String(code || '').replace(/\s/g, '');
  const out = await adb(['pair', addr, code], 15000);
  log(`pair ${addr} -> ${out}`);
  if (!/Successfully paired/i.test(out)) return { ok: false, msg: out };
  st.pairNeeded = false; st.lastTry = 0;
  return { ok: true, connected: !!(await connectWifi(10000)) };
});
ipcMain.handle('connect', async (e, addr) => { const r = await connectAddr(String(addr || '').replace(/\s/g, '')); return { ok: !!r.serial, msg: r.out }; });
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (e, s) => {
  const out = saveSettings(s);
  if ('startWithWindows' in s) applyLoginItem();
  if ('lang' in s) refreshTray();
  return out;
});
ipcMain.handle('app:info', () => ({ version: app.getVersion(), config: CONFIG, packaged: app.isPackaged }));
ipcMain.handle('update:get', () => upd);
ipcMain.handle('update:check', () => { if (updater) updater.checkForUpdates().catch(() => setUpd({ state: 'error' })); return upd; });
ipcMain.handle('update:install', () => { quitting = true; if (updater) updater.quitAndInstall(false, true); });
ipcMain.handle('rate', (e, { stars, note }) => {
  stars = Math.max(1, Math.min(5, +stars || 5));
  const title = `${'⭐'.repeat(stars)} ${stars}/5`;
  const body = `${'⭐'.repeat(stars)} (${stars}/5)\n\n${String(note || '').slice(0, 2000)}\n\n---\nZM DeX v${app.getVersion()}`;
  const url = `https://github.com/${CONFIG.owner}/${CONFIG.repo}/issues/new?labels=rating&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  shell.openExternal(url);
  saveSettings({ rated: true });
  return { ok: true };
});
ipcMain.handle('copy-link', () => {
  require('electron').clipboard.writeText(`https://github.com/${CONFIG.owner}/${CONFIG.repo}/releases/latest/download/ZM-DeX-Setup.exe`);
  return { ok: true };
});
ipcMain.handle('open', (e, what) => {
  const urls = {
    instagram: `https://www.instagram.com/${CONFIG.instagram}/`,
    github: `https://github.com/${CONFIG.owner}/${CONFIG.repo}`,
    releases: `https://github.com/${CONFIG.owner}/${CONFIG.repo}/releases`,
  };
  if (urls[what]) shell.openExternal(urls[what]);
});
ipcMain.on('win', (e, a) => { if (!win) return; if (a === 'min') win.minimize(); else if (a === 'close') win.close(); });
