// Dev run: start the app with the local Electron runtime (the same one the installer is built from).
const { spawn } = require('child_process');
const path = require('path');
const pkg = require('../package.json');
const exe = path.join(pkg.build.electronDist, 'electron.exe');
spawn(exe, [path.join(__dirname, '..')], { stdio: 'inherit', detached: true }).unref();
