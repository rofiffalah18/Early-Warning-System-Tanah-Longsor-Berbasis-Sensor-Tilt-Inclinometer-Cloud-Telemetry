/* =========================================================================
   NAMA FILE : admin.js
   FUNGSI    : Logika Panel Admin EWS Tanah Longsor (Server-Side Auth & Control)
   ========================================================================= */

let charts = {};
let scene, camera, renderer, poleGroup;
let latestRawSensor = { ax: 0, ay: 0, az: 9.81 };
let cachedLogs = [];
let cachedConfig = {
    ox: 0, oy: 0, oz: 9.81,
    waspada_theta: 5, bahaya_theta: 15,
    waspada_soil: 70, bahaya_soil: 85,
    waspada_press: 1005, bahaya_press: 998
};
let isInitialFormLoaded = false;

// =========================================================================
// 1. INISIALISASI HALAMAN, TEMA & SESI LOGIN
// =========================================================================
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    startRealtimeClock();

    // Cek sesi login tersimpan di sessionStorage
    const session = getActiveAdminSession();
    if (session && session.user && session.pass) {
        unlockAdminWorkspace(session.nama_admin);
    }

    // Event Listener Form Login
    const loginForm = document.getElementById('login-form');
    if (loginForm) {
        loginForm.addEventListener('submit', handleAdminLogin);
    }

    // Event Listener Tombol Logout
    const btnLogout = document.getElementById('btn-logout');
    if (btnLogout) {
        btnLogout.addEventListener('click', handleAdminLogout);
    }

    // Event Listener Dropdown Rentang Waktu Grafik
    const timeRangeSelect = document.getElementById('chart-time-range');
    if (timeRangeSelect) {
        timeRangeSelect.addEventListener('change', () => {
            renderAllCharts(cachedLogs);
        });
    }

    // Event Listener Kontrol Admin (Kalibrasi, Threshold, Email, Clear Log)
    bindAdminControls();
});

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
        const now = new Date();
        clockEl.textContent = now.toLocaleTimeString('id-ID', { hour12: false });
    };
    tick();
    setInterval(tick, 1000);
}

// =========================================================================
// 2. AUTENTIKASI SERVER-SIDE (TANPA BOCORKAN TAB ADMIN KE BROWSER)
// =========================================================================
function getActiveAdminSession() {
    try {
        const raw = sessionStorage.getItem('ews_admin_session');
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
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
            sessionStorage.setItem('ews_admin_session', JSON.stringify({
                user: user,
                pass: pass,
                nama_admin: data.nama_admin || user
            }));
            unlockAdminWorkspace(data.nama_admin || user);
        } else {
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
    if (badge) {
        badge.textContent = `Admin: ${adminName}`;
        badge.classList.remove('hidden');
    }
    if (btnLogout) btnLogout.classList.remove('hidden');

    initThreeJS();
    initCharts();
    fetchDashboardData();
    setInterval(fetchDashboardData, 5000);
}

function handleAdminLogout() {
    sessionStorage.removeItem('ews_admin_session');
    location.reload();
}

async function callProtectedAdminAction(actionName, extraParams = {}) {
    const session = getActiveAdminSession();
    if (!session) {
        alert('Sesi admin telah berakhir. Silakan login ulang.');
        location.reload();
        return null;
    }

    const query = new URLSearchParams({
        action: actionName,
        user: session.user,
        pass: session.pass,
        ...extraParams
    });

    const res = await fetch(`${SCRIPT_URL}?${query.toString()}`);
    return await res.json();
}

// =========================================================================
// 3. PENGAMBILAN DATA TELEMETRI & PEMBARUAN UI REAL-TIME
// =========================================================================
async function fetchDashboardData() {
    try {
        const res = await fetch(`${SCRIPT_URL}?action=getData`);
        const data = await res.json();
        if (data.status !== 'success') return;

        cachedConfig = data.config || cachedConfig;
        cachedLogs = Array.isArray(data.logs) ? data.logs : [];

        // Isi form konfigurasi sekali saat pertama kali dibuka agar tidak menimpa ketikan admin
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

function populateConfigForms(cfg) {
    setVal('input-ox', cfg.ox);
    setVal('input-oy', cfg.oy);
    setVal('input-oz', cfg.oz);

    setVal('th-waspada-theta', cfg.waspada_theta);
    setVal('th-bahaya-theta', cfg.bahaya_theta);
    setVal('th-waspada-soil', cfg.waspada_soil);
    setVal('th-bahaya-soil', cfg.bahaya_soil);
    setVal('th-waspada-press', cfg.waspada_press);
    setVal('th-bahaya-press', cfg.bahaya_press);
}

function populateAdminEmailDropdown(emails) {
    const select = document.getElementById('email-target');
    if (!select) return;
    // Pertahankan opsi bawaan ("all" dan "custom") lalu tambahkan daftar email admin
    const existingCustom = select.querySelector('option[value="custom"]');
    emails.forEach(mail => {
        if (!select.querySelector(`option[value="${mail}"]`)) {
            const opt = document.createElement('option');
            opt.value = mail;
            opt.textContent = `Admin: ${mail}`;
            if (existingCustom) {
                select.insertBefore(opt, existingCustom);
            } else {
                select.appendChild(opt);
            }
        }
    });
}

function updateDashboardUI() {
    if (cachedLogs.length === 0) return;

    const latest = cachedLogs[cachedLogs.length - 1];
    latestRawSensor = { ax: latest.ax, ay: latest.ay, az: latest.az };

    // Tampilkan raw sensor di kotak kalibrasi Admin
    const rawPreview = document.getElementById('live-raw-xyz');
    if (rawPreview) {
        rawPreview.textContent = `Ax: ${latest.ax.toFixed(2)} | Ay: ${latest.ay.toFixed(2)} | Az: ${latest.az.toFixed(2)}`;
    }

    // Hitung selisih Kartesian & Transformasi Koordinat Bola (r, theta, phi)
    const dx = latest.ax - cachedConfig.ox;
    const dy = latest.ay - cachedConfig.oy;
    const dz = latest.az - cachedConfig.oz;

    const rCal = Math.sqrt(cachedConfig.ox ** 2 + cachedConfig.oy ** 2 + cachedConfig.oz ** 2) || 9.81;
    const rCur = Math.sqrt(latest.ax ** 2 + latest.ay ** 2 + latest.az ** 2) || 9.81;

    const theta0 = Math.acos(Math.min(1, Math.max(-1, cachedConfig.oz / rCal))) * (180 / Math.PI);
    const theta1 = Math.acos(Math.min(1, Math.max(-1, latest.az / rCur))) * (180 / Math.PI);
    const deltaTheta = Math.abs(theta1 - theta0);

    let phi = Math.atan2(dy, dx) * (180 / Math.PI);
    if (phi < 0) phi += 360;

    // Update 8 Kartu Metrik
    setText('val-ax', dx.toFixed(2));
    setText('sub-ax', `Raw Ax: ${latest.ax.toFixed(2)} m/s²`);

    setText('val-ay', dy.toFixed(2));
    setText('sub-ay', `Raw Ay: ${latest.ay.toFixed(2)} m/s²`);

    setText('val-az', latest.az.toFixed(2));
    setText('sub-az', `Offset Az: ${cachedConfig.oz.toFixed(2)} m/s²`);

    setText('val-theta', `${deltaTheta.toFixed(2)}°`);
    setText('sub-theta', `Azimut φ: ${phi.toFixed(1)}° | Bahaya: ≥${cachedConfig.bahaya_theta}°`);

    setText('val-soil', `${latest.humidity}%`);
    setText('sub-soil', `Soil Moisture | Bahaya: ≥${cachedConfig.bahaya_soil}%`);

    setText('val-temp', `${latest.suhuUdara.toFixed(1)} °C`);
    setText('val-air-humi', `${latest.humidityUdara}%`);
    setText('val-press', `${latest.tekanan.toFixed(1)} hPa`);
    setText('sub-press', `Waspada <${cachedConfig.waspada_press} | Bahaya <${cachedConfig.bahaya_press}`);

    // Update Banner Status Peringatan
    updateStatusBanner(latest.keterangan, deltaTheta, latest.humidity, latest.tekanan);

    // Update Visualisasi 3D Tiang Sensor
    updateThreeJSPole(deltaTheta, phi, latest.keterangan);

    // Update 4 Grafik & Tabel Riwayat
    renderAllCharts(cachedLogs);
    renderLogTable(cachedLogs);
}

function updateStatusBanner(status, deltaTheta, soil, press) {
    const banner = document.getElementById('status-banner');
    const title = document.getElementById('banner-title');
    const desc = document.getElementById('banner-desc');
    if (!banner || !title || !desc) return;

    banner.classList.remove('status-aman', 'status-waspada', 'status-bahaya');
    const st = (status || 'AMAN').toUpperCase();

    if (st === 'BAHAYA') {
        banner.classList.add('status-bahaya');
        title.textContent = 'STATUS: BAHAYA (POTENSI LONGSOR TINGGI)';
        desc.textContent = `Peringatan Kritis! Sudut Bola θ ${deltaTheta.toFixed(2)}° | Humidity Tanah ${soil}% | Tekanan ${press.toFixed(1)} hPa.`;
    } else if (st === 'WASPADA') {
        banner.classList.add('status-waspada');
        title.textContent = 'STATUS: WASPADA (SIAGA PERGERAKAN)';
        desc.textContent = `Parameter mendekati batas kritis: Sudut Bola θ ${deltaTheta.toFixed(2)}° | Humidity Tanah ${soil}% | Tekanan ${press.toFixed(1)} hPa.`;
    } else {
        banner.classList.add('status-aman');
        title.textContent = 'STATUS: AMAN (KONDISI LERENG STABIL)';
        desc.textContent = `Tidak terdeteksi pergeseran tanah signifikan. Sudut θ ${deltaTheta.toFixed(2)}° | Tanah ${soil}% | Tekanan ${press.toFixed(1)} hPa.`;
    }
}

// =========================================================================
// 4. KONTROL AKSI ADMIN (KALIBRASI, THRESHOLD, EMAIL, CLEAR LOG)
// =========================================================================
function bindAdminControls() {
    // A. Tombol Set Titik Nol Otomatis (Ambil Raw XYZ Saat Ini)
    const btnSetZero = document.getElementById('btn-set-zero');
    if (btnSetZero) {
        btnSetZero.addEventListener('click', async () => {
            if (!confirm(`Jadikan posisi sensor saat ini (Ax=${latestRawSensor.ax}, Ay=${latestRawSensor.ay}, Az=${latestRawSensor.az}) sebagai Titik Nol (0°)?`)) return;

            btnSetZero.disabled = true;
            const res = await callProtectedAdminAction('saveOffset', {
                ox: latestRawSensor.ax,
                oy: latestRawSensor.ay,
                oz: latestRawSensor.az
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

    // B. Tombol Simpan Offset Manual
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

    // C. Tombol Reset Offset ke Default (0, 0, 9.81)
    const btnResetOffset = document.getElementById('btn-reset-offset');
    if (btnResetOffset) {
        btnResetOffset.addEventListener('click', async () => {
            if (!confirm('Reset offset kalibrasi ke default (0, 0, 9.81)?')) return;
            const res = await callProtectedAdminAction('saveOffset', { ox: 0, oy: 0, oz: 9.81 });
            if (res && res.status === 'success') {
                setVal('input-ox', 0);
                setVal('input-oy', 0);
                setVal('input-oz', 9.81);
                alert(res.message);
                fetchDashboardData();
            }
        });
    }

    // D. Tombol Simpan Ambang Batas (Threshold)
    const btnSaveTh = document.getElementById('btn-save-threshold');
    if (btnSaveTh) {
        btnSaveTh.addEventListener('click', async () => {
            const payload = {
                waspada_theta: document.getElementById('th-waspada-theta').value,
                bahaya_theta:  document.getElementById('th-bahaya-theta').value,
                waspada_soil:  document.getElementById('th-waspada-soil').value,
                bahaya_soil:   document.getElementById('th-bahaya-soil').value,
                waspada_press: document.getElementById('th-waspada-press').value,
                bahaya_press:  document.getElementById('th-bahaya-press').value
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

    // E. Dropdown & Tombol Kirim Laporan Email Manual
    const emailSelect = document.getElementById('email-target');
    const customInputWrap = document.getElementById('custom-email-wrapper');
    if (emailSelect && customInputWrap) {
        emailSelect.addEventListener('change', () => {
            if (emailSelect.value === 'custom') {
                customInputWrap.classList.remove('hidden');
            } else {
                customInputWrap.classList.add('hidden');
            }
        });
    }

    const btnSendEmail = document.getElementById('btn-send-email');
    if (btnSendEmail) {
        btnSendEmail.addEventListener('click', async () => {
            const selectedVal = emailSelect ? emailSelect.value : 'all';
            let target = 'all';
            let customEmail = '';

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

    // F. Tombol Kosongkan Data IOT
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
                renderAllCharts([]);
                renderLogTable([]);
            } else {
                alert((res && res.message) || 'Gagal mengosongkan log.');
            }
        });
    }
}

// =========================================================================
// 5. VISUALISASI 3D TIANG SENSOR (THREE.JS — KOORDINAT BOLA)
// =========================================================================
function initThreeJS() {
    const container = document.getElementById('threejs-container');
    if (!container || typeof THREE === 'undefined') return;

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 100);
    camera.position.set(0, 3.2, 6.5);
    camera.lookAt(0, 1.4, 0);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.setPixelRatio(window.devicePixelRatio);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    scene.add(ambientLight);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(5, 10, 7);
    scene.add(dirLight);

    const gridHelper = new THREE.GridHelper(6, 12, 0x0ea5e9, 0x334155);
    scene.add(gridHelper);

    // Grup Tiang Sensor dengan Pivot di Pangkal Tanah (y = 0)
    poleGroup = new THREE.Group();
    const poleGeo = new THREE.CylinderGeometry(0.14, 0.18, 2.8, 24);
    poleGeo.translate(0, 1.4, 0);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.35 });
    const poleMesh = new THREE.Mesh(poleGeo, poleMat);
    poleMesh.name = 'poleMesh';
    poleGroup.add(poleMesh);

    // Kepala Sensor Box di Puncak Tiang
    const boxGeo = new THREE.BoxGeometry(0.55, 0.38, 0.45);
    boxGeo.translate(0, 2.85, 0);
    const boxMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.3 });
    poleGroup.add(new THREE.Mesh(boxGeo, boxMat));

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

    // Proyeksi kemiringan bola ke sumbu X dan Z Three.js
    poleGroup.rotation.z = -thetaRad * Math.cos(phiRad);
    poleGroup.rotation.x = thetaRad * Math.sin(phiRad);

    const poleMesh = poleGroup.getObjectByName('poleMesh');
    if (poleMesh) {
        const st = (status || 'AMAN').toUpperCase();
        if (st === 'BAHAYA') poleMesh.material.color.setHex(0xef4444);
        else if (st === 'WASPADA') poleMesh.material.color.setHex(0xf59e0b);
        else poleMesh.material.color.setHex(0x10b981);
    }
}

// =========================================================================
// 6. 4 GRAFIK TERPISAH (CHART.JS — SUMBU X MIRING 45 DERAJAT)
// =========================================================================
function makeBaseChartOptions(yTitle) {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    const textColor = isLight ? '#475569' : '#94a3b8';
    const gridColor = isLight ? '#e2e8f0' : '#1e293b';

    return {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
            legend: {
                labels: { color: textColor, font: { size: 11 } }
            }
        },
        scales: {
            x: {
                ticks: {
                    color: textColor,
                    autoSkip: false,
                    minRotation: 45,
                    maxRotation: 45,
                    padding: 6,
                    font: { size: 10 }
                },
                grid: { color: gridColor }
            },
            y: {
                title: { display: true, text: yTitle, color: textColor, font: { size: 11 } },
                ticks: { color: textColor, font: { size: 10 } },
                grid: { color: gridColor }
            }
        }
    };
}

function initCharts() {
    const ctxAccel = document.getElementById('chart-accel');
    const ctxSoil  = document.getElementById('chart-soil');
    const ctxAir   = document.getElementById('chart-air');
    const ctxPress = document.getElementById('chart-pressure');

    if (ctxAccel) {
        charts.accel = new Chart(ctxAccel, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Ax (m/s²)', data: [], borderColor: '#38bdf8', tension: 0.25, pointRadius: 2 },
                    { label: 'Ay (m/s²)', data: [], borderColor: '#f59e0b', tension: 0.25, pointRadius: 2 },
                    { label: 'Az (m/s²)', data: [], borderColor: '#10b981', tension: 0.25, pointRadius: 2 }
                ]
            },
            options: makeBaseChartOptions('m/s²')
        });
    }

    if (ctxSoil) {
        charts.soil = new Chart(ctxSoil, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Kelembapan Tanah (%)', data: [], borderColor: '#a855f7', backgroundColor: 'rgba(168,85,247,0.12)', fill: true, tension: 0.25, pointRadius: 2 }
                ]
            },
            options: makeBaseChartOptions('%')
        });
    }

    if (ctxAir) {
        charts.air = new Chart(ctxAir, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Suhu Udara (°C)', data: [], borderColor: '#ef4444', tension: 0.25, pointRadius: 2 },
                    { label: 'Humidity Udara (%)', data: [], borderColor: '#06b6d4', tension: 0.25, pointRadius: 2 }
                ]
            },
            options: makeBaseChartOptions('°C / %')
        });
    }

    if (ctxPress) {
        charts.press = new Chart(ctxPress, {
            type: 'line',
            data: {
                labels: [],
                datasets: [
                    { label: 'Tekanan Udara (hPa)', data: [], borderColor: '#eab308', backgroundColor: 'rgba(234,179,8,0.12)', fill: true, tension: 0.25, pointRadius: 2 }
                ]
            },
            options: makeBaseChartOptions('hPa')
        });
    }
}

function renderAllCharts(logs) {
    if (!charts.accel) return;

    const rangeSelect = document.getElementById('chart-time-range');
    const range = rangeSelect ? rangeSelect.value : '1h';
    const now = Date.now();

    const filtered = logs.filter(item => {
        const t = new Date(item.timeline.replace(' ', 'T')).getTime();
        if (isNaN(t)) return true;
        if (range === '1h') return (now - t) <= 3600 * 1000;
        if (range === '1d') return (now - t) <= 24 * 3600 * 1000;
        if (range === '1w') return (now - t) <= 7 * 24 * 3600 * 1000;
        return true;
    });

    // Format label sumbu X: HH:MM untuk 1 Jam/1 Hari; DD/MM/YY hanya pada titik pertama hari tsb untuk 1 Minggu/Semua
    let lastDateTag = '';
    const labels = filtered.map(item => {
        const parts = item.timeline.split(' ');
        const datePart = parts[0] || '';
        const timePart = (parts[1] || '').slice(0, 5);

        if (range === '1h' || range === '1d') {
            return timePart || item.timeline;
        } else {
            const dSplit = datePart.split('-');
            const formattedDate = dSplit.length === 3 ? `${dSplit[2]}/${dSplit[1]}/${dSplit[0].slice(2)}` : datePart;
            if (formattedDate !== lastDateTag) {
                lastDateTag = formattedDate;
                return formattedDate;
            }
            return '';
        }
    });

    const optsAccel = makeBaseChartOptions('m/s²');
    const optsSoil  = makeBaseChartOptions('%');
    const optsAir   = makeBaseChartOptions('°C / %');
    const optsPress = makeBaseChartOptions('hPa');

    charts.accel.options = optsAccel;
    charts.accel.data.labels = labels;
    charts.accel.data.datasets[0].data = filtered.map(d => d.ax);
    charts.accel.data.datasets[1].data = filtered.map(d => d.ay);
    charts.accel.data.datasets[2].data = filtered.map(d => d.az);
    charts.accel.update();

    charts.soil.options = optsSoil;
    charts.soil.data.labels = labels;
    charts.soil.data.datasets[0].data = filtered.map(d => d.humidity);
    charts.soil.update();

    charts.air.options = optsAir;
    charts.air.data.labels = labels;
    charts.air.data.datasets[0].data = filtered.map(d => d.suhuUdara);
    charts.air.data.datasets[1].data = filtered.map(d => d.humidityUdara);
    charts.air.update();

    charts.press.options = optsPress;
    charts.press.data.labels = labels;
    charts.press.data.datasets[0].data = filtered.map(d => d.tekanan);
    charts.press.update();
}

// =========================================================================
// 7. TABEL RIWAYAT LOG TELEMETRI
// =========================================================================
function renderLogTable(logs) {
    const tbody = document.getElementById('log-table-body');
    if (!tbody) return;

    const recent = [...logs].reverse().slice(0, 30);
    if (recent.length === 0) {
        tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;">Belum ada data sensor.</td></tr>';
        return;
    }

    tbody.innerHTML = recent.map(row => `
        <tr>
            <td>${row.timeline}</td>
            <td>${row.ax.toFixed(2)}</td>
            <td>${row.ay.toFixed(2)}</td>
            <td>${row.az.toFixed(2)}</td>
            <td>${row.humidity}%</td>
            <td>${row.suhuUdara.toFixed(1)}°C</td>
            <td>${row.humidityUdara}%</td>
            <td>${row.tekanan.toFixed(1)}</td>
            <td><strong>${row.keterangan}</strong></td>
            <td>${row.statusESP}</td>
            <td>${row.statusData}</td>
        </tr>
    `).join('');
}

// Helper DOM
function setText(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
}
function setVal(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val;
}
