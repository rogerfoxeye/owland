/**
 * IRON CLASH v8.0 — 8-Mecha Headless Chrome CDP Visual Showcase & Black Myth Review Capture Script
 * Captures full 8-mecha panoramic lineup, 4-new-mecha 0°/45°/90° silhouette tests,
 * and every combat pose + VFX + Ult Charge + Ult Active shot into D:/work/owland/artifacts/v80_review/.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const DIST_DIR = path.resolve('D:/work/owland/dist');
const OUT_DIR = path.resolve('D:/work/owland/artifacts/v80_review');
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function findBrowser() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No Chrome/Edge executable found');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => resolve(addr.port));
    });
    s.on('error', reject);
  });
}

function startStaticServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safePath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const fullPath = path.join(DIST_DIR, safePath);
      if (!fullPath.startsWith(DIST_DIR) || !fs.existsSync(fullPath)) {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath);
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      fs.createReadStream(fullPath).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => {
      resolve({ srv, port: srv.address().port });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.openPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.consoleErrors.push(msg.params?.exceptionDetails?.text || 'exception');
      }
    });
  }
  async send(method, params = {}) {
    await this.openPromise;
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }
  async shot(filename) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const outPath = path.join(OUT_DIR, filename);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    console.log('[SHOT]', filename, `(${Math.round(Buffer.from(data, 'base64').length / 1024)} KB)`);
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

const { srv, port: webPort } = await startStaticServer();
const cdpPort = await getFreePort();
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owland-v8-cdp-'));
const browserExe = findBrowser();

const chrome = spawn(
  browserExe,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu-sandbox',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--window-size=1280,720',
    `--user-data-dir=${userDataDir}`,
    `--remote-debugging-port=${cdpPort}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let cdp;
try {
  let targetWs = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) {
        targetWs = page.webSocketDebuggerUrl;
        break;
      }
    } catch {}
    await sleep(150);
  }
  if (!targetWs) throw new Error('Chrome CDP endpoint not ready');

  cdp = new CdpClient(targetWs);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const url = `http://127.0.0.1:${webPort}/?review=1`;
  await cdp.send('Page.navigate', { url });

  let ready = false;
  for (let i = 0; i < 80; i++) {
    const ok = await cdp.eval('Boolean(window.__OWLAND_REVIEW__)');
    if (ok) { ready = true; break; }
    await sleep(200);
  }
  if (!ready) throw new Error('window.__OWLAND_REVIEW__ did not mount');

  await cdp.eval(`
    document.querySelectorAll('.hud-root, .title-overlay, .director-bar-wrap, .corner-dock, .online-battle-overlay')
      .forEach(el => el.style.display = 'none');
  `);

  const runFrames = async (expr) => {
    await cdp.eval(`${expr}; window.__OWLAND_REVIEW__.renderNow();`);
    await sleep(120);
    await cdp.eval(`window.__OWLAND_REVIEW__.renderNow();`);
  };

  // 1. ALL 8 MECHAS panoramic lit & silhouette!
  await runFrames('window.__OWLAND_REVIEW__.setLineup(false); window.__OWLAND_REVIEW__.setLineupYaw(0.18)');
  await cdp.shot('01_all8_lineup_lit.png');

  await runFrames('window.__OWLAND_REVIEW__.setLineup(true); window.__OWLAND_REVIEW__.setLineupYaw(0.0)');
  await cdp.shot('02_all8_silhouette_0deg.png');

  // 2. NEW 4 MECHAS close-up lit + 0°/45°/90° black silhouette!
  const new4 = JSON.stringify(['wukong', 'glacier', 'reaper', 'raijin']);
  await runFrames(`window.__OWLAND_REVIEW__.setLineup(false, ${new4}); window.__OWLAND_REVIEW__.setLineupYaw(0.18)`);
  await cdp.shot('03_new4_lineup_lit.png');

  await runFrames(`window.__OWLAND_REVIEW__.setLineup(true, ${new4}); window.__OWLAND_REVIEW__.setLineupYaw(0.0)`);
  await cdp.shot('04_new4_silhouette_0deg.png');

  await runFrames(`window.__OWLAND_REVIEW__.setLineup(true, ${new4}); window.__OWLAND_REVIEW__.setLineupYaw(0.785)`);
  await cdp.shot('05_new4_silhouette_45deg.png');

  await runFrames(`window.__OWLAND_REVIEW__.setLineup(true, ${new4}); window.__OWLAND_REVIEW__.setLineupYaw(1.57)`);
  await cdp.shot('06_new4_silhouette_90deg.png');

  await runFrames(`window.__OWLAND_REVIEW__.setLineup(false, ${new4})`);

  // 3. Individual close-up combat poses + VFX + Ult Charge + Ult Active for all 4 new mechas!
  const shots = [
    // Wukong
    ['10_wukong_s1_poke.png', 'wukong', 'staff_poke', 0.50, 'staff_jade_poke'],
    ['11_wukong_s3_pillar.png', 'wukong', 'staff_pillar_slam', 0.56, 'staff_pillar_burst'],
    ['12_wukong_def_wheel.png', 'wukong', 'staff_spin_guard', 0.50, 'staff_wheel_deflect'],
    ['13_wukong_off_whirl.png', 'wukong', 'staff_whirlwind', 0.48, 'staff_whirl_vortex'],
    ['14_wukong_ult_charge.png', 'wukong', 'wukong_ult_charge', 0.72, ''],
    ['15_wukong_ult_active.png', 'wukong', 'staff_cataclysm_ult', 0.42, 'ult_heaven_pillar'],

    // Glacier
    ['20_glacier_s1_jab.png', 'glacier', 'lance_jab', 0.50, 'lance_frost_pierce'],
    ['21_glacier_s3_drill.png', 'glacier', 'lance_drill_pierce', 0.50, 'lance_spiral_drill'],
    ['22_glacier_def_wall.png', 'glacier', 'lance_shield_brace', 0.50, 'lance_frost_wall'],
    ['23_glacier_off_nova.png', 'glacier', 'lance_frost_nova', 0.48, 'lance_nova_spires'],
    ['24_glacier_ult_charge.png', 'glacier', 'glacier_ult_charge', 0.72, ''],
    ['25_glacier_ult_active.png', 'glacier', 'lance_glacial_ult', 0.38, 'ult_absolute_zero'],

    // Reaper
    ['30_reaper_s1_hook.png', 'reaper', 'scythe_hook_slash', 0.50, 'scythe_rose_hook'],
    ['31_reaper_s3_guillotine.png', 'reaper', 'scythe_guillotine', 0.56, 'scythe_guillotine_rift'],
    ['32_reaper_def_veil.png', 'reaper', 'scythe_veil_guard', 0.50, 'scythe_thorn_deflect'],
    ['33_reaper_off_spiral.png', 'reaper', 'scythe_death_spiral', 0.48, 'scythe_spiral_moons'],
    ['34_reaper_ult_charge.png', 'reaper', 'reaper_ult_charge', 0.72, ''],
    ['35_reaper_ult_active.png', 'reaper', 'scythe_eclipse_ult', 0.36, 'ult_crimson_eclipse'],

    // Raijin
    ['40_raijin_s1_hook.png', 'raijin', 'maul_left_hook', 0.52, 'maul_volt_hook'],
    ['41_raijin_s3_clap.png', 'raijin', 'maul_double_clap', 0.56, 'maul_thunder_clap'],
    ['42_raijin_def_drum.png', 'raijin', 'maul_drum_brace', 0.50, 'maul_faraday_guard'],
    ['43_raijin_off_drop.png', 'raijin', 'maul_thunder_drop', 0.66, 'maul_sky_thunder'],
    ['44_raijin_ult_charge.png', 'raijin', 'raijin_ult_charge', 0.72, ''],
    ['45_raijin_ult_active.png', 'raijin', 'maul_thunder_ult', 0.44, 'ult_nine_heavens'],
  ];

  for (const [file, id, pose, prog, vfx] of shots) {
    const vfxArg = vfx ? JSON.stringify(vfx) : 'undefined';
    await runFrames(`window.__OWLAND_REVIEW__.stagePose(${JSON.stringify(id)}, ${JSON.stringify(pose)}, ${prog}, ${vfxArg})`);
    await cdp.shot(file);
  }

  console.log('DONE. Console errors:', cdp.consoleErrors.length, cdp.consoleErrors);
  if (cdp.consoleErrors.length > 0) process.exitCode = 1;
} finally {
  cdp?.close();
  chrome.kill('SIGTERM');
  srv.close();
  await sleep(300);
  try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}
