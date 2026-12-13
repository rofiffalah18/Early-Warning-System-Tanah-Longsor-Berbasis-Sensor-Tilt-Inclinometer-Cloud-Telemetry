/* =========================================================================
   NAMA FILE : admin.js
   FUNGSI    : Panel Admin EWS Tanah Longsor
               - Autentikasi Admin Tanpa Simpan Riwayat Login
               - 6 Kartu Sensor + Deteksi Status Perangkat ESP32 Online / Offline
               - Kalibrasi Titik Nol, 6 Ambang Batas, Email CSV, & Hapus Log
               - 4 Grafik Dual Y-Axis + Smart Anchor Time Filter
               - Tabel Riwayat dengan Pagination 10 Baris/Halaman
   ========================================================================= */

let charts = {};
let scene, camera, renderer, poleGroup;
let latestRawSensor = { ax: 0, ay: 0, az: 9.81 };
let cachedLogs = [];
let cachedConfig = {
  ox: 0, oy: 0, oz: 9.81,
  waspada_theta: 5, bahaya_theta: 15,
  waspada_soil: 70, bahaya_soil: 85,
  waspada_press: 1005, bahaya_press: 998,
  waspada_vib: 36, bahaya_vib: 300,
  waspada_temp: 35, bahaya_temp: 42,
  waspada_airhum: 88, bahaya_airhum: 95
};

let isInitialFormLoaded = false;
let activeAdminCredentials = null;
let pollingTimer = null;

let currentPage = 1;
const ROWS_PER_PAGE = 10;
const HARI_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

document.addEventListener('DOMContentLoaded', () => {
  clearAllLoginHistory();
  initTheme();
  startRealtimeClock();

  const loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.addEventListener('submit', handleAdminLogin);

  const btnLogout = document.getElementById('btn-logout');
  if (btnLogout) btnLogout.addEventListener('click', handleAdminLogout);

  const timeRangeSelect = document.getElementById('chart-time-range');
  if (timeRangeSelect) {
    timeRangeSelect.addEventListener('change', () => renderAllCharts(cachedLogs));
  }

  const btnPrev = document.getElementById('btn-prev-page');
  const btnNext = document.getElementById('btn-next-page');
  if (btnPrev) {
    btnPrev.addEventListener('click', () => {
      if (currentPage > 1) {
        currentPage--;
        renderLogTable(cachedLogs);
      }
    });
  }
  if (btnNext) {
    btnNext.addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(cachedLogs.length / ROWS_PER_PAGE));
      if (currentPage < totalPages) {
        currentPage++;
        renderLogTable(cachedLogs);
      }
    });
  }

  bindAdminControls();
});

window.addEventListener('pageshow', () => {
  if (!activeAdminCredentials) clearAllLoginHistory();
});

function clearAllLoginHistory() {
  activeAdminCredentials = null;
  try {
    sessionStorage.removeItem('ews_admin_session');
    localStorage.removeItem('ews_admin_session');
  } catch (e) {}

  const uField = document.getElementById('login-username');
  const pField = document.getElementById('login-password');
  if (uField) { uField.value = ''; uField.setAttribute('autocomplete', 'off'); }
  if (pField) { pField.value = ''; pField.setAttribute('autocomplete', 'new-password'); }
}

function initTheme() {
  const savedTheme = localStorage.getItem('ews_theme') || 'dark';
  document.documentElement.setAttribute('data-theme', savedTheme);
  updateThemeButtonText(savedTheme);

  const btnTheme = document.getElementById('btn-theme-toggle');
  if (btnTheme) {
    btnTheme.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('ews_theme', next);
      updateThemeButtonText(next);
      renderAllCharts(cachedLogs);
    });
  }
}

function updateThemeButtonText(theme) {
  const btn = document.getElementById('btn-theme-toggle');
  if (!btn) return;
  btn.textContent = theme === 'dark' ? '☀️ Mode Terang' : '🌙 Mode Gelap';
}

function startRealtimeClock() {
  const clockEl = document.getElementById('jam-realtime');
  if (!clockEl) return;
  const tick = () => {
    clockEl.textContent = new Date().toLocaleTimeString('id-ID', { hour12: false });
  };
  tick();
  setInterval(tick, 1000);
}

async function handleAdminLogin(e) {
  e.preventDefault();
  const userInput = document.getElementById('login-username');
  const passInput = document.getElementById('login-password');
  const btn = e.target.querySelector('button[type="submit"]');

  const user = userInput ? userInput.value.trim() : '';
  const pass = passInput ? passInput.value.trim() : '';
  if (!user || !pass) return;

  const origText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Memverifikasi...';

  try {
    const url = `${SCRIPT_URL}?action=login&user=${encodeURIComponent(user)}&pass=${encodeURIComponent(pass)}`;
    const res = await fetch(url);
    const data = await res.json();

    if (data.authorized) {
      activeAdminCredentials = { user, pass, nama_admin: data.nama_admin || user };
      if (userInput) userInput.value = '';
      if (passInput) passInput.value = '';
      unlockAdminWorkspace(activeAdminCredentials.nama_admin);
    } else {
      if (passInput) passInput.value = '';
      alert(data.message || 'Username atau Password salah!');
    }
  } catch (err) {
    alert('Gagal terhubung ke server Apps Script: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origText;
  }
}

function unlockAdminWorkspace(adminName) {
  const loginSec = document.getElementById('login-section');
  const workspace = document.getElementById('admin-workspace');
  const badge = document.getElementById('admin-name-badge');
  const btnLogout = document.getElementById('btn-logout');

  if (loginSec) loginSec.classList.add('hidden');
  if (workspace) workspace.classList.remove('hidden');
  if (badge) { badge.textContent = `Admin: ${adminName}`; badge.classList.remove('hidden'); }
  if (btnLogout) btnLogout.classList.remove('hidden');

  initThreeJS();
  initCharts();
  fetchDashboardData();

  if (pollingTimer) clearInterval(pollingTimer);
  pollingTimer = setInterval(fetchDashboardData, 5000);
}

function handleAdminLogout() {
  if (pollingTimer) clearInterval(pollingTimer);
  clearAllLoginHistory();
  location.replace('admin.html');
}

async function callProtectedAdminAction(actionName, extraParams = {}) {
  if (!activeAdminCredentials) {
    alert('Sesi admin telah berakhir. Silakan login ulang.');
    handleAdminLogout();
    return null;
  }

  const query = new URLSearchParams({
    action: actionName,
    user: activeAdminCredentials.user,
    pass: activeAdminCredentials.pass,
    ...extraParams
  });

  const res = await fetch(`${SCRIPT_URL}?${query.toString()}`);
  return await res.json();
}

async function fetchDashboardData() {
  try {
    const res = await fetch(`${SCRIPT_URL}?action=getData`);
    const data = await res.json();
    if (data.status !== 'success') return;

    cachedConfig = data.config || cachedConfig;
    cachedLogs = Array.isArray(data.logs) ? data.logs : [];

    if (!isInitialFormLoaded) {
      populateConfigForms(cachedConfig);
      populateAdminEmailDropdown(data.adminEmails || []);
      isInitialFormLoaded = true;
    }

    updateDashboardUI();
  } catch (err) {
    console.error('Gagal mengambil data telemetri:', err);
  }
}

function parseTimestamp(str) {
  if (!str) return null;
  if (str instanceof Date) return isNaN(str.getTime()) ? null : str;

  const s = String(str).trim();

  // 1. Format ISO: YYYY-MM-DD HH:mm:ss
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const d = new Date(s.replace(' ', 'T'));
    return isNaN(d.getTime()) ? null : d;
  }

  // 2. Format Indonesia / Sheets: DD/MM/YYYY HH:mm:ss
  const dmyMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    const hour = parseInt(dmyMatch[4] || '0', 10);
    const min = parseInt(dmyMatch[5] || '0', 10);
    const sec = parseInt(dmyMatch[6] || '0', 10);
    const d = new Date(year, month, day, hour, min, sec);
    return isNaN(d.getTime()) ? null : d;
  }

  // 3. Format Date string bawaan JS
  const dNative = new Date(s);
  return isNaN(dNative.getTime()) ? null : dNative;
}

function formatCleanDateTime(str) {
  const dt = parseTimestamp(str);
  if (!dt) return String(str || '-');
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

function populateConfigForms(cfg) {
  setVal('input-ox', cfg.ox);
  setVal('input-oy', cfg.oy);
  setVal('input-oz', cfg.oz);

  setVal('th-waspada-theta',  cfg.waspada_theta);
  setVal('th-bahaya-theta',   cfg.bahaya_theta);
  setVal('th-waspada-soil',   cfg.waspada_soil);
  setVal('th-bahaya-soil',    cfg.bahaya_soil);
  setVal('th-waspada-press',  cfg.waspada_press);
  setVal('th-bahaya-press',   cfg.bahaya_press);
  setVal('th-waspada-vib',    cfg.waspada_vib);
  setVal('th-bahaya-vib',     cfg.bahaya_vib);
  setVal('th-waspada-temp',   cfg.waspada_temp);
  setVal('th-bahaya-temp',    cfg.bahaya_temp);
  setVal('th-waspada-airhum', cfg.waspada_airhum);
  setVal('th-bahaya-airhum',  cfg.bahaya_airhum);
}

function populateAdminEmailDropdown(emails) {
  const select = document.getElementById('email-target');
  if (!select) return;
  const existingCustom = select.querySelector('option[value="custom"]');
  emails.forEach(mail => {
    if (!select.querySelector(`option[value="${mail}"]`)) {
      const opt = document.createElement('option');
      opt.value = mail;
      opt.textContent = `Admin: ${mail}`;
      if (existingCustom) select.insertBefore(opt, existingCustom);
      else select.appendChild(opt);
    }
  });
}

function calcDeltaTheta(ax, ay, az, cfg) {
  const rCal = Math.sqrt(cfg.ox ** 2 + cfg.oy ** 2 + cfg.oz ** 2) || 9.81;
  const rCur = Math.sqrt(ax ** 2 + ay ** 2 + az ** 2) || 9.81;
  const theta0 = Math.acos(Math.min(1, Math.max(-1, cfg.oz / rCal))) * (180 / Math.PI);
  const theta1 = Math.acos(Math.min(1, Math.max(-1, az / rCur))) * (180 / Math.PI);
  return Math.abs(theta1 - theta0);
}

function evaluateStatusJS(row, cfg) {
  const deltaTheta = calcDeltaTheta(row.ax, row.ay, row.az, cfg);
  const vibCpm = Number(row.getaran) || 0;
  const triggersBahaya = [];
  const triggersWaspada = [];

  if (deltaTheta >= cfg.bahaya_theta) triggersBahaya.push(`Kemiringan ${deltaTheta.toFixed(2)}°`);
  else if (deltaTheta >= cfg.waspada_theta) triggersWaspada.push(`Kemiringan ${deltaTheta.toFixed(2)}°`);

  if (row.humidity >= cfg.bahaya_soil) triggersBahaya.push(`Kelembapan Tanah ${row.humidity}%`);
  else if (row.humidity >= cfg.waspada_soil) triggersWaspada.push(`Kelembapan Tanah ${row.humidity}%`);

  if (vibCpm >= cfg.bahaya_vib) triggersBahaya.push(`Getaran ${vibCpm} CPM`);
  else if (vibCpm >= cfg.waspada_vib) triggersWaspada.push(`Getaran ${vibCpm} CPM`);

  if (row.tekanan <= cfg.bahaya_press) triggersBahaya.push(`Tekanan ${row.tekanan.toFixed(1)} hPa`);
  else if (row.tekanan <= cfg.waspada_press) triggersWaspada.push(`Tekanan ${row.tekanan.toFixed(1)} hPa`);

  if (row.suhuUdara >= cfg.bahaya_temp) triggersBahaya.push(`Suhu ${row.suhuUdara.toFixed(1)}°C`);
  else if (row.suhuUdara >= cfg.waspada_temp) triggersWaspada.push(`Suhu ${row.suhuUdara.toFixed(1)}°C`);

  if (row.humidityUdara >= cfg.bahaya_airhum) triggersBahaya.push(`Kelembapan Udara ${row.humidityUdara}%`);
  else if (row.humidityUdara >= cfg.waspada_airhum) triggersWaspada.push(`Kelembapan Udara ${row.humidityUdara}%`);

  if (triggersBahaya.length > 0) return { status: 'BAHAYA', deltaTheta, reasons: triggersBahaya };
  if (triggersWaspada.length > 0) return { status: 'WASPADA', deltaTheta, reasons: triggersWaspada };
  return { status: 'AMAN', deltaTheta, reasons: [] };
}

function updateDashboardUI() {
  if (cachedLogs.length === 0) return;

  const latest = cachedLogs[cachedLogs.length - 1];
  latestRawSensor = { ax: latest.ax, ay: latest.ay, az: latest.az };

  const rawPreview = document.getElementById('live-raw-xyz');
  if (rawPreview) {
    rawPreview.textContent = `Ax: ${latest.ax.toFixed(2)} | Ay: ${latest.ay.toFixed(2)} | Az: ${latest.az.toFixed(2)}`;
  }

  const evalLatest = evaluateStatusJS(latest, cachedConfig);
  const deltaTheta = evalLatest.deltaTheta;

  const dx = latest.ax - cachedConfig.ox;
  const dy = latest.ay - cachedConfig.oy;
  let phi = Math.atan2(dy, dx) * (180 / Math.PI);
  if (phi < 0) phi += 360;

  const vibCpm = Number(latest.getaran) || 0;
  const vibHz = (vibCpm / 60.0).toFixed(2);

  setText('val-theta', `${deltaTheta.toFixed(2)}°`);
  setText('sub-theta', `Azimut φ: ${phi.toFixed(1)}° | Bahaya ≥${cachedConfig.bahaya_theta}°`);

  setText('val-soil', `${latest.humidity}%`);
  setText('sub-soil', `Waspada ≥${cachedConfig.waspada_soil}% | Bahaya ≥${cachedConfig.bahaya_soil}%`);

  setText('val-vib', `${vibCpm} CPM`);
  setText('sub-vib', vibCpm > 0 ? `⚠️ ${vibHz} Hz | Bahaya ≥${cachedConfig.bahaya_vib} CPM` : '0.00 Hz (Kondisi Stabil)');

  setText('val-temp', `${latest.suhuUdara.toFixed(1)} °C`);
  setText('sub-temp', `Waspada ≥${cachedConfig.waspada_temp}°C | Bahaya ≥${cachedConfig.bahaya_temp}°C`);

  setText('val-air-humi', `${latest.humidityUdara}%`);
  setText('sub-air-humi', `Waspada ≥${cachedConfig.waspada_airhum}% | Bahaya ≥${cachedConfig.bahaya_airhum}%`);

  setText('val-press', `${latest.tekanan.toFixed(1)} hPa`);
  setText('sub-press', `Waspada ≤${cachedConfig.waspada_press} | Bahaya ≤${cachedConfig.bahaya_press}`);

  updateStatusBanner(evalLatest);
  updateThreeJSPole(deltaTheta, phi, evalLatest.status);
  renderAllCharts(cachedLogs);
  renderLogTable(cachedLogs);
}

function updateStatusBanner(evalResult) {
  const banner = document.getElementById('status-banner');
  const title = document.getElementById('banner-title');
  const desc = document.getElementById('banner-desc');
  const icon = document.getElementById('banner-icon');
  if (!banner || !title || !desc) return;

  // Cek apakah data terakhir dari ESP32 sudah tertinggal lebih dari 2 menit (120 detik)
  const latest = cachedLogs[cachedLogs.length - 1];
  const lastDt = latest ? parseTimestamp(latest.timeline) : null;
  const diffSec = lastDt ? Math.floor((Date.now() - lastDt.getTime()) / 1000) : 0;
  const isEspOffline = lastDt && diffSec > 120;

  let offlineNotice = '';
  if (isEspOffline) {
    const mins = Math.floor(diffSec / 60);
    offlineNotice = ` ⚠️ [PERANGKAT ESP32 OFFLINE: Data terakhir ${mins} menit lalu (${formatCleanDateTime(latest.timeline)})]`;
  }

  banner.classList.remove('status-aman', 'status-waspada', 'status-bahaya');
  const st = evalResult.status;
  const reasonText = evalResult.reasons.length > 0 ? `Pemicu: ${evalResult.reasons.join(', ')}.` : '';

  if (st === 'BAHAYA') {
    banner.classList.add('status-bahaya');
    if (icon) icon.textContent = '🚨';
    title.textContent = `STATUS: BAHAYA (POTENSI LONGSOR TINGGI)${isEspOffline ? ' — ESP32 OFFLINE' : ''}`;
    desc.textContent = `Peringatan Kritis! ${reasonText} Segera lakukan evakuasi.${offlineNotice}`;
  } else if (st === 'WASPADA') {
    banner.classList.add('status-waspada');
    if (icon) icon.textContent = '⚠️';
    title.textContent = `STATUS: WASPADA (SIAGA PERGERAKAN)${isEspOffline ? ' — ESP32 OFFLINE' : ''}`;
    desc.textContent = `Parameter melewati batas waspada. ${reasonText}${offlineNotice}`;
  } else if (isEspOffline) {
    banner.classList.add('status-waspada');
    if (icon) icon.textContent = '📡';
    title.textContent = 'STATUS: PERANGKAT ESP32 OFFLINE / TERPUTUS';
    desc.textContent = `Tidak ada data baru yang diterima sejak ${formatCleanDateTime(latest.timeline)} (${Math.floor(diffSec / 60)} menit lalu). Periksa koneksi alat.`;
  } else {
    banner.classList.add('status-aman');
    if (icon) icon.textContent = '🛡️';
    title.textContent = 'STATUS: AMAN (KONDISI LERENG STABIL — ESP32 ONLINE)';
    desc.textContent = `Seluruh parameter dalam batas normal (Δθ ${evalResult.deltaTheta.toFixed(2)}°).`;
  }
}

function bindAdminControls() {
  const btnSetZero = document.getElementById('btn-set-zero');
  if (btnSetZero) {
    btnSetZero.addEventListener('click', async () => {
      if (!confirm(`Jadikan posisi sensor saat ini (Ax=${latestRawSensor.ax}, Ay=${latestRawSensor.ay}, Az=${latestRawSensor.az}) sebagai Titik Nol (0°)?`)) return;
      btnSetZero.disabled = true;
      const res = await callProtectedAdminAction('saveOffset', {
        ox: latestRawSensor.ax, oy: latestRawSensor.ay, oz: latestRawSensor.az
      });
      btnSetZero.disabled = false;
      if (res && res.status === 'success') {
        setVal('input-ox', latestRawSensor.ax);
        setVal('input-oy', latestRawSensor.ay);
        setVal('input-oz', latestRawSensor.az);
        alert(res.message);
        fetchDashboardData();
      } else {
        alert((res && res.message) || 'Gagal menyimpan kalibrasi.');
      }
    });
  }

  const btnSaveOffset = document.getElementById('btn-save-offset');
  if (btnSaveOffset) {
    btnSaveOffset.addEventListener('click', async () => {
      const ox = parseFloat(document.getElementById('input-ox').value) || 0;
      const oy = parseFloat(document.getElementById('input-oy').value) || 0;
      const oz = parseFloat(document.getElementById('input-oz').value) || 9.81;
      btnSaveOffset.disabled = true;
      const res = await callProtectedAdminAction('saveOffset', { ox, oy, oz });
      btnSaveOffset.disabled = false;
      if (res && res.status === 'success') {
        alert(res.message);
        fetchDashboardData();
      } else {
        alert((res && res.message) || 'Gagal menyimpan offset manual.');
      }
    });
  }

  const btnResetOffset = document.getElementById('btn-reset-offset');
  if (btnResetOffset) {
    btnResetOffset.addEventListener('click', async () => {
      if (!confirm('Reset offset kalibrasi ke default (0, 0, 9.81)?')) return;
      const res = await callProtectedAdminAction('saveOffset', { ox: 0, oy: 0, oz: 9.81 });
      if (res && res.status === 'success') {
        setVal('input-ox', 0); setVal('input-oy', 0); setVal('input-oz', 9.81);
        alert(res.message);
        fetchDashboardData();
      }
    });
  }

  const btnSaveTh = document.getElementById('btn-save-threshold');
  if (btnSaveTh) {
    btnSaveTh.addEventListener('click', async () => {
      const payload = {
        waspada_theta:  document.getElementById('th-waspada-theta').value,
        bahaya_theta:   document.getElementById('th-bahaya-theta').value,
        waspada_soil:   document.getElementById('th-waspada-soil').value,
        bahaya_soil:    document.getElementById('th-bahaya-soil').value,
        waspada_press:  document.getElementById('th-waspada-press').value,
        bahaya_press:   document.getElementById('th-bahaya-press').value,
        waspada_vib:    document.getElementById('th-waspada-vib').value,
        bahaya_vib:     document.getElementById('th-bahaya-vib').value,
        waspada_temp:   document.getElementById('th-waspada-temp').value,
        bahaya_temp:    document.getElementById('th-bahaya-temp').value,
        waspada_airhum: document.getElementById('th-waspada-airhum').value,
        bahaya_airhum:  document.getElementById('th-bahaya-airhum').value
      };
      btnSaveTh.disabled = true;
      const res = await callProtectedAdminAction('saveThreshold', payload);
      btnSaveTh.disabled = false;
      if (res && res.status === 'success') {
        alert(res.message);
        fetchDashboardData();
      } else {
        alert((res && res.message) || 'Gagal menyimpan ambang batas.');
      }
    });
  }

  const emailSelect = document.getElementById('email-target');
  const customInputWrap = document.getElementById('custom-email-wrapper');
  if (emailSelect && customInputWrap) {
    emailSelect.addEventListener('change', () => {
      if (emailSelect.value === 'custom') customInputWrap.classList.remove('hidden');
      else customInputWrap.classList.add('hidden');
    });
  }

  const btnSendEmail = document.getElementById('btn-send-email');
  if (btnSendEmail) {
    btnSendEmail.addEventListener('click', async () => {
      const selectedVal = emailSelect ? emailSelect.value : 'all';
      let target = 'all', customEmail = '';
      if (selectedVal === 'custom') {
        target = 'custom';
        customEmail = (document.getElementById('custom-email-input').value || '').trim();
        if (!customEmail || !customEmail.includes('@')) {
          alert('Masukkan alamat email tujuan yang valid.');
          return;
        }
      } else if (selectedVal !== 'all') {
        target = 'custom';
        customEmail = selectedVal;
      }
      btnSendEmail.disabled = true;
      btnSendEmail.textContent = 'Mengirim Email...';
      const res = await callProtectedAdminAction('sendReport', { target, customEmail });
      btnSendEmail.disabled = false;
      btnSendEmail.textContent = 'Kirim Laporan & CSV';
      if (res) alert(res.message);
    });
  }

  const btnClearLogs = document.getElementById('btn-clear-logs');
  if (btnClearLogs) {
    btnClearLogs.addEventListener('click', async () => {
      if (!confirm('PERINGATAN: Seluruh riwayat data di tab IOT akan dihapus permanen. Lanjutkan?')) return;
      btnClearLogs.disabled = true;
      const res = await callProtectedAdminAction('clearLogs');
      btnClearLogs.disabled = false;
      if (res && res.status === 'success') {
        alert(res.message);
        cachedLogs = [];
        currentPage = 1;
        renderAllCharts([]);
        renderLogTable([]);
      } else {
        alert((res && res.message) || 'Gagal mengosongkan log.');
      }
    });
  }
}

/* ================= THREE.JS 3D TIANG ================= */
function initThreeJS() {
  const container = document.getElementById('threejs-container');
  if (!container || typeof THREE === 'undefined') return;

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 100);
  camera.position.set(0, 3.2, 6.2);
  camera.lookAt(0, 1.4, 0);

  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.setPixelRatio(window.devicePixelRatio);
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  scene.add(new THREE.AmbientLight(0xffffff, 0.75));
  const dirLight = new THREE.DirectionalLight(0xffffff, 0.85);
  dirLight.position.set(5, 10, 7);
  scene.add(dirLight);
  scene.add(new THREE.GridHelper(6, 12, 0x0ea5e9, 0x334155));

  poleGroup = new THREE.Group();
  const poleGeo = new THREE.CylinderGeometry(0.14, 0.18, 2.8, 24);
  poleGeo.translate(0, 1.4, 0);
  const poleMesh = new THREE.Mesh(poleGeo, new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.35 }));
  poleMesh.name = 'poleMesh';
  poleGroup.add(poleMesh);

  const boxGeo = new THREE.BoxGeometry(0.55, 0.38, 0.45);
  boxGeo.translate(0, 2.85, 0);
  poleGroup.add(new THREE.Mesh(boxGeo, new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.3 })));
  scene.add(poleGroup);

  window.addEventListener('resize', () => {
    if (!container || !renderer || !camera) return;
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
  });

  const animate = () => {
    requestAnimationFrame(animate);
    renderer.render(scene, camera);
  };
  animate();
}

function updateThreeJSPole(deltaThetaDeg, phiDeg, status) {
  if (!poleGroup) return;
  const thetaRad = (deltaThetaDeg * Math.PI) / 180;
  const phiRad = (phiDeg * Math.PI) / 180;
  poleGroup.rotation.z = -thetaRad * Math.cos(phiRad);
  poleGroup.rotation.x = thetaRad * Math.sin(phiRad);

  const poleMesh = poleGroup.getObjectByName('poleMesh');
  if (poleMesh) {
    if (status === 'BAHAYA') poleMesh.material.color.setHex(0xef4444);
    else if (status === 'WASPADA') poleMesh.material.color.setHex(0xf59e0b);
    else poleMesh.material.color.setHex(0x10b981);
  }
}

/* ================= KONFIGURASI GRAFIK DUAL Y-AXIS & X-AXIS CERDAS ================= */
function buildChartOptions(leftAxisTitle, rightAxisTitle = null, xAxisTitle = 'Waktu', fullTimestamps = []) {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  const textColor = isLight ? '#475569' : '#94a3b8';
  const gridColor = isLight ? '#e2e8f0' : '#1e293b';

  const scales = {
    x: {
      title: {
        display: true,
        text: xAxisTitle,
        color: textColor,
        font: { size: 11, weight: '600' }
      },
      ticks: {
        color: textColor,
        autoSkip: false,
        maxRotation: 45,
        minRotation: 45,
        padding: 4,
        font: { size: 10 }
      },
      grid: { color: gridColor }
    },
    yLeft: {
      type: 'linear',
      position: 'left',
      title: {
        display: true,
        text: leftAxisTitle,
        color: textColor,
        font: { size: 11, weight: '600' }
      },
      ticks: { color: textColor, font: { size: 10 } },
      grid: { color: gridColor }
    }
  };

  if (rightAxisTitle) {
    scales.yRight = {
      type: 'linear',
      position: 'right',
      title: {
        display: true,
        text: rightAxisTitle,
        color: textColor,
        font: { size: 11, weight: '600' }
      },
      ticks: { color: textColor, font: { size: 10 } },
      grid: { drawOnChartArea: false }
    };
  }

  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: {
        labels: { color: textColor, font: { size: 11 }, usePointStyle: true }
      },
      tooltip: {
        callbacks: {
          title: (items) => {
            const idx = items[0]?.dataIndex ?? 0;
            return fullTimestamps[idx] ? `Waktu: ${fullTimestamps[idx]}` : items[0]?.label;
          }
        }
      }
    },
    scales
  };
}

function initCharts() {
  const ctxTilt = document.getElementById('chart-tilt');
  if (ctxTilt) {
    charts.tilt = new Chart(ctxTilt, {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Sudut Kemiringan Δθ (°)',
            data: [],
            yAxisID: 'yLeft',
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.16)',
            fill: true,
            tension: 0.25,
            pointRadius: 3
          }
        ]
      },
      options: buildChartOptions('Kemiringan (°)')
    });
  }

  const ctxClimate = document.getElementById('chart-climate');
  if (ctxClimate) {
    charts.climate = new Chart(ctxClimate, {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Suhu Udara (°C)',
            data: [],
            yAxisID: 'yLeft',
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            tension: 0.25,
            pointRadius: 2.5
          },
          {
            label: 'Kelembapan Udara (%)',
            data: [],
            yAxisID: 'yRight',
            borderColor: '#06b6d4',
            tension: 0.25,
            pointRadius: 2.5
          },
          {
            label: 'Kelembapan Tanah (%)',
            data: [],
            yAxisID: 'yRight',
            borderColor: '#a855f7',
            borderDash: [4, 3],
            tension: 0.25,
            pointRadius: 2.5
          }
        ]
      },
      options: buildChartOptions('Suhu (°C)', 'Kelembapan (%)')
    });
  }

  const ctxPress = document.getElementById('chart-pressure');
  if (ctxPress) {
    charts.press = new Chart(ctxPress, {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Tekanan Udara (hPa)',
            data: [],
            yAxisID: 'yLeft',
            borderColor: '#eab308',
            backgroundColor: 'rgba(234, 179, 8, 0.14)',
            fill: true,
            tension: 0.25,
            pointRadius: 2.5
          }
        ]
      },
      options: buildChartOptions('Tekanan (hPa)')
    });
  }

  const ctxVib = document.getElementById('chart-vibration');
  if (ctxVib) {
    charts.vib = new Chart(ctxVib, {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          {
            label: 'Getaran (CPM)',
            data: [],
            yAxisID: 'yLeft',
            borderColor: '#f43f5e',
            backgroundColor: 'rgba(244, 63, 94, 0.15)',
            fill: true,
            tension: 0.25,
            pointRadius: 3
          },
          {
            label: 'Frekuensi (Hz)',
            data: [],
            yAxisID: 'yRight',
            borderColor: '#fb923c',
            borderDash: [4, 3],
            tension: 0.25,
            pointRadius: 2.5
          }
        ]
      },
      options: buildChartOptions('Getaran (CPM)', 'Frekuensi (Hz)')
    });
  }
}

function renderAllCharts(logs) {
  const rangeSelect = document.getElementById('chart-time-range');
  const range = rangeSelect ? rangeSelect.value : '1h';

  const durationMap = {
    '1h': 3600 * 1000,
    '1d': 24 * 3600 * 1000,
    '1w': 7 * 24 * 3600 * 1000,
    '1m': 30 * 24 * 3600 * 1000
  };

  const validDates = logs
    .map(item => parseTimestamp(item.timeline))
    .filter(d => d !== null);

  const latestDataTime = validDates.length > 0
    ? Math.max(...validDates.map(d => d.getTime()))
    : Date.now();

  const anchorTime = (Date.now() - latestDataTime) <= (durationMap[range] || 0)
    ? Date.now()
    : latestDataTime;

  const filtered = logs.filter(item => {
    if (range === 'all') return true;
    const dt = parseTimestamp(item.timeline);
    if (!dt) return true;
    return (anchorTime - dt.getTime()) <= durationMap[range];
  });

  let lastShownTag = '';
  let lastBucketKey = '';
  let xAxisTitle = 'Waktu';
  const fullTimestamps = filtered.map(d => formatCleanDateTime(d.timeline));

  const labels = filtered.map(item => {
    const dt = parseTimestamp(item.timeline);
    if (!dt) return formatCleanDateTime(item.timeline);

    const pad = (n) => String(n).padStart(2, '0');
    const dd = pad(dt.getDate());
    const mm = pad(dt.getMonth() + 1);
    const hh = pad(dt.getHours());
    const min = pad(dt.getMinutes());

    if (range === '1h') {
      xAxisTitle = 'Menit (1 Jam Terakhir)';
      const bucket = Math.floor(dt.getMinutes() / 5);
      const bucketKey = `${hh}-${bucket}`;
      if (bucketKey !== lastBucketKey) {
        lastBucketKey = bucketKey;
        return `${min}m`;
      }
      return '';
    }

    if (range === '1d') {
      xAxisTitle = 'Jam : Menit (1 Hari Terakhir)';
      const halfHour = Math.floor(dt.getMinutes() / 30);
      const bucketKey = `${dd}-${hh}-${halfHour}`;
      if (bucketKey !== lastBucketKey) {
        lastBucketKey = bucketKey;
        return `${hh}:${min}`;
      }
      return '';
    }

    if (range === '1w') {
      xAxisTitle = 'Hari (1 Minggu Terakhir)';
      const dayName = HARI_ID[dt.getDay()];
      const dateUniqueKey = `${dd}-${mm}-${dayName}`;
      if (dateUniqueKey !== lastShownTag) {
        lastShownTag = dateUniqueKey;
        return dayName;
      }
      return '';
    }

    xAxisTitle = range === '1m' ? 'Tanggal / Bulan (1 Bulan Terakhir)' : 'Tanggal / Bulan (Semua Data)';
    const dateTag = `${dd}/${mm}`;
    if (dateTag !== lastShownTag) {
      lastShownTag = dateTag;
      return dateTag;
    }
    return '';
  });

  if (charts.tilt) {
    charts.tilt.options = buildChartOptions('Kemiringan (°)', null, xAxisTitle, fullTimestamps);
    charts.tilt.data.labels = labels;
    charts.tilt.data.datasets[0].data = filtered.map(d => Number(calcDeltaTheta(d.ax, d.ay, d.az, cachedConfig).toFixed(2)));
    charts.tilt.update();
  }

  if (charts.climate) {
    charts.climate.options = buildChartOptions('Suhu (°C)', 'Kelembapan (%)', xAxisTitle, fullTimestamps);
    charts.climate.data.labels = labels;
    charts.climate.data.datasets[0].data = filtered.map(d => d.suhuUdara);
    charts.climate.data.datasets[1].data = filtered.map(d => d.humidityUdara);
    charts.climate.data.datasets[2].data = filtered.map(d => d.humidity);
    charts.climate.update();
  }

  if (charts.press) {
    charts.press.options = buildChartOptions('Tekanan (hPa)', null, xAxisTitle, fullTimestamps);
    charts.press.data.labels = labels;
    charts.press.data.datasets[0].data = filtered.map(d => d.tekanan);
    charts.press.update();
  }

  if (charts.vib) {
    charts.vib.options = buildChartOptions('Getaran (CPM)', 'Frekuensi (Hz)', xAxisTitle, fullTimestamps);
    charts.vib.data.labels = labels;
    charts.vib.data.datasets[0].data = filtered.map(d => Number(d.getaran) || 0);
    charts.vib.data.datasets[1].data = filtered.map(d => Number(((Number(d.getaran) || 0) / 60.0).toFixed(2)));
    charts.vib.update();
  }
}

/* ================= TABEL RIWAYAT (PAGINATION 10 BARIS) ================= */
function renderLogTable(logs) {
  const tbody = document.getElementById('log-table-body');
  const infoText = document.getElementById('table-info-text');
  const pageIndicator = document.getElementById('page-indicator');
  const btnPrev = document.getElementById('btn-prev-page');
  const btnNext = document.getElementById('btn-next-page');
  if (!tbody) return;

  const reversedLogs = [...logs].reverse();
  const totalItems = reversedLogs.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / ROWS_PER_PAGE));

  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIndex = (currentPage - 1) * ROWS_PER_PAGE;
  const pageItems = reversedLogs.slice(startIndex, startIndex + ROWS_PER_PAGE);

  if (infoText) {
    const shownEnd = Math.min(startIndex + ROWS_PER_PAGE, totalItems);
    infoText.textContent = totalItems === 0
      ? 'Belum ada data sensor'
      : `Menampilkan ${startIndex + 1}–${shownEnd} dari ${totalItems} data`;
  }
  if (pageIndicator) pageIndicator.textContent = `Halaman ${currentPage} dari ${totalPages}`;
  if (btnPrev) btnPrev.disabled = currentPage <= 1;
  if (btnNext) btnNext.disabled = currentPage >= totalPages;

  if (pageItems.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;">Belum ada data sensor.</td></tr>';
    return;
  }

  tbody.innerHTML = pageItems.map(row => {
    const vib = Number(row.getaran) || 0;
    const vibHz = (vib / 60.0).toFixed(2);
    const evalRow = evaluateStatusJS(row, cachedConfig);
    const cleanTime = formatCleanDateTime(row.timeline);
    return `
      <tr>
        <td>${cleanTime}</td>
        <td><strong>${evalRow.deltaTheta.toFixed(2)}°</strong></td>
        <td>${row.humidity}%</td>
        <td>${row.suhuUdara.toFixed(1)}°C</td>
        <td>${row.humidityUdara}%</td>
        <td>${row.tekanan.toFixed(1)}</td>
        <td>${vib > 0 ? `⚠️ ${vib} CPM (${vibHz} Hz)` : '0 CPM'}</td>
        <td><strong>${evalRow.status}</strong></td>
        <td>${row.statusData}</td>
      </tr>
    `;
  }).join('');
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function setVal(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = val;
}

async function requestDataSekarang() {
  const btn = document.getElementById("btnRequestNow");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Meminta ESP32 membaca sensor...";
  }

  try {
    // Sesuaikan nama variabel kredensial admin dengan yang dipakai di admin.js kamu
    const user = encodeURIComponent(currentAdminUser || sessionStorage.getItem("adminUser") || "");
    const pass = encodeURIComponent(currentAdminPass || sessionStorage.getItem("adminPass") || "");

    const res = await fetch(`${SCRIPT_URL}?action=requestNow&user=${user}&pass=${pass}`);
    const json = await res.json();

    if (json.status === "success") {
      // Tunggu 4 detik agar ESP32 selesai membaca sensor & mengirim ke Sheet, lalu muat ulang tampilan
      setTimeout(async () => {
        await fetchDashboardData(); // Sesuaikan dengan nama fungsi refresh data di admin.js
        if (btn) {
          btn.disabled = false;
          btn.textContent = "🔄 Minta Data Terbaru Sekarang";
        }
      }, 4000);
    } else {
      alert(json.message || "Gagal mengirim perintah.");
      if (btn) {
        btn.disabled = false;
        btn.textContent = "🔄 Minta Data Terbaru Sekarang";
      }
    }
  } catch (err) {
    alert("Terjadi kesalahan koneksi ke server.");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔄 Minta Data Terbaru Sekarang";
    }
  }
}

let cooldownTimer = null;

function mulaiCooldownTombol(detik) {
  const btn = document.getElementById("btnRequestNow");
  const btnText = document.getElementById("btnRequestText");
  if (!btn || !btnText) return;

  btn.disabled = true;
  let sisa = detik;
  btnText.textContent = `Tunggu (${sisa}d)`;

  clearInterval(cooldownTimer);
  cooldownTimer = setInterval(() => {
    sisa--;
    if (sisa <= 0) {
      clearInterval(cooldownTimer);
      btn.disabled = false;
      btnText.textContent = "Minta Data Sekarang";
    } else {
      btnText.textContent = `Tunggu (${sisa}d)`;
    }
  }, 1000);
}

async function requestDataSekarang() {
  const btn = document.getElementById("btnRequestNow");
  const btnText = document.getElementById("btnRequestText");
  const statusText = document.getElementById("syncStatusText");
  const svgIcon = btn ? btn.querySelector("svg") : null;

  if (btn) btn.disabled = true;
  if (btnText) btnText.textContent = "Menghubungi ESP32...";
  if (svgIcon) svgIcon.classList.add("spin-icon");
  if (statusText) statusText.innerHTML = "Mengirim sinyal ke ESP32, mohon tunggu <strong>±5 detik</strong>...";

  try {
    // Sesuaikan nama variabel kredensial login di admin.js kamu
    const user = encodeURIComponent(window.adminUser || sessionStorage.getItem("adminUser") || "");
    const pass = encodeURIComponent(window.adminPass || sessionStorage.getItem("adminPass") || "");

    const res = await fetch(`${SCRIPT_URL}?action=requestNow&user=${user}&pass=${pass}`);
    const json = await res.json();

    if (json.status === "cooldown") {
      if (svgIcon) svgIcon.classList.remove("spin-icon");
      if (statusText) statusText.textContent = json.message;
      mulaiCooldownTombol(json.remainingSeconds || 60);
      return;
    }

    if (json.status === "success") {
      // Tunggu 5 detik agar ESP32 sempat membaca sensor (cek tiap 3d) & POST ke Google Sheets
      setTimeout(async () => {
        if (typeof loadDashboardData === "function") await loadDashboardData();
        else if (typeof fetchDashboardData === "function") await fetchDashboardData();

        if (svgIcon) svgIcon.classList.remove("spin-icon");
        if (statusText) {
          const jam = new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
          statusText.innerHTML = `✅ Data terbaru berhasil dimuat pada <strong>${jam} WIB</strong>.`;
        }
        mulaiCooldownTombol(60); // Kunci tombol selama 1 menit
      }, 5000);
    } else {
      if (svgIcon) svgIcon.classList.remove("spin-icon");
      if (statusText) statusText.textContent = `❌ ${json.message || "Gagal meminta data."}`;
      if (btn) {
        btn.disabled = false;
        if (btnText) btnText.textContent = "Minta Data Sekarang";
      }
    }
  } catch (err) {
    if (svgIcon) svgIcon.classList.remove("spin-icon");
    if (statusText) statusText.textContent = "❌ Koneksi ke server gagal.";
    if (btn) {
      btn.disabled = false;
      if (btnText) btnText.textContent = "Minta Data Sekarang";
    }
  }
}
