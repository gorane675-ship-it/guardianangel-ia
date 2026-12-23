const { app, BrowserWindow, shell, Menu } = require('electron');
const path = require('path');
const APP_URL = 'https://guardianangel-ia.vercel.app/app.html';
const inside = u => { try { const h = new URL(u).hostname; return h === 'guardianangel-ia.vercel.app' || h === 'guardian-angel-ia.vercel.app' || h.endsWith('guardianangel.ci') || h.endsWith('.supabase.co'); } catch { return false; } };

function create() {
  const win = new BrowserWindow({
    width: 1360, height: 860, backgroundColor: '#0e1116', title: 'Guardian Angel IA',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (inside(url)) return { action: 'allow' }; shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!inside(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.loadURL(APP_URL);
}
Menu.setApplicationMenu(null);
app.whenReady().then(create);
app.on('window-all-closed', () => app.quit());
