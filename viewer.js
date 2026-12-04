// =========================================================================
// NAMA FILE : viewer.js
// FUNGSI    : Logika Halaman Publik (3D Bola + 4 Grafik Terpisah + Time Filter)
// =========================================================================

const SCRIPT_URL_VIEWER = (typeof ENV_CONFIG !== 'undefined' && ENV_CONFIG.GOOGLE_SCRIPT_URL) 
    ? ENV_CONFIG.GOOGLE_SCRIPT_URL 
    : "";
const INTERVAL_VIEWER = (typeof ENV_CONFIG !== 'undefined' && ENV_CONFIG.REFRESH_INTERVAL) 
    ? ENV_CONFIG.REFRESH_INTERVAL 
    : 3000;

let offsets = { x: 0, y: 0, z: 0 };
let thresholds = {
    warnTilt: 7.0,
    dangerTilt: 15.0,
    warnHumi: 70,
    dangerHumi: 85,
    warnPress: 1005,
    dangerPress: 998
};

let logHistory = [];

// KONVERSI KARTESIAN (dx, dy, dz) KE KOORDINAT BOLA (r, theta, phi)
function cartesianToSpherical(dx, dy, dz) {
    const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const rHoriz = Math.sqrt(dx * dx + dz * dz);
    const thetaRad = (rHoriz === 0 && dy === 0) ? 0 : Math.atan2(dy, rHoriz);
    const phiRad   = (dx === 0 && dz === 0) ? 0 : Math.atan2(dz, dx);
    return {
        r: r,
        thetaRad: thetaRad,
        thetaDeg: thetaRad * (180 / Math.PI),
        phiRad: phiRad,
        phiDeg: phiRad * (180 / Math.PI)
    };
}

function sanitizeSensorVal(val, maxAbs = 2000) {
    const n = Number(val);
    if (!Number.isFinite(n) || Math.abs(n) > maxAbs) return 0;
    return n;
}

// PARSING TIMESTAMP DARI SHEET (YYYY-MM-DD HH:mm:ss)
function parseTimestampObj(ts) {
    const str = String(ts || '').trim();
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
        return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
    }
    const parsed = new Date(str);
    return isNaN(parsed.getTime()) ? null : parsed;
}

// FILTER DATA SESUAI DROPDOWN RANGE WAKTU
function getFilteredLogsByRange(logs, rangeMode) {
    if (!logs || logs.length === 0) return [];
    if (rangeMode === 'all') return logs;

    // Gunakan timestamp data terbaru sebagai acuan waktu agar tetap tampil walau data lama
    let latestMs = Date.now();
    for (let i = logs.length - 1; i >= 0; i--) {
        const d = parseTimestampObj(logs[i].timestamp);
        if (d) { latestMs = d.getTime(); break; }
    }

    const durationMap = {
        '1h': 1 * 3600 * 1000,
        '1d': 24 * 3600 * 1000,
        '1w': 7 * 24 * 3600 * 1000
    };
    const cutoffMs = latestMs - (durationMap[rangeMode] || 0);

    return logs.filter(item => {
        const d = parseTimestampObj(item.timestamp);
        return d ? d.getTime() >= cutoffMs : true;
    });
}

// FORMAT LABEL SUMBU X SESUAI ATURAN:
// - 1h / 1d -> "HH:MM" tanpa tanggal
// - 1w / all -> "DD/MM/YY" hanya pada data PERTAMA di tanggal tersebut, data ke-2 dst kosong ""
function buildXAxisLabels(filteredLogs, rangeMode) {
    let lastShownDate = "";

    return filteredLogs.map(item => {
        const d = parseTimestampObj(item.timestamp);
        if (!d) return String(item.timestamp || '');

        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');

        if (rangeMode === '1h' || rangeMode === '1d') {
            return `${hh}:${mm}`;
        }

        const dd = String(d.getDate()).padStart(2, '0');
        const mo = String(d.getMonth() + 1).padStart(2, '0');
        const yy = String(d.getFullYear()).slice(-2);
        const dateStr = `${dd}/${mo}/${yy}`;

        if (dateStr !== lastShownDate) {
            lastShownDate = dateStr;
            return dateStr;
        }
        return ""; // Data ke-2 s/d ke-N di hari yang sama dikosongkan label sumbu X-nya
    });
}

function updateClock() {
    const el = document.getElementById('jam-realtime');
    if (el) el.innerText = new Date().toLocaleTimeString('id-ID');
}
updateClock();
setInterval(updateClock, 1000);

// VISUALISASI 3D TIANG SENSOR DENGAN KOORDINAT BOLA (r, theta, phi)
const container3D = document.getElementById('threejs-container');
container3D.style.position = 'relative';

const hud3D = document.createElement('div');
hud3D.style.cssText = `
    position: absolute; top: 10px; left: 12px; z-index: 5;
    font-family: monospace; font-size: 11px; line-height: 1.55;
    padding: 6px 10px; border-radius: 6px;
    background: rgba(15, 23, 42, 0.78); color: #f1f5f9;
    pointer-events: none; backdrop-filter: blur(4px);
`;
hud3D.innerHTML = `
    <div id="hud-ref-angle">⬜ Referensi Tegak (0,0,0) : θ = 0.00° | φ = 0.0°</div>
    <div id="hud-actual-angle">🟦 Koordinat Bola : r = 0.00 | θ = 0.00° | φ = 0.0°</div>
`;
container3D.appendChild(hud3D);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, (container3D.clientWidth || 400) / (container3D.clientHeight || 360), 0.1, 100);
camera.position.set(3.2, 3.0, 4.2);
camera.lookAt(0, 1.1, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setSize(container3D.clientWidth || 400, container3D.clientHeight || 360);
container3D.appendChild(renderer.domElement);

scene.add(new THREE.AmbientLight(0xffffff, 0.75));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.95);
dirLight.position.set(5, 8, 5);
scene.add(dirLight);

let gridHelper = new THREE.GridHelper(5, 10, 0x0ea5e9, 0x1e293b);
scene.add(gridHelper);
scene.add(new THREE.AxesHelper(1.8));

const refGhostGroup = new THREE.Group();
scene.add(refGhostGroup);

const ghostMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.24, depthWrite: false });
const ghostWireMat = new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.6 });

const refPole = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 2.0, 20), ghostMat);
refPole.position.y = 1.0;
refGhostGroup.add(refPole);

const refBoxGeo = new THREE.BoxGeometry(0.65, 0.45, 0.4);
const refBox = new THREE.Mesh(refBoxGeo, ghostMat);
refBox.position.y = 2.1;
refGhostGroup.add(refBox);

const refBoxEdges = new THREE.LineSegments(new THREE.EdgesGeometry(refBoxGeo), ghostWireMat);
refBoxEdges.position.y = 2.1;
refGhostGroup.add(refBoxEdges);

const centerRing = new THREE.Mesh(
    new THREE.RingGeometry(0.22, 0.28, 32),
    new THREE.MeshBasicMaterial({ color: 0x94a3b8, side: THREE.DoubleSide, transparent: true, opacity: 0.5 })
);
centerRing.rotation.x = -Math.PI / 2;
centerRing.position.y = 0.01;
scene.add(centerRing);

const sensorPivot = new THREE.Group();
scene.add(sensorPivot);

const poleMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.12, 0.15, 2.0, 24),
    new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6, roughness: 0.3 })
);
poleMesh.position.y = 1.0;
sensorPivot.add(poleMesh);

const boxMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, metalness: 0.2, roughness: 0.4 });
const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.45, 0.4), boxMat);
boxMesh.position.y = 2.1;
sensorPivot.add(boxMesh);

const frontMesh = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.15, 0.1), new THREE.MeshStandardMaterial({ color: 0xef4444 }));
frontMesh.position.set(0, 2.1, 0.22);
sensorPivot.add(frontMesh);

const floorDropDot = new THREE.Mesh(
    new THREE.CircleGeometry(0.12, 24),
    new THREE.MeshBasicMaterial({ color: 0xef4444, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
);
floorDropDot.rotation.x = -Math.PI / 2;
floorDropDot.position.y = 0.015;
scene.add(floorDropDot);

// Target rotasi dari koordinat bola (theta, phi)
let targetRotX = 0, targetRotZ = 0;

function animate3D() {
    requestAnimationFrame(animate3D);
    sensorPivot.rotation.x += (targetRotX - sensorPivot.rotation.x) * 0.2;
    sensorPivot.rotation.z += (targetRotZ - sensorPivot.rotation.z) * 0.2;

    const tipPos = new THREE.Vector3(0, 2.3, 0);
    tipPos.applyEuler(sensorPivot.rotation);
    floorDropDot.position.x = tipPos.x;
    floorDropDot.position.z = tipPos.z;

    renderer.render(scene, camera);
}
animate3D();

window.addEventListener('resize', () => {
    if (!container3D || !container3D.clientWidth) return;
    camera.aspect = container3D.clientWidth / container3D.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container3D.clientWidth, container3D.clientHeight);
});

// INISIALISASI 4 GRAFIK TERPISAH (CHART.JS)
function makeBaseChartOptions(yTitle) {
    return {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
            legend: { labels: { color: '#cbd5e1', boxWidth: 12, font: { size: 11 } } },
            tooltip: {
                callbacks: {
                    title: (items) => {
                        if (!items.length) return '';
                        const idx = items[0].dataIndex;
                        const rangeMode = document.getElementById('time-range-select')?.value || '1d';
                        const filtered = getFilteredLogsByRange(logHistory, rangeMode);
                        return filtered[idx] ? `Waktu: ${filtered[idx].timestamp}` : '';
                    }
                }
            }
        },
        scales: {
            x: {
                ticks: {
                    color: '#94a3b8',
                    autoSkip: false,
                    minRotation: 45,
                    maxRotation: 45,
                    padding: 6,
                    font: { size: 10 }
                },
                grid: { color: '#1e293b' }
            },
            y: {
                title: { display: true, text: yTitle, color: '#94a3b8', font: { size: 11 } },
                ticks: { color: '#94a3b8', font: { size: 10 } },
                grid: { color: '#1e293b' }
            }
        }
    };
}

const chartXYZ = new Chart(document.getElementById('chartXYZ').getContext('2d'), {
    type: 'line',
    data: {
        labels: [],
        datasets: [
            { label: 'ΔX (m/s²)', data: [], borderColor: '#38bdf8', tension: 0.25, borderWidth: 2, pointRadius: 2 },
            { label: 'ΔY (m/s²)', data: [], borderColor: '#10b981', tension: 0.25, borderWidth: 2, pointRadius: 2 },
            { label: 'ΔZ (m/s²)', data: [], borderColor: '#f59e0b', tension: 0.25, borderWidth: 2, pointRadius: 2 }
        ]
    },
    options: makeBaseChartOptions('Akselerasi (m/s²)')
});

const chartTemp = new Chart(document.getElementById('chartTemp').getContext('2d'), {
    type: 'line',
    data: {
        labels: [],
        datasets: [
            { label: 'Suhu Udara (°C)', data: [], borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,0.12)', fill: true, tension: 0.25, borderWidth: 2, pointRadius: 2 }
        ]
    },
    options: makeBaseChartOptions('Suhu (°C)')
});

const chartHumi = new Chart(document.getElementById('chartHumi').getContext('2d'), {
    type: 'line',
    data: {
        labels: [],
        datasets: [
            { label: 'Humidity Tanah (%)', data: [], borderColor: '#f59e0b', tension: 0.25, borderWidth: 2, pointRadius: 2 },
            { label: 'Humidity Udara (%)', data: [], borderColor: '#06b6d4', tension: 0.25, borderWidth: 2, pointRadius: 2 }
        ]
    },
    options: makeBaseChartOptions('Kelembapan (%)')
});

const chartPress = new Chart(document.getElementById('chartPress').getContext('2d'), {
    type: 'line',
    data: {
        labels: [],
        datasets: [
            { label: 'Tekanan Udara (hPa)', data: [], borderColor: '#a855f7', backgroundColor: 'rgba(168,85,247,0.12)', fill: true, tension: 0.25, borderWidth: 2, pointRadius: 2 }
        ]
    },
    options: makeBaseChartOptions('Tekanan (hPa)')
});

const allCharts = [chartXYZ, chartTemp, chartHumi, chartPress];

function renderAllCharts() {
    const rangeMode = document.getElementById('time-range-select')?.value || '1d';
    const filtered = getFilteredLogsByRange(logHistory, rangeMode);
    const xLabels = buildXAxisLabels(filtered, rangeMode);

    chartXYZ.data.labels = xLabels;
    chartXYZ.data.datasets[0].data = filtered.map(d => (sanitizeSensorVal(d.x, 100) - offsets.x).toFixed(2));
    chartXYZ.data.datasets[1].data = filtered.map(d => (sanitizeSensorVal(d.y, 100) - offsets.y).toFixed(2));
    chartXYZ.data.datasets[2].data = filtered.map(d => (sanitizeSensorVal(d.z, 100) - offsets.z).toFixed(2));

    chartTemp.data.labels = xLabels;
    chartTemp.data.datasets[0].data = filtered.map(d => sanitizeSensorVal(d.airTemp, 100).toFixed(1));

    chartHumi.data.labels = xLabels;
    chartHumi.data.datasets[0].data = filtered.map(d => sanitizeSensorVal(d.humi, 100));
    chartHumi.data.datasets[1].data = filtered.map(d => sanitizeSensorVal(d.airHumi, 100));

    chartPress.data.labels = xLabels;
    chartPress.data.datasets[0].data = filtered.map(d => sanitizeSensorVal(d.pressure, 1200).toFixed(1));

    allCharts.forEach(c => c.update('none'));
}

const rangeSelectEl = document.getElementById('time-range-select');
if (rangeSelectEl) {
    rangeSelectEl.addEventListener('change', renderAllCharts);
}

// TOGGLE TEMA
const btnTheme = document.getElementById('btn-theme-toggle');

function applyTheme(theme) {
    const isLight = theme === 'light';
    if (isLight) {
        document.documentElement.setAttribute('data-theme', 'light');
        if (btnTheme) btnTheme.innerText = '🌙 Mode Gelap';
    } else {
        document.documentElement.removeAttribute('data-theme');
        if (btnTheme) btnTheme.innerText = '☀️ Mode Terang';
    }

    const textColor = isLight ? '#334155' : '#cbd5e1';
    const gridColor = isLight ? '#cbd5e1' : '#1e293b';
    allCharts.forEach(ch => {
        ch.options.plugins.legend.labels.color = textColor;
        ch.options.scales.x.ticks.color = textColor;
        ch.options.scales.x.grid.color = gridColor;
        ch.options.scales.y.ticks.color = textColor;
        ch.options.scales.y.title.color = textColor;
        ch.options.scales.y.grid.color = gridColor;
        ch.update('none');
    });

    scene.remove(gridHelper);
    gridHelper = new THREE.GridHelper(5, 10, 0x0ea5e9, isLight ? 0x94a3b8 : 0x1e293b);
    scene.add(gridHelper);

    localStorage.setItem('ews_theme', theme);
}

applyTheme(localStorage.getItem('ews_theme') || 'dark');
if (btnTheme) {
    btnTheme.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme');
        applyTheme(current === 'light' ? 'dark' : 'light');
    });
}

function updateThresholdLabels() {
    document.getElementById('disp-dt').innerText = thresholds.dangerTilt;
    document.getElementById('disp-dh').innerText = thresholds.dangerHumi;
    document.getElementById('disp-wp').innerText = thresholds.warnPress;
    document.getElementById('disp-dp').innerText = thresholds.dangerPress;
}

function evaluateDisasterStatus(thetaDeg, humi, pressure) {
    const banner = document.getElementById('disaster-banner');
    const title = document.getElementById('status-title');
    const desc = document.getElementById('status-desc');
    const absTheta = Math.abs(thetaDeg);

    banner.classList.remove('status-aman', 'status-waspada', 'status-bahaya');

    let triggers = [];
    if (absTheta >= thresholds.dangerTilt) triggers.push(`Sudut Bola θ ${absTheta.toFixed(2)}° (≥${thresholds.dangerTilt}°)`);
    if (humi >= thresholds.dangerHumi) triggers.push(`Humidity Tanah ${humi}% (≥${thresholds.dangerHumi}%)`);
    if (pressure > 0 && pressure <= thresholds.dangerPress) triggers.push(`Tekanan Rendah ${pressure.toFixed(1)} hPa (≤${thresholds.dangerPress} hPa)`);

    if (triggers.length > 0) {
        banner.classList.add('status-bahaya');
        title.innerText = 'STATUS: BAHAYA (EVAKUASI SEGERA!)';
        desc.innerText = `Peringatan kritis terdeteksi pada: ${triggers.join(' | ')}.`;
        boxMat.color.setHex(0xef4444);
        return 'BAHAYA';
    }

    let warnTriggers = [];
    if (absTheta >= thresholds.warnTilt) warnTriggers.push(`Sudut Bola θ ${absTheta.toFixed(2)}°`);
    if (humi >= thresholds.warnHumi) warnTriggers.push(`Humidity Tanah ${humi}%`);
    if (pressure > 0 && pressure <= thresholds.warnPress) warnTriggers.push(`Tekanan ${pressure.toFixed(1)} hPa`);

    if (warnTriggers.length > 0) {
        banner.classList.add('status-waspada');
        title.innerText = 'STATUS: WASPADA (SIAGA PERGERAKAN)';
        desc.innerText = `Parameter mendekati batas kritis: ${warnTriggers.join(' | ')}.`;
        boxMat.color.setHex(0xf59e0b);
        return 'WASPADA';
    }

    banner.classList.add('status-aman');
    title.innerText = 'STATUS: AMAN (NORMAL)';
    desc.innerText = 'Kondisi lereng stabil. Seluruh parameter berada di bawah ambang batas Waspada.';
    boxMat.color.setHex(0x0ea5e9);
    return 'AMAN';
}

function updateDashboardUI() {
    if (logHistory.length === 0) {
        document.getElementById('table-log-body').innerHTML = '';
        return;
    }

    const latest   = logHistory[logHistory.length - 1];
    const ax       = sanitizeSensorVal(latest.x, 100);
    const ay       = sanitizeSensorVal(latest.y, 100);
    const az       = sanitizeSensorVal(latest.z, 100);
    const humi     = sanitizeSensorVal(latest.humi, 100);
    const airTemp  = sanitizeSensorVal(latest.airTemp, 100);
    const airHumi  = sanitizeSensorVal(latest.airHumi, 100);
    const pressure = sanitizeSensorVal(latest.pressure, 1200);

    const dx = ax - offsets.x;
    const dy = ay - offsets.y;
    const dz = az - offsets.z;

    // Transformasi Kartesian -> Bola (r, theta, phi) untuk 3D Three.js
    const sph = cartesianToSpherical(dx, dy, dz);

    document.getElementById('val-x').innerText = `${dx.toFixed(2)}`;
    document.getElementById('raw-x').innerText = `${ax.toFixed(2)}`;
    document.getElementById('val-y').innerText = `${dy.toFixed(2)}`;
    document.getElementById('raw-y').innerText = `${ay.toFixed(2)}`;
    document.getElementById('val-z').innerText = `${dz.toFixed(2)}`;
    document.getElementById('raw-z').innerText = `${az.toFixed(2)}`;
    document.getElementById('val-theta').innerText = `${sph.thetaDeg.toFixed(2)}°`;
    document.getElementById('val-phi').innerText = `${sph.phiDeg.toFixed(1)}°`;
    document.getElementById('val-humi').innerText = `${humi.toFixed(0)}%`;
    document.getElementById('val-air-temp').innerText = `${airTemp.toFixed(1)} °C`;
    document.getElementById('val-air-humi').innerText = `${airHumi.toFixed(0)}%`;
    document.getElementById('val-pressure').innerText = `${pressure.toFixed(1)} hPa`;

    // Proyeksikan sudut elevasi bola (theta) ke arah azimut (phi) pada objek 3D
    targetRotX = sph.thetaRad * Math.sin(sph.phiRad);
    targetRotZ = -sph.thetaRad * Math.cos(sph.phiRad);

    const hudActual = document.getElementById('hud-actual-angle');
    if (hudActual) {
        hudActual.innerText = `🟦 Koordinat Bola : r = ${sph.r.toFixed(2)} | θ = ${sph.thetaDeg.toFixed(2)}° | φ = ${sph.phiDeg.toFixed(1)}°`;
    }

    evaluateDisasterStatus(sph.thetaDeg, humi, pressure);
    renderAllCharts();

    const tbody = document.getElementById('table-log-body');
    tbody.innerHTML = [...logHistory].slice(-50).reverse().map(row => {
        const rAx    = sanitizeSensorVal(row.x, 100);
        const rAy    = sanitizeSensorVal(row.y, 100);
        const rAz    = sanitizeSensorVal(row.z, 100);
        const rHumi  = sanitizeSensorVal(row.humi, 100);
        const rTemp  = sanitizeSensorVal(row.airTemp, 100);
        const rAHumi = sanitizeSensorVal(row.airHumi, 100);
        const rPress = sanitizeSensorVal(row.pressure, 1200);
        const rSph   = cartesianToSpherical(rAx - offsets.x, rAy - offsets.y, rAz - offsets.z);

        let st = 'AMAN';
        if (Math.abs(rSph.thetaDeg) >= thresholds.dangerTilt || rHumi >= thresholds.dangerHumi || (rPress > 0 && rPress <= thresholds.dangerPress)) st = 'BAHAYA';
        else if (Math.abs(rSph.thetaDeg) >= thresholds.warnTilt || rHumi >= thresholds.warnHumi || (rPress > 0 && rPress <= thresholds.warnPress)) st = 'WASPADA';

        return `
        <tr>
            <td>${row.timestamp}</td>
            <td>${rAx.toFixed(2)}</td>
            <td>${rAy.toFixed(2)}</td>
            <td>${rAz.toFixed(2)}</td>
            <td>${rHumi}%</td>
            <td>${rTemp.toFixed(1)} °C</td>
            <td>${rAHumi.toFixed(0)}%</td>
            <td>${rPress.toFixed(1)} hPa</td>
            <td><b>${st}</b> (θ: ${rSph.thetaDeg.toFixed(2)}°)</td>
            <td>${row.statusESP || 'ONLINE'}</td>
            <td>${row.statusData || 'VALID'}</td>
        </tr>`;
    }).join('');
}

async function fetchTelemetry() {
    const syncBadge = document.getElementById('sync-status');
    if (!SCRIPT_URL_VIEWER || SCRIPT_URL_VIEWER.includes("MASUKKAN_ID")) {
        if (syncBadge) syncBadge.innerText = 'URL config.js Kosong';
        return;
    }

    try {
        const res = await fetch(`${SCRIPT_URL_VIEWER}?action=read`);
        const data = await res.json();
        
        if (syncBadge) syncBadge.innerText = 'Live Spreadsheet';
        
        if (data.config) {
            offsets = {
                x: Number(data.config.ox) || 0,
                y: Number(data.config.oy) || 0,
                z: Number(data.config.oz) || 0
            };
            thresholds = {
                warnTilt: data.config.wt, dangerTilt: data.config.dt,
                warnHumi: data.config.wh, dangerHumi: data.config.dh,
                warnPress: data.config.wp ?? 1005, dangerPress: data.config.dp ?? 998
            };
            updateThresholdLabels();
        }

        logHistory = data.logs || [];
        updateDashboardUI();
    } catch (error) {
        if (syncBadge) syncBadge.innerText = 'Gagal Sync Cloud';
    }
}

updateThresholdLabels();
fetchTelemetry();
setInterval(fetchTelemetry, INTERVAL_VIEWER);

const btnCsv = document.getElementById('btn-download-csv');
if (btnCsv) {
    btnCsv.addEventListener('click', () => {
        if (logHistory.length === 0) return alert('Belum ada data untuk diunduh.');
        let csv = 'Timeline,Ax,Ay,Az,DeltaX,DeltaY,DeltaZ,Sudut_Bola_Theta,Sudut_Azimut_Phi,Humidity_Tanah,Suhu_Udara,Humidity_Udara,Tekanan_hPa,Keterangan,Status_ESP,Status_Data\n';
        logHistory.forEach(r => {
            const dx = (Number(r.x)||0) - offsets.x;
            const dy = (Number(r.y)||0) - offsets.y;
            const dz = (Number(r.z)||0) - offsets.z;
            const sph = cartesianToSpherical(dx, dy, dz);
            csv += `${r.timestamp},${r.x},${r.y},${r.z},${dx.toFixed(2)},${dy.toFixed(2)},${dz.toFixed(2)},${sph.thetaDeg.toFixed(2)},${sph.phiDeg.toFixed(1)},${r.humi},${r.airTemp},${r.airHumi},${r.pressure},${r.keterangan || 'AMAN'},${r.statusESP || 'ONLINE'},${r.statusData || 'VALID'}\n`;
        });
        const blob = new Blob([csv], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `EWS_Longsor_Public_${new Date().toISOString().slice(0,10)}.csv`;
        a.click();
    });
}
