// ══════════════════════════════════════════════════════════
// dashboard.js — CrabTrack main dashboard logic (used by index.html)
// Previously inline in index.html; moved here so the page is easy to read.
// ══════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════
// CONFIG  — loaded from localStorage
// ══════════════════════════════════════════════════════════
const N = (window.CTFarm && window.CTFarm.count) || 10;   // number of compartments — set in ⚙ Config → Farm setup
// Use the browser's local calendar date (not UTC) for daily records.
const localDateKey = (d=new Date()) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const localTimeKey = (d=new Date()) => `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
const MAX_VALID_WEIGHT_G = 10000;
const freshSessionActive = () => Number(localStorage.getItem('crabtrack_fresh_until')||0) > Date.now();
const validWeight = v => { if(typeof v === 'string' && v.trim() !== '') v = Number(v); return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_VALID_WEIGHT_G; };
const COLORS = ['#00D4AA','#3B82F6','#F59E0B','#A855F7','#EF4444','#06B6D4','#84CC16','#F97316','#EC4899','#8B5CF6'];

const cfg = {
  piApi:    (window.CTPi ? window.CTPi.get() : (localStorage.getItem('pi_api_url') || 'http://crabtrackpi.local:3000')),
  sourceMode: localStorage.getItem('data_source_mode') || 'firebase',
  esp:      localStorage.getItem('esp_url')  || '',
  fbUrl:    localStorage.getItem('fb_url')   || 'https://crabtrack-1e256-default-rtdb.asia-southeast1.firebasedatabase.app',
  fbPath:   localStorage.getItem('fb_path')  || '/crab_monitor',
  apiKey:   localStorage.getItem('api_key')  || '',
  interval: parseInt(localStorage.getItem('esp_int') || '5'),
  calib:    parseFloat(localStorage.getItem('calib')  || '420'),
  target:   (()=>{let t=parseFloat(localStorage.getItem('target')||'300'); if(!(t>0))t=300; if(t>10000){t=t/1000; localStorage.setItem('target',t);} return t;})(),  // grams (a value typed in mg is converted)
};

const thresholds = {
  phMin:   parseFloat(localStorage.getItem('th_phMin')   || '7.0'),
  phMax:   parseFloat(localStorage.getItem('th_phMax')   || '8.5'),
  salMin:  parseFloat(localStorage.getItem('th_salMin')  || '10'),
  salMax:  parseFloat(localStorage.getItem('th_salMax')  || '25'),
  tmpMin:  parseFloat(localStorage.getItem('th_tmpMin')  || '24'),
  tmpMax:  parseFloat(localStorage.getItem('th_tmpMax')  || '30'),
  wtAlert: parseFloat(localStorage.getItem('th_wtAlert') || '100'),
  wtWarn:  parseFloat(localStorage.getItem('th_wtWarn')  || '130'),
  feedWarn:  parseFloat(localStorage.getItem('th_feedWarn')  || '24'),  // hours since fed → reminder
  feedAlert: parseFloat(localStorage.getItem('th_feedAlert') || '48'),  // hours since fed → urgent alert
};

// ══════════════════════════════════════════════════════════
// LIVE DATA  — only populated from real sources
// ══════════════════════════════════════════════════════════
let sensors = { ph: 0, salinity: 0, temperature: 0 };
let sensorHistory = JSON.parse(localStorage.getItem('sensorHistory') || '[]');
let alertLog      = JSON.parse(localStorage.getItem('alertLog')      || '[]');
let compartments  = loadCompartments();
let pollTimer     = null;
let selectedComp  = 0;
let detChart      = null;
let lastFbData    = null;     // timestamp of last successful Firebase read
let fbPollCount   = 0;
let fbFailCount   = 0;
const charts      = {};
const globalChatHistory = [];
const detChatHistory    = [];

// ── Load compartments — fresh if no real data yet ─────────
function loadCompartments() {
  const saved = localStorage.getItem('comps_v2');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return Array.from({length:N}, (_,i) => {
        const base = {id:`C${String(i+1).padStart(2,'0')}`, name:`Mud Crab #${i+1}`, weight:0, initWeight:0, history:[], obsLog:[], feedLog:[], status:'ok'};
        const c = parsed.find(x => x && x.id === base.id) || parsed[i] || {};
        const history = Array.isArray(c.history) ? c.history.filter(h => h && /^\d{4}-\d{2}-\d{2}$/.test(h.date) && validWeight(h.weight)).map(h=>({...h,weight:Number(h.weight)})) : [];
        history.sort((a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||'')));
        return {...base,...c, id:base.id, weight:validWeight(c.weight)?Number(c.weight):0, initWeight:validWeight(c.initWeight)?Number(c.initWeight):0, history, obsLog:Array.isArray(c.obsLog)?c.obsLog:[], feedLog:Array.isArray(c.feedLog)?c.feedLog:[]};
      });
    } catch(e) { console.warn('[CrabTrack] Invalid saved compartment data; recovering defaults',e); }
  }
  // Brand-new: create with weight=0 and initWeight=0 so gains start at 0
  return Array.from({length: N}, (_, i) => ({
    id:         `C${String(i+1).padStart(2,'0')}`,
    name:       `Mud Crab #${i+1}`,
    weight:     0,
    initWeight: 0,       // ← 0 so gain = 0, not negative
    history:    [],
    obsLog:     [],
    feedLog:    [],
    status:     'ok',
  }));
}

function saveComps() { localStorage.setItem('comps_v2', JSON.stringify(compartments)); }

// Upsert one real, validated live weight per compartment per local calendar day.
// Repeated polls update the same day's entry instead of creating duplicate rows.
function recordDailyWeight(c, rawWeight, source, receivedAt=new Date(), recordHistory=false) {
  if (!c || !validWeight(rawWeight)) return false;
  const weight = Number(rawWeight);
  const date = localDateKey(receivedAt), time = localTimeKey(receivedAt);
  c.weight = Number(weight.toFixed(1));
  if (c.initWeight === 0 && c.weight > 0) c.initWeight = c.weight;
  if (recordHistory && !freshSessionActive() && (!Number(localStorage.getItem('crabtrack_session_started_at')||0) || receivedAt.getTime() >= Number(localStorage.getItem('crabtrack_session_started_at')||0))) {
    const existing = c.history.find(h => h && h.date === date && (h.source || '').includes('drain-cycle'));
    if (existing) {
      existing.weight = c.weight; existing.time = time; existing.source = source;
      existing.note = `${source} post-drain`;
    } else {
      c.history.push({date, time, weight:c.weight, note:`${source} post-drain`, source});
    }
    c.history.sort((a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||'')));
  }
  updateStatus(c);
  return true;
}

function recordSensorSnapshot(sourceHasSensorData) {
  if (!sourceHasSensorData || freshSessionActive()) return;
  sensorHistory.push({time:new Date().toISOString(), ph:sensors.ph, sal:sensors.salinity, tmp:sensors.temperature});
  // Keep ~30 days: at most one stored point per minute, 45k points max (was a 200-point cap that made the
  // 7/14/30-day range selector meaningless).
  const prevPt = sensorHistory[sensorHistory.length-2];
  if(prevPt && Date.now()-new Date(prevPt.time).getTime() < 55000) sensorHistory.splice(sensorHistory.length-2,1);
  const cutoffMs = Date.now()-31*86400000;
  while(sensorHistory.length && new Date(sensorHistory[0].time).getTime() < cutoffMs) sensorHistory.shift();
  sensorHistory = sensorHistory.slice(-45000);
  try{ localStorage.setItem('sensorHistory', JSON.stringify(sensorHistory)); }
  catch(e){ sensorHistory = sensorHistory.slice(-Math.floor(sensorHistory.length/2)); try{ localStorage.setItem('sensorHistory', JSON.stringify(sensorHistory)); }catch(_){} } // storage full → drop oldest half
}

// ══════════════════════════════════════════════════════════
// CLOCK
// ══════════════════════════════════════════════════════════
function tick() {
  document.getElementById('topTime').textContent =
    new Date().toLocaleString('en-PH',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})+' PHT';
}
setInterval(tick, 1000); tick();

// ══════════════════════════════════════════════════════════
// SIDEBAR
// ══════════════════════════════════════════════════════════
function renderSidebar() {
  document.getElementById('sbSensors').innerHTML =
    `<div class="sb-sec-label">WATER PARAMETERS</div>` +
    sensorBlock('ph',  'pH LEVEL',    sensors.ph.toFixed(2),       'pH',  ((sensors.ph-6)/3*100).toFixed(0),          'var(--teal)',   '6.0','9.0',
      sensors.ph===0?'warn': sensors.ph>=thresholds.phMin&&sensors.ph<=thresholds.phMax?'ok':'err') +
    sensorBlock('sal', 'SALINITY',    sensors.salinity.toFixed(1),  'mS/cm', (sensors.salinity/35*100).toFixed(0),        'var(--blue)',   '0','35',
      sensors.salinity===0?'warn': sensors.salinity>=thresholds.salMin&&sensors.salinity<=thresholds.salMax?'ok':'err') +
    sensorBlock('tmp', 'TEMPERATURE', sensors.temperature.toFixed(1),'°C', ((sensors.temperature-20)/20*100).toFixed(0),'var(--amber)',  '20°','40°',
      sensors.temperature===0?'warn': sensors.temperature>=thresholds.tmpMin&&sensors.temperature<=thresholds.tmpMax?'ok':'err') +
    (window.ctExtrasSidebarHTML ? ctExtrasSidebarHTML() : '');

  document.getElementById('sbCompList').innerHTML =
    `<div class="sb-sec-label">COMPARTMENTS</div>` +
    compartments.map((c, i) => {
      const dc = c.status==='ok' ? 'var(--teal)' : c.status==='warn' ? 'var(--amber)' : 'var(--red)';
      const isDetail = document.getElementById('pageDetail').classList.contains('active');
      return `<div class="cl-item${isDetail&&i===selectedComp?' active':''}" onclick="showDetail(${i})">
        <span class="cl-dot" style="background:${dc}"></span>
        <span class="cl-name">${c.id}</span>
        <span class="cl-w">${c.weight.toFixed(1)}g</span>
      </div>`;
    }).join('');
}

function sensorBlock(cls, label, val, unit, pct, color, rMin, rMax, status) {
  const alrt = status === 'err';
  return `<div class="sensor-block ${cls}${alrt?' alert-sensor':''}">
    <div class="sb-label">${label}</div>
    <div class="sb-val">${val}<span class="sb-unit">${unit}</span></div>
    <div class="sb-bar"><div class="sb-bar-fill" style="width:${Math.min(100,Math.max(0,pct))}%;background:${color}"></div></div>
    <div class="sb-range"><span>${rMin}</span><span>${rMax}</span></div>
    <span class="sb-badge ${status}">${status==='ok'?'OPTIMAL':status==='warn'?'WAITING':'ALERT'}</span>
  </div>`;
}

// ══════════════════════════════════════════════════════════
// PAGE NAVIGATION
// ══════════════════════════════════════════════════════════
function showPage(name) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.sb-nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('page' + name[0].toUpperCase() + name.slice(1)).classList.add('active');
  const nav = document.getElementById('nav-' + name);
  if (nav) nav.classList.add('active');
  if (name === 'overview')  renderOverview();
  if (name === 'analytics') renderAnalytics();
  if (name === 'feeding')   renderFeedingPage();
  if (name === 'alerts')    renderAlertsPage();
  if (name === 'ai')        renderAIPage();
  if (name === 'reports')   renderReports();
  if (name === 'help' && window.renderHelp) window.renderHelp();
}

// ══════════════════════════════════════════════════════════
// OVERVIEW
// ══════════════════════════════════════════════════════════
// ── Dashboard weight view: captured (post-drain) vs live (Pi/Firebase heartbeat) ──
let weightView = (localStorage.getItem('crabtrack_weight_view') === 'live') ? 'live' : 'captured';
window.weightView = weightView;
function viewWeight(c) {
  if (weightView !== 'live') {
    // Captured view = newest saved scheduled capture (Firebase weight_history), same data as Weight Monitoring.
    const cs = window.CrabCaptured && window.CrabCaptured.get();
    if (cs && cs.loaded) { const w = cs.weights[c.id]; return Number.isFinite(w) ? w : null; }
    return c.weight;
  }
  const st = window.CrabLiveWeights && window.CrabLiveWeights.get();
  const r = st && st.weights && st.weights[c.id];
  return (r && r.online && Number.isFinite(Number(r.weight))) ? Number(r.weight) : null;
}
function setCapDate(d) {
  if (!window.CrabCaptured) return;
  const note = document.getElementById('weightViewNote'); if (note) note.textContent = d ? 'Loading captures for ' + d + '…' : 'Loading latest captures…';
  window.CrabCaptured.setDate(d || '');
}
function setWeightView(v) {
  weightView = (v === 'live') ? 'live' : 'captured';
  window.weightView = weightView;
  try { localStorage.setItem('crabtrack_weight_view', weightView); } catch(_) {}
  if (weightView === 'live' && window.CrabLiveWeights) window.CrabLiveWeights.refresh();
  renderOverview();
}
window.onLiveWeights = () => { if (weightView === 'live') renderOverview(); };
window.onCapturedWeights = () => { if (weightView !== 'live' && document.getElementById('pageOverview')?.classList.contains('active')) renderOverview(); };


function renderOverview() {
  const live = weightView === 'live';
  const shown = compartments.map((c,i) => viewWeight(c));          // number or null (live offline)
  const have  = shown.filter(w => w !== null);
  const cnt   = Math.max(1, have.length);
  const weights = have;
  const gains = compartments.map((c,i) => shown[i] === null ? null : shown[i] - c.initWeight).filter(g => g !== null);
  const avg       = weights.reduce((a,b) => a+b, 0) / cnt;
  const avgGain   = gains.reduce((a,b) => a+b, 0) / cnt;
  const noteEl = document.getElementById('weightViewNote');
  const capSt = window.CrabCaptured && window.CrabCaptured.get();
  if (noteEl) noteEl.textContent = live
    ? `Live: ${have.length}/${N} compartments reporting a fresh heartbeat. Offline compartments show “--”.`
    : (capSt && capSt.loaded
        ? (capSt.pickDate
            ? (capSt.missing
                ? `No saved capture on ${capSt.pickDate}. Pick another date, or press “Latest” to see the newest capture.`
                : `Captured on ${capSt.pickDate}. Compartments with no capture that day show “--”.`)
            : 'Captured: latest saved scheduled capture for each compartment (' + (() => { const d = Object.values(capSt.records).map(r => r.date).sort().pop(); return d || 'none yet'; })() + ').')
        : 'Captured: fixed weight saved after the drain cycle.');
  const dpWrap = document.getElementById('capDateWrap'); if (dpWrap) dpWrap.style.display = live ? 'none' : '';
  const dpEl = document.getElementById('capDatePick');
  if (dpEl) { dpEl.max = localDateKey(); const want = (capSt && capSt.pickDate) || ''; if (dpEl.value !== want) dpEl.value = want; }
  const selEl = document.getElementById('weightViewSel'); if (selEl && selEl.value !== weightView) selEl.value = weightView;
  const alerts    = compartments.filter(c => c.status === 'alert').length;
  const warns     = compartments.filter(c => c.status === 'warn').length;
  const growthRates = compartments.map(c => {
    if (c.history.length < 2) return 0;
    const days = (new Date(c.history[c.history.length-1].date) - new Date(c.history[0].date)) / (1000*86400) || 1;
    return (c.weight - c.initWeight) / days;
  });
  const avgRate = growthRates.reduce((a,b) => a+b, 0) / N;

  document.getElementById('statRow').innerHTML = [
    ['TOTAL WEIGHT','c-teal',   (weights.reduce((a,b)=>a+b,0)/1000).toFixed(2), 'kg',    live ? `Live · ${have.length}/${N} online` : `All ${N} compartments`],
    ['AVG WEIGHT',  'c-blue',   avg.toFixed(1),                                 'g',     'Per compartment'],
    ['LATEST CAPTURE','c-teal', (() => { const l = window.CrabCaptured && window.CrabCaptured.get().latest; return l ? '<span style="font-size:22px;letter-spacing:-.01em">' + l.date + '</span>' : '—'; })(), '', (() => { const l = window.CrabCaptured && window.CrabCaptured.get().latest; return l ? 'at ' + l.time : 'No scheduled capture yet'; })()],
    ['GROWTH RATE', 'c-purple', avgRate.toFixed(2),                             'g/day', 'Average'],
    ['ALERTS',      'c-red',    alerts+warns,                                   '',      `${alerts} alert, ${warns} warn`],
  ].map(([l,c,v,u,s]) =>
    `<div class="stat-card ${c}"><div class="stat-lbl">${l}</div><div class="stat-val">${v}<span class="stat-unit">${u}</span></div><div class="stat-sub">${s}</div></div>`
  ).join('');

  // Per-compartment harvest readiness cards removed from the overview.


  // Comp grid
  document.getElementById('compGrid').innerHTML = compartments.map((c, i) => {
    const w    = shown[i];
    const fp   = w > 0 ? Math.min(95, Math.max(5, (w / cfg.target) * 100)) : 0;
    const gain = (w === null ? 0 : w) - c.initWeight;
    const wc   = c.status==='ok' ? 'tw-ok' : c.status==='warn' ? 'tw-warn' : 'tw-alert';
    const cc   = c.status==='warn' ? ' warn-card' : c.status==='alert' ? ' alert-card' : '';
    const dc   = c.status==='ok' ? 'var(--teal)' : c.status==='warn' ? 'var(--amber)' : 'var(--red)';
    return `<div class="comp-card${cc}${i===selectedComp?' sel-card':''}" onclick="showDetail(${i})">
      <div class="cc-hdr"><span class="cc-id">${c.id}</span><span class="cc-dot" style="background:${dc}"></span></div>
      <div class="tank">
        <div class="tank-water ${wc}" style="height:${fp.toFixed(0)}%"></div>
        <div class="tank-lbl">${w > 0 ? w.toFixed(1)+'g' : '--'}</div>
      </div>
      <div class="cc-name">${c.name}</div>
    </div>`;
  }).join('');

  renderSidebar();
}

// ══════════════════════════════════════════════════════════
// DETAIL
// ══════════════════════════════════════════════════════════
function showDetail(i) {
  selectedComp = i;
  if (compartments[i]) delete capHist[compartments[i].id];   // re-read captures each time a detail page opens
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.getElementById('pageDetail').classList.add('active');
  document.querySelectorAll('.sb-nav-item').forEach(n => n.classList.remove('active'));
  renderDetail();
  renderSidebar();
}

// Detail page reads the saved scheduled captures (Firebase weight_history) so it matches
// the Weight Monitoring table and the Overview. Manual entries are kept alongside them.
const capHist = {};   // comp id -> rows | null (loading) | undefined (not requested)
function detailSeries(c) {
  const manual = c.history.map((h,i) => ({...h, _idx:i}));
  const caps = capHist[c.id];
  if (caps === null) return [];
  if (!caps || !caps.length) return manual;
  return caps.concat(manual.filter(h => !h.source)).sort((a,b) => String(a.date).localeCompare(String(b.date)));
}
function detailCurrentWeight(c) {
  const cs = window.CrabCaptured && window.CrabCaptured.get();
  if (cs && cs.loaded) return Number.isFinite(cs.weights[c.id]) ? cs.weights[c.id] : 0;
  return c.weight;
}
function renderDetail() {
  const c    = compartments[selectedComp];
  if (window.CrabCaptured && capHist[c.id] === undefined) {
    capHist[c.id] = null;
    window.CrabCaptured.history(c.id).then(rows => { capHist[c.id] = rows; })
      .catch(() => { capHist[c.id] = []; })
      .then(() => { if (document.getElementById('pageDetail').classList.contains('active') && compartments[selectedComp].id === c.id) renderDetail(); });
  }
  const ser  = detailSeries(c);
  const curW = detailCurrentWeight(c);
  const initW = ser.length ? ser[0].weight : c.initWeight;
  const gain = curW - initW;
  let rate = 0;
  if (ser.length > 1) {
    const dd = (new Date(ser[ser.length-1].date) - new Date(ser[0].date)) / 86400000;
    if (dd > 0) rate = (ser[ser.length-1].weight - ser[0].weight) / dd;
  }
  const daysToHarvest = rate > 0 ? Math.round((cfg.target - curW) / rate) : null;

  document.getElementById('detTitle').textContent = `${c.id} — ${c.name}`;
  document.getElementById('detSub').textContent   = `Compartment ${selectedComp+1} of ${N} · HX711 Load Cell`;

  document.getElementById('detMetrics').innerHTML = [
    ['CURRENT WEIGHT', curW > 0 ? curW.toFixed(2) : '--', 'g', curW >= cfg.target && curW > 0 ? '✓ Harvest ready' : rate.toFixed(2)+'g/day', 'var(--teal)'],
    ['FIRST CAPTURE',  initW > 0 ? initW.toFixed(2) : '--', 'g', ser.length ? 'Earliest saved record' : 'No records yet', 'var(--text)'],
    ['TOTAL GAIN', (gain>=0?'+':'')+gain.toFixed(2), 'g', ((initW>0?(gain/initW*100).toFixed(1):0))+'% change', gain>=0?'var(--teal)':'var(--red)'],
    ['HARVEST ETA', daysToHarvest!==null?(curW>=cfg.target?'READY':daysToHarvest):'N/A', daysToHarvest&&curW<cfg.target?' days':'', 'Target: '+cfg.target+'g', 'var(--purple)'],
  ].map(([l,v,u,s,col]) =>
    `<div class="met-card"><div class="met-lbl">${l}</div><div class="met-val" style="color:${col}">${v}<span class="met-unit">${u}</span></div><div class="met-sub">${s}</div></div>`
  ).join('');

  renderDetailChart();
  renderWeightLog();
  renderObsLog();
  renderFeedLogDet();

  const now = new Date();
  ['inD','obsD','feedD'].forEach(id => { const el=document.getElementById(id); if(el) el.value=now.toISOString().split('T')[0]; });
  const ti = document.getElementById('inT'); if(ti) ti.value=now.toTimeString().slice(0,5);

  document.getElementById('detAiPrompts').innerHTML = [
    `Why is ${c.id} growing slowly?`,
    `Health check for ${c.id}`,
    `Feed recommendation for ${c.id}`,
    `Is ${c.id} ready to harvest?`,
  ].map(p => `<button class="qp" onclick="askDetAI('${p}')">${p}</button>`).join('');
}

function renderDetailChart() {
  const c   = compartments[selectedComp];
  const ctx = document.getElementById('detChart').getContext('2d');
  if (detChart) detChart.destroy();
  const ser = detailSeries(c);
  if (ser.length === 0) {
    tft_no_data(ctx, capHist[c.id] === null ? 'Loading saved captures…' : 'No saved weight captures yet');
    return;
  }
  detChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: ser.map(h => h.date.slice(5)),
      datasets: [
        { label:'Weight (g)', data:ser.map(h=>h.weight), borderColor:'#00D4AA', backgroundColor:'rgba(0,212,170,.07)', fill:true, tension:.35, pointRadius:3, pointBackgroundColor:'#00D4AA', pointBorderColor:'#0A1628', pointBorderWidth:2, borderWidth:2 },
        { label:'Target', data:ser.map(()=>cfg.target), borderColor:'rgba(168,85,247,.5)', borderDash:[5,5], borderWidth:1, pointRadius:0, fill:false },
      ]
    },
    options: chartOpts('g'),
  });
}

function tft_no_data(ctx, msg) {
  // Draw "no data yet" placeholder
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.fillStyle = 'rgba(74,112,144,0.3)';
  ctx.font = '14px Courier New';
  ctx.textAlign = 'center';
  ctx.fillText(msg || 'No weight data yet', ctx.canvas.width/2, ctx.canvas.height/2);
}

function chartOpts(unit='') {
  return {
    responsive:true, maintainAspectRatio:false,
    plugins:{
      legend:{labels:{color:'#4A7090',font:{size:10,family:'Courier New'},boxWidth:12}},
      tooltip:{backgroundColor:'#0F1E38',borderColor:'rgba(0,212,170,.3)',borderWidth:1,titleColor:'#8BAFC4',bodyColor:'#E8F4F1'},
    },
    scales:{
      x:{ticks:{color:'#8BAFC4',font:{size:10,family:'Courier New'},maxRotation:0,minRotation:0,autoSkip:true,maxTicksLimit:8},grid:{color:'rgba(255,255,255,.06)'}},
      y:{beginAtZero:false,grace:'8%',ticks:{color:'#8BAFC4',font:{size:10,family:'Courier New'},callback:v=>(Number.isFinite(Number(v))?Number(Number(v).toFixed(2)):v)+unit},grid:{color:'rgba(255,255,255,.06)'}},
    },
  };
}

function renderWeightLog() {
  const c = compartments[selectedComp];
  const sorted = [...detailSeries(c)].reverse();
  document.getElementById('weightLog').innerHTML = sorted.map((h,i)=>{
    const prev = sorted[i+1];
    const diff = prev ? h.weight - prev.weight : null;
    return `<tr>
      <td class="td-m">${h.date}</td><td class="td-m">${h.time||'—'}</td>
      <td class="td-m">${h.weight.toFixed(2)}g</td>
      <td>${diff!==null?`<span style="color:${diff>=0?'var(--teal)':'var(--red)'}">${diff>=0?'+':''}${diff.toFixed(1)}g</span>`:'—'}</td>
      <td style="color:var(--text3)">${h.note||''}</td>
      <td>${h._idx!==undefined?`<button onclick="delWeight(${h._idx})" style="background:none;border:none;color:var(--text3);cursor:pointer;font-size:11px">✕</button>`:''}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="6" style="color:var(--text3);text-align:center;padding:16px">No entries yet</td></tr>';
}

function renderObsLog() {
  const c = compartments[selectedComp];
  document.getElementById('obsLog').innerHTML = (c.obsLog||[]).slice().reverse().map((o,i) =>
    `<tr><td class="td-m">${o.date}</td><td style="color:var(--teal)">${o.type}</td><td style="color:var(--text2)">${o.note}</td>
    <td><button onclick="delObs(${c.obsLog.length-1-i})" style="background:none;border:none;color:var(--text3);cursor:pointer;font-size:11px">✕</button></td></tr>`
  ).join('') || '<tr><td colspan="4" style="color:var(--text3);text-align:center;padding:16px">No observations</td></tr>';
}

function renderFeedLogDet() {
  const c = compartments[selectedComp];
  document.getElementById('feedLog').innerHTML = (c.feedLog||[]).slice().reverse().map((f,i) =>
    `<tr><td class="td-m">${f.date}</td><td style="color:var(--amber)">${f.type}</td><td class="td-m">${f.amount}g</td><td style="color:var(--text3)">${f.note||''}</td>
    <td><button onclick="delFeed(${c.feedLog.length-1-i})" style="background:none;border:none;color:var(--text3);cursor:pointer;font-size:11px">✕</button></td></tr>`
  ).join('') || '<tr><td colspan="5" style="color:var(--text3);text-align:center;padding:16px">No feeding records</td></tr>';
}

function prevComp() { selectedComp=(selectedComp-1+N)%N; renderDetail(); renderSidebar(); }
function nextComp() { selectedComp=(selectedComp+1)%N; renderDetail(); renderSidebar(); }

function switchTab(el, id) {
  el.closest('.tabs').querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  document.getElementById(id).classList.add('active');
}

function logWeight() {
  const w = parseFloat(document.getElementById('inW').value);
  const wErr = window.CTValidate ? window.CTValidate.weight(w, document.getElementById('inD').value) : ((!w || isNaN(w)) ? 'Enter a valid weight' : null);
  if (wErr) { showToast(wErr,'warn'); return; }
  const c = compartments[selectedComp];
  const entry = { date:document.getElementById('inD').value, time:document.getElementById('inT').value, weight:w, note:document.getElementById('inN').value, source:'manual' };
  // If no initWeight yet, set it now
  if (c.initWeight === 0) c.initWeight = w;
  c.history.push(entry);
  c.history.sort((a,b) => (a.date+a.time).localeCompare(b.date+b.time));
  c.weight = w; updateStatus(c); saveComps();
  document.getElementById('inW').value=''; document.getElementById('inN').value='';
  renderDetail(); renderSidebar();
  queueSync('weight', {compId:c.id, weight:w, note:entry.note, date:entry.date+'T'+(entry.time||'00:00'), source:'manual'});
  showToast(`Logged ${w}g for ${c.id}`);
}

function logObs() {
  const note = document.getElementById('obsNote').value.trim();
  if (!note) { showToast('Enter a note','warn'); return; }
  if (note.length > 500) { showToast('Note is too long (maximum 500 characters)','warn'); return; }
  const oErr = window.CTValidate ? window.CTValidate.date(document.getElementById('obsD').value) : null;
  if (oErr) { showToast(oErr,'warn'); return; }
  const c = compartments[selectedComp];
  if (!c.obsLog) c.obsLog=[];
  const type = document.getElementById('obsType').value, date = document.getElementById('obsD').value;
  c.obsLog.push({date,type,note});
  saveComps(); document.getElementById('obsNote').value='';
  renderObsLog();
  queueSync('obs', {compId:c.id, type, note, date});
  showToast('Observation logged');
}

function logFeed() {
  const amt = parseFloat(document.getElementById('feedAmt').value);
  const fErr = window.CTValidate ? window.CTValidate.feed(amt, document.getElementById('feedD').value) : ((!amt || isNaN(amt)) ? 'Enter amount' : null);
  if (fErr) { showToast(fErr,'warn'); return; }
  const c = compartments[selectedComp];
  if (!c.feedLog) c.feedLog=[];
  const date=document.getElementById('feedD').value, type=document.getElementById('feedType').value, note=document.getElementById('feedNote').value;
  c.feedLog.push({date,time:new Date().toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'}),type,amount:amt,note});
  saveComps(); document.getElementById('feedAmt').value=''; document.getElementById('feedNote').value='';
  renderFeedLogDet();
  queueSync('feed', {compId:c.id, type, amount:amt, note, date, source:'dashboard'});
  showToast(`Feed logged for ${c.id}`);
}

function delWeight(i) { if (!confirm('Delete this weight entry? This cannot be undone.')) return; compartments[selectedComp].history.splice(i,1); saveComps(); renderDetail(); }
function delObs(i)    { if (!confirm('Delete this observation? This cannot be undone.')) return; compartments[selectedComp].obsLog.splice(i,1);   saveComps(); renderObsLog(); }
function delFeed(i)   { if (!confirm('Delete this feeding record? This cannot be undone.')) return; compartments[selectedComp].feedLog.splice(i,1);  saveComps(); renderFeedLogDet(); }

function updateStatus(c) {
  if (c.weight === 0) { c.status='ok'; return; }
  c.status = c.weight < thresholds.wtAlert ? 'alert' : c.weight < thresholds.wtWarn ? 'warn' : 'ok';
}

// ══════════════════════════════════════════════════════════
// ANALYTICS
// ══════════════════════════════════════════════════════════
let analyticsCaptureCache = { at: 0, promise: null, records: [] };
let analyticsCaptureRequest = 0;
let analyticsVisibleCaptureRecords = [];
let analyticsVisibleCaptureLabels = [];

function analyticsCaptureWeight(raw) {
  const item = raw && typeof raw === 'object' ? raw : {weight_g: raw};
  const value = item.weight_g ?? item.weight ?? item.grams ?? item.value ?? item.weightGrams ?? item.mass_g ?? item.mass;
  const weight = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(weight) || weight < 0 || weight > 10000) return null;
  const captured = item.captured_at ?? item.capturedAt ?? item.timestamp ?? item.created_at ?? item.createdAt ?? item.time_captured ?? item.time ?? '';
  return {weight, captured: String(captured)};
}

async function getAnalyticsCapturedRecords() {
  const now = Date.now();
  if (analyticsCaptureCache.promise && now - analyticsCaptureCache.at < 30000) return analyticsCaptureCache.promise;
  analyticsCaptureCache.at = now;
  analyticsCaptureCache.promise = (async () => {
    const ready = await initFirebaseSDK();
    if (!ready || !firebaseDb) throw new Error('Firebase is not connected or authenticated.');
    const ids = Array.from({length:N}, (_,i)=>`C${String(i+1).padStart(2,'0')}`);
    const snapshots = await Promise.all(ids.map(async comp => {
      const snap = await firebaseDb.ref(`/crab_monitor/weight_history/${comp}`).once('value');
      return {comp, value:snap.val()};
    }));
    const records = [];
    snapshots.forEach(({comp,value}) => {
      if (!value || typeof value !== 'object') return;
      Object.entries(value).forEach(([dateKey, dayValue]) => {
        const date = /^\d{8}$/.test(dateKey) ? `${dateKey.slice(0,4)}-${dateKey.slice(4,6)}-${dateKey.slice(6,8)}` : dateKey;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dayValue == null) return;
        const looksLikeRecord = dayValue && typeof dayValue === 'object' && ['weight_g','weight','grams','value','weightGrams','mass_g','mass'].some(k=>dayValue[k]!==undefined);
        const entries = (looksLikeRecord || typeof dayValue === 'number' || typeof dayValue === 'string') ? [['',dayValue]] : Object.entries(dayValue).filter(([,v])=>v!=null);
        entries.forEach(([key,raw]) => {
          const parsed = analyticsCaptureWeight(raw);
          if (!parsed) return;
          records.push({comp,date,weight:parsed.weight,captured:parsed.captured,key});
        });
      });
    });
    records.sort((a,b)=>a.date.localeCompare(b.date) || a.captured.localeCompare(b.captured) || a.comp.localeCompare(b.comp));
    return records;
  })();
  try { analyticsCaptureCache.records = await analyticsCaptureCache.promise; return analyticsCaptureCache.records; }
  catch (e) { analyticsCaptureCache.promise = null; throw e; }
}

async function renderCapturedWeightAnalytics(labels, todayKey, days) {
  const requestId = ++analyticsCaptureRequest;
  const status = document.getElementById('analyticsWeightStatus');
  if (status) status.textContent = 'Loading saved scheduled captures from Firebase…';
  try {
    const all = await getAnalyticsCapturedRecords();
    if (requestId !== analyticsCaptureRequest) return;
    const from = labels[0], to = labels[labels.length-1];
    const records = all.filter(r=>r.date>=from && r.date<=to && r.date<=todayKey);
    analyticsVisibleCaptureRecords = records; analyticsVisibleCaptureLabels = labels.slice();
    const byComp = Array.from({length:N},(_,i)=>`C${String(i+1).padStart(2,'0')}`);
    const colors = typeof COLORS !== 'undefined' ? COLORS : [];
    const datasets = byComp.map((comp,i)=>{
      const points = records.filter(r=>r.comp===comp);
      const latestByDate = new Map();
      points.forEach(r=>{
        const prev=latestByDate.get(r.date);
        if(!prev || r.captured.localeCompare(prev.captured)>=0) latestByDate.set(r.date,r);
      });
      return {label:comp,data:labels.map(date=>latestByDate.has(date)?latestByDate.get(date).weight:null),borderColor:colors[i]||`hsl(${i*36},75%,55%)`,backgroundColor:'transparent',tension:.2,pointRadius:4,pointHoverRadius:7,spanGaps:false,borderWidth:2.4};
    });
    // Crabs only change by a few grams, so the default view plots each compartment's CHANGE since its
    // first capture in the range (small, single-digit steps) instead of 0–9000 g absolute weights.
    const mode = (document.getElementById('analyticsWeightMode') || {}).value || 'change';
    const wopts = chartOpts('g');
    if (mode === 'change') {
      datasets.forEach(ds => {
        const base = ds.data.find(v => v !== null && v !== undefined);
        ds.data = ds.data.map(v => (v === null || v === undefined || base === undefined) ? null : Number((v - base).toFixed(2)));
      });
      wopts.scales.y.beginAtZero = false; wopts.scales.y.suggestedMin = -2; wopts.scales.y.suggestedMax = 2; wopts.scales.y.grace = '10%';
      wopts.scales.y.ticks.callback = v => { const n = Number(Number(v).toFixed(2)); return (n > 0 ? '+' : '') + n + ' g'; };
      wopts.plugins.tooltip.callbacks = { label: c => `${c.dataset.label}: ${c.parsed.y > 0 ? '+' : ''}${Number(c.parsed.y.toFixed(2))} g since first capture` };
    }
    mkChart('chartAllWeight',{type:'line',data:{labels,datasets},options:wopts});

    const rates=byComp.map(comp=>{
      const points=records.filter(r=>r.comp===comp).sort((a,b)=>a.date.localeCompare(b.date)||a.captured.localeCompare(b.captured));
      if(points.length<2)return null;
      const first=points[0],last=points[points.length-1];
      const elapsed=(Date.parse(last.date+'T12:00:00')-Date.parse(first.date+'T12:00:00'))/86400000;
      if(elapsed<=0)return null;
      return Number(((last.weight-first.weight)/elapsed).toFixed(2));
    });
    const growthOpts=chartOpts(' g/d'); growthOpts.plugins.legend={display:false};
    mkChart('chartGrowth',{type:'bar',data:{labels:byComp,datasets:[{label:'Captured g/day',data:rates,backgroundColor:rates.map(r=>r===null?'rgba(100,116,139,.25)':r>=0?'rgba(0,212,170,.7)':'rgba(239,68,68,.7)'),borderRadius:4}]},options:growthOpts});
    noDataNote('chartGrowth', rates.every(r=>r===null)?'Needs captures on at least two different days in this range.':'');
    noDataNote('chartAllWeight', records.length?'':'No saved weight captures in this date range.');
    renderAnalyticsCompCards(records, byComp); renderAnalyticsFocusChart();
    if(status) status.textContent=`${records.length} saved capture record(s) · ${from} to ${to} · ${mode==='change'?'showing grams gained or lost since each compartment\'s first capture in range':'showing actual captured weight'} · Firebase /crab_monitor/weight_history`;
  } catch(e) {
    if(requestId!==analyticsCaptureRequest)return;
    analyticsVisibleCaptureRecords=[]; analyticsVisibleCaptureLabels=labels.slice();
    renderAnalyticsCompCards([], Array.from({length:N},(_,i)=>`C${String(i+1).padStart(2,'0')}`)); renderAnalyticsFocusChart();
    mkChart('chartAllWeight',{type:'line',data:{labels,datasets:Array.from({length:N},(_,i)=>({label:`C${String(i+1).padStart(2,'0')}`,data:labels.map(()=>null),borderColor:(COLORS||[])[i]||`hsl(${i*36},75%,55%)`,spanGaps:false}))},options:chartOpts('g')});
    mkChart('chartGrowth',{type:'bar',data:{labels:Array.from({length:N},(_,i)=>`C${String(i+1).padStart(2,'0')}`),datasets:[{label:'Captured g/day',data:Array(N).fill(null)}]},options:chartOpts('g/d')});
    if(status) status.textContent='Captured weight unavailable: '+e.message+' No live or demo data was substituted.';
  }
}


function renderAnalyticsCompCards(records, ids) {
  const host=document.getElementById('analyticsCompCards'); if(!host)return;
  const colors=typeof COLORS!=='undefined'?COLORS:[];
  host.innerHTML=ids.map((comp,i)=>{
    const rows=records.filter(r=>r.comp===comp).sort((a,b)=>a.date.localeCompare(b.date)||a.captured.localeCompare(b.captured));
    const latest=rows.length?rows[rows.length-1]:null;
    const color=colors[i]||`hsl(${i*36},75%,55%)`;
    const weight=latest?`${latest.weight.toFixed(1)} g`:'No saved capture';
    const when=latest?`${latest.date}${latest.captured?' · '+latest.captured:''}`:'No record in selected dates';
    return `<button type="button" onclick="document.getElementById('analyticsFocusComp').value='${comp}';renderAnalyticsFocusChart()" style="text-align:left;background:var(--bg3);border:1px solid var(--border);border-left:3px solid ${color};border-radius:8px;padding:10px;color:var(--text);cursor:pointer"><div style="font:11px var(--mono);color:${color};font-weight:bold">${comp}</div><div style="font:700 17px var(--mono);margin:5px 0">${weight}</div><div style="font:10px var(--mono);color:var(--text3)">${when}</div><div style="font-size:10px;color:var(--text2);margin-top:5px">${rows.length} saved capture(s)</div></button>`;
  }).join('');
}

function renderAnalyticsFocusChart() {
  const select=document.getElementById('analyticsFocusComp'); if(!select)return;
  const comp=select.value||'C01';
  const rows=analyticsVisibleCaptureRecords.filter(r=>r.comp===comp).sort((a,b)=>a.date.localeCompare(b.date)||a.captured.localeCompare(b.captured));
  const labels=analyticsVisibleCaptureLabels.length?analyticsVisibleCaptureLabels:[...new Set(rows.map(r=>r.date))];
  const byDate=new Map(); rows.forEach(r=>byDate.set(r.date,r.weight));
  const values=labels.map(d=>byDate.has(d)?byDate.get(d):null);
  const i=Math.max(0,Number(comp.slice(1))-1), colors=typeof COLORS!=='undefined'?COLORS:[];
  const color=colors[i]||`hsl(${i*36},75%,55%)`;
  const status=document.getElementById('analyticsFocusStatus');
  if(status)status.textContent=rows.length?`${rows.length} saved capture(s) · latest ${rows[rows.length-1].weight.toFixed(2)} g on ${rows[rows.length-1].date}`:`${comp}: no saved captures in the selected date range. No live readings are substituted.`;
  mkChart('chartFocusWeight',{type:'line',data:{labels,datasets:[{label:`${comp} captured weight (g)`,data:values,borderColor:color,backgroundColor:color+'22',fill:true,tension:.2,pointRadius:5,pointHoverRadius:8,spanGaps:false,borderWidth:3}]},options:{...chartOpts(' g'),scales:{...chartOpts(' g').scales,y:{...chartOpts(' g').scales.y,beginAtZero:false}}}});
}

// Picking "Last N days" must override any previously filled FROM/TO dates (they used to stick forever).
function analyticsDaysChanged(){
  const f=document.getElementById('analyticsFrom'), t=document.getElementById('analyticsTo');
  if(f) f.value=''; if(t) t.value='';
  renderAnalytics();
}

// Pi history for the selected range (hours), merged with this browser's own readings so charts keep
// their history when the browser storage was cleared or a different device is used.
let piHistoryCache={at:0,hours:0,rows:[]};
async function getPiSensorHistory(hours){
  const base=(cfg.piApi||'').replace(/\/+$/,'');
  if(!base) return [];
  if(Date.now()-piHistoryCache.at<60000 && piHistoryCache.hours>=hours) return piHistoryCache.rows;
  try{
    const r=await fetch(base+'/api/history?hours='+hours,{cache:'no-store',signal:AbortSignal.timeout(6000)});
    if(!r.ok) return [];
    const j=await r.json(); const arr=Array.isArray(j)?j:(j.data||[]);
    const rows=arr.map(x=>({time:x.ts||x.time,ph:x.ph,sal:x.salinity??x.sal,tmp:x.temperature??x.tmp})).filter(x=>x.time);
    piHistoryCache={at:Date.now(),hours,rows}; return rows;
  }catch(e){ return []; }
}

// Bucket points so a month of readings stays readable and fast: ≤1 point/10 min for ≤2 days,
// hourly up to 14 days, 3-hourly beyond. Averages ignore missing/zero sensor values.
function bucketSensorRows(rows, fromKey, toKey){
  const spanDays=Math.max(1,(new Date(toKey+'T12:00:00')-new Date(fromKey+'T12:00:00'))/86400000+1);
  const bucketMs=(spanDays<=2?10:spanDays<=14?60:180)*60000;
  const map=new Map();
  rows.forEach(r=>{
    const t=new Date(r.time).getTime(); if(!Number.isFinite(t)) return;
    const key=Math.floor(t/bucketMs)*bucketMs;
    let b=map.get(key); if(!b){ b={t:key,ph:[],sal:[],tmp:[]}; map.set(key,b); }
    [['ph',r.ph],['sal',r.sal],['tmp',r.tmp]].forEach(([k,v])=>{ const n=Number(v); if(Number.isFinite(n)&&n>0) b[k].push(n); });
  });
  const avg=a=>a.length?Number((a.reduce((x,y)=>x+y,0)/a.length).toFixed(2)):null;
  return [...map.values()].sort((a,b)=>a.t-b.t).map(b=>({t:b.t,ph:avg(b.ph),sal:avg(b.sal),tmp:avg(b.tmp)}));
}
const fmtChartTime=(ms,spanDays)=>{ const d=new Date(ms); const dd=String(d.getDate()).padStart(2,'0'), mo=String(d.getMonth()+1).padStart(2,'0'); const hm=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); return spanDays<=2?hm:`${mo}/${dd} ${hm}`; };

function noDataNote(id,msg){ const el=document.getElementById(id); if(!el) return; let n=el.parentElement.querySelector('.chart-empty'); if(!n){ n=document.createElement('div'); n.className='chart-empty'; n.style.cssText='position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:12px;font:11px var(--mono);color:var(--text3);pointer-events:none'; el.parentElement.appendChild(n);} n.textContent=msg||''; n.style.display=msg?'flex':'none'; }

async function renderSensorAnalytics(fromKey,toKey,requestId){
  const spanDays=Math.max(1,Math.round((new Date(toKey+'T12:00:00')-new Date(fromKey+'T12:00:00'))/86400000)+1);
  const hours=Math.min(24*31,Math.ceil((Date.now()-new Date(fromKey+'T00:00:00').getTime())/3600000)+1);
  const remote=await getPiSensorHistory(hours);
  if(requestId!==sensorChartRequest) return;
  const inRange=r=>{ const k=localDateKey(new Date(r.time)); return k>=fromKey&&k<=toKey; };
  const merged=[...remote,...sensorHistory].filter(r=>r&&r.time&&inRange(r));
  const pts=bucketSensorRows(merged,fromKey,toKey);
  const labels=pts.map(p=>fmtChartTime(p.t,spanDays));
  const line=(label,data,color,extra={})=>({label,data,borderColor:color,backgroundColor:'transparent',tension:.25,pointRadius:pts.length>60?0:2.5,pointHoverRadius:5,borderWidth:1.8,spanGaps:true,...extra});
  const flat=v=>pts.map(()=>v);
  const phOpts=chartOpts('');
  phOpts.scales.y.suggestedMin=Math.min(thresholds.phMin-0.5,6); phOpts.scales.y.suggestedMax=Math.max(thresholds.phMax+0.5,9);
  mkChart('chartPh',{type:'line',data:{labels,datasets:[
    line('pH',pts.map(p=>p.ph),'#00D4AA',{backgroundColor:'rgba(0,212,170,.08)',fill:true}),
    line('Min',flat(thresholds.phMin),'rgba(245,158,11,.55)',{borderDash:[4,4],borderWidth:1,pointRadius:0,spanGaps:true}),
    line('Max',flat(thresholds.phMax),'rgba(239,68,68,.55)',{borderDash:[4,4],borderWidth:1,pointRadius:0,spanGaps:true}),
  ]},options:phOpts});
  const axis=(c,pos)=>({position:pos,ticks:{color:c,font:{size:10,family:'Courier New'}},grid:{color:'rgba(255,255,255,.06)',drawOnChartArea:pos==='left'}});
  const stOpts=chartOpts(''); stOpts.scales={x:stOpts.scales.x,y:axis('#3B82F6','left'),y1:axis('#F59E0B','right')};
  mkChart('chartSalTemp',{type:'line',data:{labels,datasets:[
    line('Salinity (mS/cm)',pts.map(p=>p.sal),'#3B82F6',{yAxisID:'y'}),
    line('Temp (°C)',pts.map(p=>p.tmp),'#F59E0B',{yAxisID:'y1'}),
  ]},options:stOpts});
  const msg=pts.length?'':'No pH / salinity / temperature readings between '+fromKey+' and '+toKey+'. Charts fill in as the sensor node reports.';
  noDataNote('chartPh',msg); noDataNote('chartSalTemp',msg);
}
let sensorChartRequest=0;

function renderAnalytics() {
  const days  = parseInt(document.getElementById('analyticsDays').value);
  const today = new Date();
  const fromVal = document.getElementById('analyticsFrom')?.value;
  const toVal = document.getElementById('analyticsTo')?.value;
  const todayKey=localDateKey(today);
  // Keep an explicitly selected end date (including a future export date).
  // Only the initial/default end date is today; do not silently reset user input.
  const safeTo=toVal || todayKey;
  const safeFrom=fromVal && fromVal<=safeTo ? fromVal : '';
  const endDate = new Date(safeTo+'T12:00:00');
  const startDate = safeFrom ? new Date(safeFrom+'T12:00:00') : new Date(endDate);
  if(!fromVal) startDate.setDate(startDate.getDate()-(days-1));
  const span = Math.max(1,Math.min(366,Math.floor((endDate-startDate)/86400000)+1));
  const labels = Array.from({length:span},(_,i)=>{ const d=new Date(startDate); d.setDate(d.getDate()+i); return localDateKey(d); });
  const fromInput=document.getElementById('analyticsFrom'); const toInput=document.getElementById('analyticsTo');
  if(fromInput && !fromInput.value) fromInput.value=labels[0];
  if(toInput && !toInput.value) toInput.value=todayKey;

  // Weight analytics are sourced exclusively from the persisted scheduled-capture
  // tree. Live sensor values and local compartment history are never substituted.
  renderCapturedWeightAnalytics(labels, todayKey, days);

  renderSensorAnalytics(labels[0],labels[labels.length-1],++sensorChartRequest);

  document.getElementById('harvestTable').innerHTML =
    `<table class="tbl"><thead><tr><th>ID</th><th>CURRENT</th><th>INITIAL</th><th>GAIN</th><th>RATE</th><th>DAYS</th><th>ETA</th></tr></thead><tbody>` +
    compartments.map(c=>{
      const gain=c.weight-c.initWeight;
      const recent=c.history.filter(h=>{const d=new Date(h.date);const cut=new Date();cut.setDate(cut.getDate()-7);return d>=cut;});
      const rate=recent.length>1?(recent[recent.length-1].weight-recent[0].weight)/Math.max(1,recent.length-1):0;
      const rem=rate>0?(cfg.target-c.weight)/rate:null;
      const eta=rem!=null&&rem>0?new Date(Date.now()+rem*86400000).toLocaleDateString('en-PH'):'—';
      const ready=c.weight>=cfg.target&&c.weight>0;
      return `<tr>
        <td class="td-m">${c.id}</td>
        <td class="td-m">${c.weight>0?c.weight.toFixed(1)+'g':'--'}</td>
        <td>${c.initWeight>0?c.initWeight.toFixed(1)+'g':'--'}</td>
        <td style="color:${gain>=0?'var(--teal)':'var(--red)'}">${c.weight>0?(gain>=0?'+':'')+gain.toFixed(1)+'g':'--'}</td>
        <td class="td-m">${rate.toFixed(2)}</td>
        <td style="color:${ready?'var(--teal)':'var(--purple)'}">${ready?'✓ READY':rem!=null&&rem>0?Math.ceil(rem):'—'}</td>
        <td style="color:var(--text3)">${ready?'Now':eta}</td>
      </tr>`;
    }).join('') + '</tbody></table>';
}

function mkChart(id, cfg_) {
  const el = document.getElementById(id);
  if (!el) return;
  // Update in place when the chart already exists: live data arrives every few seconds and
  // destroying/recreating every canvas made the graphs flash and replay their animation.
  const old = charts[id];
  if (old && old.canvas === el && old.config.type === cfg_.type) {
    old.data = cfg_.data; old.options = cfg_.options || {};
    old.update('none');
    return;
  }
  if (old) old.destroy();
  charts[id] = new Chart(el.getContext('2d'), cfg_);
}

// ══════════════════════════════════════════════════════════
// FEEDING PAGE
// ══════════════════════════════════════════════════════════
function getAllFeedingRows() {
  const all=[];
  compartments.forEach(c=>(c.feedLog||[]).forEach((f,index)=>all.push({
    date:f.date||'', time:f.time||'', cid:c.id, name:c.name||'', type:f.type||'',
    amount:Number.isFinite(Number(f.amount))?Number(f.amount):'', note:f.note||'', _index:index
  })));
  return all.sort((a,b)=>(b.date+' '+b.time).localeCompare(a.date+' '+a.time) || a.cid.localeCompare(b.cid));
}
function getFilteredFeedingRows() {
  const from=document.getElementById('feedFilterFrom')?.value||'';
  const to=document.getElementById('feedFilterTo')?.value||'';
  const comp=document.getElementById('feedFilterComp')?.value||'';
  const type=document.getElementById('feedFilterType')?.value||'';
  return getAllFeedingRows().filter(f=>(!from||f.date>=from)&&(!to||f.date<=to)&&(!comp||f.cid===comp)&&(!type||f.type===type));
}
function renderFeedingPage() {
  const today = new Date();
  const DAYS  = ['SUN','MON','TUE','WED','THU','FRI','SAT'];
  document.getElementById('feedWeek').innerHTML = Array.from({length:7},(_,i)=>{
    const d=new Date(today); d.setDate(d.getDate()-(6-i));
    const ds=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
    const n=compartments.filter(c=>(c.feedLog||[]).some(f=>f.date===ds)).length;
    const cls=n===N?'fed':n>0?'partial':i===6?'upcoming':'missed';
    return `<div class="feed-day"><div class="feed-day-lbl">${DAYS[d.getDay()]}</div>
      ${Array.from({length:Math.min(N,10)},(_,j)=>`<div class="feed-dot ${j<n?cls:'upcoming'}"></div>`).join('')}
      <div style="font-size:9px;color:var(--text3);margin-top:4px">${n}/${N}</div>
    </div>`;
  }).join('');
  const localToday=today.getFullYear()+'-'+String(today.getMonth()+1).padStart(2,'0')+'-'+String(today.getDate()).padStart(2,'0');
  const dateInput=document.getElementById('bFeedD'); if(dateInput&&!dateInput.value) dateInput.value=localToday;
  renderFeedingDataSheet();
}
function renderFeedingDataSheet() {
  const all=getFilteredFeedingRows();
  const body=document.getElementById('allFeedLog');
  if(!body)return;
  body.innerHTML=all.map(f=>`<tr><td class="td-m">${escapeFeedCell(f.date)}</td><td class="td-m">${escapeFeedCell(f.time||'—')}</td><td style="color:var(--teal)">${escapeFeedCell(f.cid)}</td><td style="color:var(--amber)">${escapeFeedCell(f.type)}</td><td class="td-m">${f.amount===''?'':Number(f.amount).toLocaleString()} </td><td style="color:var(--text3)">${escapeFeedCell(f.note)}</td></tr>`).join('') || '<tr><td colspan="6" style="color:var(--text3);text-align:center;padding:16px">No feeding records match these filters.</td></tr>';
  const total=all.reduce((sum,f)=>sum+(Number(f.amount)||0),0);
  const summary=document.getElementById('feedSheetSummary');
  if(summary) summary.textContent=`${all.length} record${all.length===1?'':'s'} · ${total.toLocaleString(undefined,{maximumFractionDigits:2})} g total`;
}
function escapeFeedCell(value) {
  return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function clearFeedingFilters() {
  ['feedFilterFrom','feedFilterTo','feedFilterComp','feedFilterType'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  renderFeedingDataSheet();
}
function exportFeedingExcel() {
  const rows=getFilteredFeedingRows();
  if(!rows.length){showToast('No feeding records to export for these filters','warn');return;}
  const data=[['CrabTrack Feeding Data Sheet'],['Exported',new Date().toLocaleString()],['Records',rows.length],['Total feed (g)',rows.reduce((sum,f)=>sum+(Number(f.amount)||0),0)],[],['Date','Time','Compartment','Crab Name','Feed Type','Amount (g)','Note'],...rows.map(f=>[f.date,f.time,f.cid,f.name,f.type,f.amount,f.note])];
  try {
    if(typeof XLSX==='undefined') throw new Error('XLSX library not available');
    const wb=XLSX.utils.book_new();
    const ws=XLSX.utils.aoa_to_sheet(data);
    ws['!cols']=[{wch:14},{wch:12},{wch:14},{wch:22},{wch:18},{wch:14},{wch:40}];
    XLSX.utils.book_append_sheet(wb,ws,'Feeding Data');
    const summary=[['Metric','Value'],['Record count',rows.length],['Total feed (g)',rows.reduce((sum,f)=>sum+(Number(f.amount)||0),0)],['Compartments included',[...new Set(rows.map(f=>f.cid))].join(', ')],['Date from',document.getElementById('feedFilterFrom')?.value||'All'],['Date to',document.getElementById('feedFilterTo')?.value||'All']];
    XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(summary),'Summary');
    XLSX.writeFile(wb,`crabtrack_feeding_${new Date().toISOString().slice(0,10)}.xlsx`);
    showToast('Feeding Excel workbook exported');
  } catch(err) { showToast('Excel export unavailable; exporting CSV instead','warn'); exportFeedingCSV(); }
}
function exportFeedingCSV() {
  const rows=getFilteredFeedingRows();
  if(!rows.length){showToast('No feeding records to export for these filters','warn');return;}
  const esc=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const data=[['Date','Time','Compartment','Crab Name','Feed Type','Amount (g)','Note'],...rows.map(f=>[f.date,f.time,f.cid,f.name,f.type,f.amount,f.note])];
  const blob=new Blob(['\ufeff'+data.map(r=>r.map(esc).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8;'});
  const a=document.createElement('a');const url=URL.createObjectURL(blob);a.href=url;a.download=`crabtrack_feeding_${new Date().toISOString().slice(0,10)}.csv`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);showToast('Feeding CSV exported');
}

function bulkFeed() {
  const amt = parseFloat(document.getElementById('bFeedAmt').value);
  if (!amt || isNaN(amt)) { showToast('Enter amount','warn'); return; }
  const date=document.getElementById('bFeedD').value, type=document.getElementById('bFeedType').value, note=document.getElementById('bFeedNote').value;
  compartments.forEach(c=>{
    if(!c.feedLog) c.feedLog=[];
    c.feedLog.push({date,time:new Date().toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'}),type,amount:amt,note});
    queueSync('feed', {compId:c.id, type, amount:amt, note, date, source:'dashboard-bulk'});
  });
  saveComps(); renderFeedingPage(); showToast(`Logged for all ${N} compartments`);
}

// ══════════════════════════════════════════════════════════
// ALERTS
// ══════════════════════════════════════════════════════════
// Hours since a compartment's most recent feed log entry (null = never fed)
function hoursSinceFed(c){
  if(!c.feedLog || !c.feedLog.length) return null;
  const last = c.feedLog[c.feedLog.length-1];
  const t = new Date(last.date+'T12:00:00'); // feed entries only store a date, assume midday
  if(isNaN(t)) return null;
  return (Date.now()-t.getTime())/3600000;
}

// Example feeding-alert text, exactly what shows up in Active Alerts /
// alert history / browser notifications when a compartment is overdue:
//   "🍤 Feeding Reminder — C04 (Mud Crab #4) hasn't been fed in 26h. Recommended ration: 6g (5% body weight)."
//   "🚨 Feeding Alert — C07 (Mud Crab #7) hasn't been fed in 51h! Feed now to prevent weight loss or stress."
function feedingAlertText(c, hrs, level){
  if(hrs===null) return `🍤 Feeding Reminder — ${c.id} (${c.name}) has no feeding record yet. Log a feeding to start tracking.`;
  const ration = c.weight>0 ? (c.weight*0.05).toFixed(0)+'g (5% body weight)' : 'a normal ration';
  if(level==='alert') return `🚨 Feeding Alert — ${c.id} (${c.name}) hasn't been fed in ${Math.round(hrs)}h! Feed now to prevent weight loss or stress.`;
  return `🍤 Feeding Reminder — ${c.id} (${c.name}) hasn't been fed in ${Math.round(hrs)}h. Recommended ration: ${ration}.`;
}

function checkAlerts() {
  if(freshSessionActive()) return;
  const triggered = [];
  const {ph,salinity:sal,temperature:tmp} = sensors;
  if (ph>0 && (ph<thresholds.phMin||ph>thresholds.phMax))   triggered.push({sensor:'pH',val:ph.toFixed(2),th:`${thresholds.phMin}–${thresholds.phMax}`,level:'alert'});
  if (sal>0 && (sal<thresholds.salMin||sal>thresholds.salMax)) triggered.push({sensor:'Salinity',val:sal.toFixed(1)+' mS/cm',th:`${thresholds.salMin}–${thresholds.salMax} mS/cm`,level:'alert'});
  if (tmp>0 && (tmp<thresholds.tmpMin||tmp>thresholds.tmpMax)) triggered.push({sensor:'Temp',val:tmp.toFixed(1)+'°C',th:`${thresholds.tmpMin}–${thresholds.tmpMax}°C`,level:'warn'});
  if (window.ctExtrasAlerts) ctExtrasAlerts().forEach(a => triggered.push(a));
  compartments.forEach(c=>{
    if(c.weight>0&&c.weight<thresholds.wtAlert) triggered.push({sensor:c.id+' Weight',val:c.weight.toFixed(1)+'g',th:'<'+thresholds.wtAlert+'g',level:'alert'});
    else if(c.weight>0&&c.weight<thresholds.wtWarn) triggered.push({sensor:c.id+' Weight',val:c.weight.toFixed(1)+'g',th:'<'+thresholds.wtWarn+'g',level:'warn'});
    // ── Feeding alert ──
    const hrs = hoursSinceFed(c);
    if(hrs!==null && hrs>=thresholds.feedAlert) triggered.push({sensor:c.id+' Feeding',val:Math.round(hrs)+'h since fed',th:'<'+thresholds.feedAlert+'h',level:'alert',msg:feedingAlertText(c,hrs,'alert')});
    else if(hrs!==null && hrs>=thresholds.feedWarn) triggered.push({sensor:c.id+' Feeding',val:Math.round(hrs)+'h since fed',th:'<'+thresholds.feedWarn+'h',level:'warn',msg:feedingAlertText(c,hrs,'warn')});
  });
  document.getElementById('bellDot').className='bell-dot'+(triggered.length?' show':'');
  if(triggered.some(a=>!/ Feeding$/.test(a.sensor))&&document.getElementById('soundAlerts')?.checked){
    try{const ac=new AudioContext();const o=ac.createOscillator();const g=ac.createGain();o.connect(g);g.connect(ac.destination);o.frequency.value=880;g.gain.setValueAtTime(.2,ac.currentTime);g.gain.exponentialRampToValueAtTime(.001,ac.currentTime+.3);o.start();o.stop(ac.currentTime+.3);}catch(e){}
  }
  notifyNewAlerts(triggered);
  const now=new Date().toLocaleString('en-PH');
  triggered.forEach(a=>{alertLog.unshift({...a,time:now});});
  alertLog=alertLog.slice(0,50);
  localStorage.setItem('alertLog',JSON.stringify(alertLog));
  return triggered;
}

// ── Browser notifications — fires once per newly-triggered alert (not every poll) ──
let notifiedKeys = new Set();
function notifyNewAlerts(triggered){
  const keys = new Set(triggered.map(a=>a.sensor+'|'+a.level));
  const isNew = k => !notifiedKeys.has(k);
  if('Notification' in window && localStorage.getItem('browser_notifs')==='on' && Notification.permission==='granted'){
    triggered.forEach(a=>{
      const k=a.sensor+'|'+a.level;
      if(isNew(k)){
        try{
          new Notification(a.level==='alert' ? '🚨 CrabTrack Alert' : '⏰ CrabTrack Reminder', {
            body: a.msg || `${a.sensor}: ${a.val} (limit ${a.th})`,
            tag: k, // replaces any previous notification for the same alert instead of stacking
          });
        }catch(e){}
      }
    });
  }
  notifiedKeys = keys; // reset so alerts that clear can re-notify if they trigger again later
}

async function enableBrowserNotifs(checkbox){
  if(!('Notification' in window)){ showToast('Browser notifications not supported here','warn'); checkbox.checked=false; return; }
  if(checkbox.checked){
    const perm = await Notification.requestPermission();
    if(perm!=='granted'){ showToast('Notifications blocked in browser settings','warn'); checkbox.checked=false; localStorage.setItem('browser_notifs','off'); return; }
    localStorage.setItem('browser_notifs','on');
    showToast('Browser notifications enabled');
    new Notification('🦀 CrabTrack', {body:'Notifications are on — you\'ll be alerted here for water, weight and feeding alerts.'});
  } else {
    localStorage.setItem('browser_notifs','off');
    showToast('Browser notifications disabled');
  }
}

function renderAlertsPage() {
  const active=checkAlerts();
  document.getElementById('activeAlerts').innerHTML=active.length?active.map(a=>`
    <div class="alert-item ${a.level}-alert">
      <div class="ai-icon" style="background:${a.level==='alert'?'var(--red-dim)':'var(--amber-dim)'}">${a.level==='alert'?'🚨':'⚠️'}</div>
      <div><div class="ai-title">${a.sensor}</div><div class="ai-sub">${a.msg ? a.msg : `Value: ${a.val} | Limit: ${a.th}`}</div></div>
      <div class="ai-time">${new Date().toLocaleTimeString()}</div>
    </div>`).join(''):'<div style="color:var(--teal);font-size:12px;padding:16px;text-align:center">✓ All parameters within thresholds</div>';
  ['thPhMin','thPhMax','thSalMin','thSalMax','thTmpMin','thTmpMax','thWtAlert','thWtWarn','thFeedWarn','thFeedAlert'].forEach((id,i)=>{
    const el=document.getElementById(id);
    if(el) el.value=[thresholds.phMin,thresholds.phMax,thresholds.salMin,thresholds.salMax,thresholds.tmpMin,thresholds.tmpMax,thresholds.wtAlert,thresholds.wtWarn,thresholds.feedWarn,thresholds.feedAlert][i];
  });
  const notifCb = document.getElementById('browserNotifs');
  if(notifCb) notifCb.checked = localStorage.getItem('browser_notifs')==='on' && Notification.permission==='granted';
  document.getElementById('alertHistory').innerHTML=alertLog.slice(0,20).map(a=>
    `<tr><td class="td-m" style="font-size:10px">${a.time}</td><td>${a.sensor}</td><td class="td-m">${a.val}</td><td style="color:var(--text3)">${a.th}</td>
    <td><span style="font-size:9px;padding:2px 6px;border-radius:8px;background:${a.level==='alert'?'var(--red-dim)':'var(--amber-dim)'};color:${a.level==='alert'?'var(--red)':'var(--amber)'}">${a.level.toUpperCase()}</span></td></tr>`
  ).join('')||'<tr><td colspan="5" style="color:var(--text3);text-align:center;padding:16px">No alerts yet</td></tr>';
}

async function saveThresholds(){
  const map={phMin:'thPhMin',phMax:'thPhMax',salMin:'thSalMin',salMax:'thSalMax',tmpMin:'thTmpMin',tmpMax:'thTmpMax',wtAlert:'thWtAlert',wtWarn:'thWtWarn',feedWarn:'thFeedWarn',feedAlert:'thFeedAlert'};
  const next={};
  for(const [key,id] of Object.entries(map)){
    const el=document.getElementById(id);
    if(!el) continue;
    const value=Number(el.value);
    if(el.value.trim()==='' || !Number.isFinite(value)){
      el.focus(); showToast('Please enter a valid number for every threshold','warn'); return;
    }
    next[key]=value;
  }
  if(next.phMin>=next.phMax || next.salMin>=next.salMax || next.tmpMin>=next.tmpMax || next.wtAlert>=next.wtWarn || next.feedWarn>=next.feedAlert){
    showToast('Check limits: each minimum/alert value must be lower than its maximum/warning value','warn'); return;
  }
  Object.entries(next).forEach(([key,value])=>{
    thresholds[key]=value;
    localStorage.setItem('th_'+key,String(value));
  });
  // Persist the whole configuration as well, so reloads can restore one consistent set.
  localStorage.setItem('crabtrack_thresholds',JSON.stringify(next));
  // Share the Alerts-page salinity limits with the solenoid ESP32 controller.
  // Other thresholds remain local to the dashboard; only salinity is a hardware control limit.
  try {
    if(await initFirebaseSDK()) {
      await firebaseDb.ref('/solenoid_control/salinity').update({
        minEc: next.salMin, maxEc: next.salMax,
        thresholdsUpdatedAt: firebase.database.ServerValue.TIMESTAMP
      });
      showToast('Thresholds saved; salinity limits synced to solenoid controller');
    } else {
      showToast('Thresholds saved locally; Firebase unavailable so salinity controller was not updated','warn');
    }
  } catch(e) {
    console.warn('[CrabTrack] Salinity threshold sync failed:',e);
    showToast('Thresholds saved locally, but salinity limits did not sync to Firebase','warn');
  }
  compartments.forEach(c=>updateStatus(c));
  saveComps();
  // Refresh active alerts immediately using the newly saved limits.
  const active=checkAlerts();
  const activeEl=document.getElementById('activeAlerts');
  if(activeEl) activeEl.innerHTML=active.length?active.map(a=>`<div class="alert-item ${a.level}-alert"><div class="ai-icon">${a.level==='alert'?'🚨':'⚠️'}</div><div><div class="ai-title">${a.sensor}</div><div class="ai-sub">${a.msg || `Value: ${a.val} | Limit: ${a.th}`}</div></div><div class="ai-time">${new Date().toLocaleTimeString()}</div></div>`).join(''):'<div style="color:var(--teal);font-size:12px;padding:16px;text-align:center">✓ All parameters within thresholds</div>';
  // Toast is emitted above after attempting the Firebase sync.
}

// ══════════════════════════════════════════════════════════
// AI ASSISTANT
// ══════════════════════════════════════════════════════════
function renderAIPage(){
  document.getElementById('globalAiPrompts').innerHTML=[
    'Overall system health check','Which crab is growing fastest?',
    'Which crab needs attention?','Optimal feeding schedule',
    'Water quality analysis','Harvest readiness report',
  ].map(p=>`<button class="qp" onclick="askGlobalAI('${p}')">${p}</button>`).join('');
  if(!document.getElementById('globalAiChat').innerHTML)
    appendMsg('globalAiChat','ai',"Hello! I'm your AI crab health assistant. I have access to all your sensor readings. Ask me anything!");
}

function buildSystemContext(){
  const gains=compartments.map(c=>c.weight-c.initWeight);
  const rates=compartments.map(c=>{
    const r=c.history.filter(h=>{const d=new Date(h.date);const cut=new Date();cut.setDate(cut.getDate()-7);return d>=cut;});
    return r.length>1?((r[r.length-1].weight-r[0].weight)/Math.max(1,r.length-1)).toFixed(2):0;
  });
  return `You are an expert AI for a mud crab fattening system in the Philippines. Give practical advice.
SENSORS: pH=${sensors.ph.toFixed(2)} (opt 7.5–8.5), Salinity=${sensors.salinity.toFixed(1)}mS/cm (opt 10–25), Temp=${sensors.temperature.toFixed(1)}°C (opt 25–30)
COMPARTMENTS (target ${cfg.target}g):
${compartments.map((c,i)=>`${c.id}: ${c.weight.toFixed(1)}g current, ${c.initWeight.toFixed(1)}g initial, +${gains[i].toFixed(1)}g gain, ${rates[i]}g/day, ${c.status}`).join('\n')}
Note: if weights show 0.0g, the ESP32 has not yet connected or Firebase is not configured.`;
}

async function callClaude(system, messages){
  if(!cfg.apiKey) return '⚠️ No API key — go to ⚙ Config and enter your Anthropic API key.';
  try{
    const res=await fetch('https://api.anthropic.com/v1/messages',{
      method:'POST',
      headers:{'Content-Type':'application/json','x-api-key':cfg.apiKey,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
      body:JSON.stringify({model:'claude-sonnet-4-6',max_tokens:800,system,messages}),
    });
    const data=await res.json();
    if(data.error) return '⚠️ '+data.error.message;
    return data.content[0].text;
  }catch(e){return '⚠️ Connection error: '+e.message;}
}

async function sendGlobalAI(){
  const inp=document.getElementById('globalAiInput');
  const text=inp.value.trim();if(!text)return;
  inp.value='';
  appendMsg('globalAiChat','user',text);
  globalChatHistory.push({role:'user',content:text});
  const t=appendMsg('globalAiChat','ai','Analyzing…',true);
  const reply=await callClaude(buildSystemContext(),globalChatHistory);
  t.remove();appendMsg('globalAiChat','ai',reply);
  globalChatHistory.push({role:'assistant',content:reply});
}
async function askGlobalAI(p){document.getElementById('globalAiInput').value=p;await sendGlobalAI();}

async function sendDetAI(){
  const inp=document.getElementById('detAiInput');
  const text=inp.value.trim();if(!text)return;
  inp.value='';
  const c=compartments[selectedComp];
  appendMsg('detAiChat','user',text);
  detChatHistory.push({role:'user',content:text});
  const t=appendMsg('detAiChat','ai','Analyzing '+c.id+'…',true);
  const ctx=buildSystemContext()+`\nFOCUS: ${c.id} - recent: ${c.history.slice(-7).map(h=>h.date.slice(5)+':'+h.weight+'g').join(', ')||'no data'}`;
  const reply=await callClaude(ctx,detChatHistory);
  t.remove();appendMsg('detAiChat','ai',reply);
  detChatHistory.push({role:'assistant',content:reply});
}
async function askDetAI(p){document.getElementById('detAiInput').value=p;await sendDetAI();}

function appendMsg(cid,role,text,typing=false){
  const el=document.getElementById(cid);
  const div=document.createElement('div');
  div.className='msg '+role+(typing?' typing':'');
  if(role==='ai'){
    const label=document.createElement('div'); label.className='msg-lbl'; label.textContent='CARL AI';
    const content=document.createElement('div'); content.style.whiteSpace='pre-wrap'; content.textContent=String(text ?? '');
    div.append(label,content);
  } else div.textContent=String(text ?? '');
  el.appendChild(div);el.scrollTop=el.scrollHeight;
  return div;
}

// ══════════════════════════════════════════════════════════
// REPORTS
// ══════════════════════════════════════════════════════════
function renderReports(){
  const today=new Date().toLocaleDateString('en-PH',{year:'numeric',month:'long',day:'numeric'});
  const weights=compartments.map(c=>c.weight);
  const gains=compartments.map(c=>c.weight-c.initWeight);
  const ready=compartments.filter(c=>c.weight>=cfg.target&&c.weight>0).length;
  document.getElementById('reportContent').innerHTML=`
  <div class="panel"><div class="panel-title">SYSTEM SUMMARY — ${today}</div>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px">
      ${[['Total Compartments','10'],['Ready to Harvest',ready+' crabs'],['Avg Weight',(weights.reduce((a,b)=>a+b,0)/N).toFixed(1)+'g'],
         ['Total Biomass',(weights.reduce((a,b)=>a+b,0)/1000).toFixed(2)+'kg'],['Avg Gain',(gains.reduce((a,b)=>a+b,0)/N).toFixed(1)+'g'],
         ['pH / Sal / Temp',sensors.ph.toFixed(1)+' / '+sensors.salinity.toFixed(1)+'mS/cm / '+sensors.temperature.toFixed(1)+'°C']
      ].map(([l,v])=>`<div style="background:var(--bg3);border:1px solid var(--border);border-radius:var(--rs);padding:10px"><div style="font-size:9px;color:var(--text3)">${l}</div><div style="font-size:16px;font-weight:bold;margin-top:4px">${v}</div></div>`).join('')}
    </div>
  </div>
  <div class="panel"><div class="panel-title">COMPARTMENT STATUS</div>
    <table class="tbl"><thead><tr><th>ID</th><th>NAME</th><th>CURRENT</th><th>INITIAL</th><th>GAIN</th><th>STATUS</th><th>HARVEST</th></tr></thead><tbody>
    ${compartments.map(c=>{
      const gain=c.weight-c.initWeight;
      const rate=c.history.length>2?(c.weight-c.history[Math.max(0,c.history.length-8)].weight)/Math.min(7,c.history.length-1):0;
      const rem=rate>0?Math.ceil((cfg.target-c.weight)/rate):null;
      return `<tr><td class="td-m">${c.id}</td><td>${c.name}</td>
        <td class="td-m">${c.weight>0?c.weight.toFixed(1)+'g':'--'}</td>
        <td>${c.initWeight>0?c.initWeight.toFixed(1)+'g':'--'}</td>
        <td style="color:${gain>=0?'var(--teal)':'var(--red)'}">${c.weight>0?(gain>=0?'+':'')+gain.toFixed(1)+'g':'--'}</td>
        <td><span style="font-size:9px;padding:2px 6px;border-radius:8px;background:${c.status==='ok'?'var(--teal-dim)':c.status==='warn'?'var(--amber-dim)':'var(--red-dim)'};color:${c.status==='ok'?'var(--teal)':c.status==='warn'?'var(--amber)':'var(--red)'}">${c.status.toUpperCase()}</span></td>
        <td style="color:var(--purple)">${c.weight>=cfg.target&&c.weight>0?'✓ READY':rem?rem+' days':'—'}</td></tr>`;
    }).join('')}
    </tbody></table>
  </div>`;
}

// ══════════════════════════════════════════════════════════
// RASPBERRY PI API POLLING  — primary source, works fully offline
// (i.e. with no internet — only the local Wi-Fi network the Pi is on)
// ══════════════════════════════════════════════════════════
// Daily growth history is captured from the Pi's completed drain/weigh cycle,
// not from every live polling update. The Pi logs weight_taken_C01...C10 steps.
async function syncPostDrainWeights(){
  const base = (cfg.piApi || '').replace(/\/+$/, '');
  if(!base || freshSessionActive()) return;
  try {
    const res = await fetch(base + '/api/drain-cycle/log?limit=100', {cache:'no-store', signal:AbortSignal.timeout(4000)});
    if(!res.ok) return;
    const rows = await res.json();
    if(!Array.isArray(rows)) return;
    const seenKey = 'crabtrack_last_drain_weight_log_id';
    let lastId = Number(localStorage.getItem(seenKey) || 0);
    const ordered = rows.filter(r => Number(r.id) > lastId).sort((a,b)=>Number(a.id)-Number(b.id));
    let maxId = lastId;
    for(const row of ordered){
      const m = /^weight_taken_(C\d{2})$/.exec(String(row.step || ''));
      if(!m) { maxId = Math.max(maxId, Number(row.id)||0); continue; }
      const idx = Number(m[1].slice(1))-1;
      const weight = Number(row.detail);
      if(idx < 0 || idx >= N || !validWeight(weight)) { maxId = Math.max(maxId, Number(row.id)||0); continue; }
      const stamp = row.ts ? new Date(row.ts) : null;
      const sessionStart = Number(localStorage.getItem('crabtrack_session_started_at') || 0);
      // Never import a pre-reset cycle into the new growth history. If a row has no
      // timestamp after a reset, skip it conservatively rather than resurrect old data.
      const isAfterSession = !sessionStart || (stamp && !Number.isNaN(stamp.getTime()) && stamp.getTime() >= sessionStart);
      if(isAfterSession){
        const recordedAt = stamp && !Number.isNaN(stamp.getTime()) ? stamp : new Date();
        recordDailyWeight(compartments[idx], weight, 'drain-cycle', recordedAt, true);
      }
      maxId = Math.max(maxId, Number(row.id)||0);
    }
    if(maxId > lastId) localStorage.setItem(seenKey, String(maxId));
    if(ordered.length){ saveComps(); const active=document.querySelector('.page.active')?.id; if(active==='pageOverview') renderOverview(); if(active==='pageAnalytics') renderAnalytics(); }
  } catch(e) { /* Pi drain log may be unavailable while offline; retry next poll. */ }
}

async function fetchPiAPI(){
  const base = (cfg.piApi || '').replace(/\/+$/, '');
  if(!base) { if(!cfg.fbUrl && !cfg.esp) setConnBadge('offline'); return; }
  try {
    const res = await fetch(base + '/api/data', {cache:'no-store', signal:AbortSignal.timeout(5000)});
    if(!res.ok) throw new Error('HTTP '+res.status);
    const data = await res.json();
    if(!data || typeof data !== 'object') throw new Error('Invalid API response');
    ingestData(data, 'raspberry-pi');
    await syncPostDrainWeights();
    lastFbData = new Date();
    setConnBadge('online');
    updateFbStatus('✅ Connected to Raspberry Pi — data received', true);
    // Pi is reachable, so its /api endpoints almost certainly are too —
    // flush anything logged while we were offline.
    syncOfflineQueue();
    return true;
  } catch(e) {
    // Pi unreachable: keep showing the last cached reading (already in
    // localStorage/compartments) instead of blanking the dashboard, and
    // let the sync queue keep collecting new entries until it's back.
    setConnBadge('offline');
    updateFbStatus('Pi API error: '+e.message, false);
    console.warn('[CrabTrack] Pi API unreachable — running offline on cached data:', e.message);
  }
}

// ══════════════════════════════════════════════════════════
// OFFLINE SYNC QUEUE
// ══════════════════════════════════════════════════════════
// The dashboard is offline-first: every log action already saves straight
// to localStorage (via saveComps) so nothing is ever lost or blocked by a
// missing connection. This queue is the extra step that pushes those same
// entries into the Raspberry Pi's SQLite database once it's reachable, so
// the Pi keeps a durable record even if this browser tab is later closed.
let syncQueue = JSON.parse(localStorage.getItem('syncQueue') || '[]');

function queueSync(type, payload){
  syncQueue.push({ id: Date.now()+'_'+Math.random().toString(36).slice(2), type, payload, queuedAt: new Date().toISOString() });
  localStorage.setItem('syncQueue', JSON.stringify(syncQueue));
  updateSyncBadge();
  // Try immediately — if the Pi is online this clears right away, if not
  // it just stays queued until the next successful poll or reconnect.
  syncOfflineQueue();
}

async function syncOfflineQueue(manual){
  if(!syncQueue.length){ if(manual) showToast('Nothing to sync'); updateSyncBadge(); return; }
  const base = (cfg.piApi || '').replace(/\/+$/, '');
  if(!base){ if(manual) showToast('Set a Raspberry Pi API URL in ⚙ Config first','warn'); return; }
  const endpoint = { feed:'/api/feed', weight:'/api/weight', obs:'/api/obs' };
  const remaining = [];
  for(const item of syncQueue){
    try{
      const res = await fetch(base + (endpoint[item.type]||'/api/feed'), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body: JSON.stringify(item.payload), signal: AbortSignal.timeout(5000)
      });
      if(!res.ok) throw new Error('HTTP '+res.status);
      // synced — drop it from the queue
    }catch(e){
      remaining.push(item); // Pi still unreachable (or rejected it) — keep for next try
    }
  }
  const synced = syncQueue.length - remaining.length;
  syncQueue = remaining;
  localStorage.setItem('syncQueue', JSON.stringify(syncQueue));
  updateSyncBadge();
  if(manual) showToast(synced ? `Synced ${synced} item(s) to Raspberry Pi` : 'Raspberry Pi unreachable — still queued', synced?'ok':'warn');
}

function updateSyncBadge(){
  const b = document.getElementById('syncBadge');
  if(!b) return;
  if(syncQueue.length){ b.style.display=''; b.textContent = `⇅ ${syncQueue.length} PENDING`; }
  else b.style.display='none';
}

// ══════════════════════════════════════════════════════════
// FIREBASE POLLING  — THIS IS THE FIX
// ══════════════════════════════════════════════════════════
let firebaseAppReady = false;
let firebaseDb = null;
let firebaseAuthReady = false;
let salinityThresholdListener = null;

function bindSalinityThresholdSync(){
  if(!firebaseDb || salinityThresholdListener) return;
  salinityThresholdListener = firebaseDb.ref('/solenoid_control/salinity').on('value', snap => {
    const d = snap.val(); if(!d) return;
    const min = Number(d.minEc), max = Number(d.maxEc);
    if(Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max <= 1000 && min < max){
      thresholds.salMin = min; thresholds.salMax = max;
      localStorage.setItem('th_salMin', String(min)); localStorage.setItem('th_salMax', String(max));
      localStorage.setItem('crabtrack_salinity_limits', JSON.stringify({minEc:min,maxEc:max}));
      const a=document.getElementById('thSalMin'), b=document.getElementById('thSalMax');
      if(a) a.value=min; if(b) b.value=max;
      if(document.getElementById('pageAlerts')?.classList.contains('active')) renderAlertsPage();
    }
  }, err => console.warn('[CrabTrack] Could not sync salinity thresholds:', err.message));
}

async function initFirebaseSDK(){
  if(firebaseAppReady && firebaseAuthReady) return true;
  if(!cfg.fbUrl) return false;
  try{
    if(!firebaseAppReady){
      const firebaseConfig = {
        apiKey: cfg.apiKey || 'AIzaSyBBwmx81dJMxA8EBFDAGCiAwRbKjpebp5w',
        databaseURL: cfg.fbUrl.replace(/\/+$/, ''),
        projectId: 'crabtrack-1e256'
      };
      if(!firebase.apps.length) firebase.initializeApp(firebaseConfig);
      firebaseDb = firebase.database();
      firebaseAppReady = true;
    }
    if(!firebaseAuthReady){
      // Keep the signed-in dashboard user; only fall back to anonymous when nobody is signed in
      // (e.g. the user signed in through the Pi while offline).
      if(!firebase.auth().currentUser) await firebase.auth().signInAnonymously();
      firebaseAuthReady = true;
      bindSalinityThresholdSync();
      console.log('[Firebase] auth OK', firebase.auth().currentUser && (firebase.auth().currentUser.isAnonymous?'anonymous':'signed-in user'));
    }
    return true;
  }catch(e){
    firebaseAuthReady = false;
    console.error('[Firebase] SDK init/auth error:', e);
    updateFbStatus('Firebase auth error: '+e.message, false);
    return false;
  }
}

async function fetchFirebase(){
  if(!cfg.fbUrl) return;
  try{
    const ready = await initFirebaseSDK();
    if(!ready) throw new Error('Firebase SDK not ready');

    const rootRef = firebaseDb.ref('/crab_monitor');
    const snap = await rootRef.once('value');
    const raw = snap.val();

    if(!raw || typeof raw !== 'object'){
      setConnBadge('empty');
      updateFbStatus('Waiting for /crab_monitor data...', false);
      return;
    }

    if(window.ctExtrasIngest) ctExtrasIngest(raw, ...Object.values(raw).filter(v => v && typeof v === 'object' && !Array.isArray(v)));
    const node1 = raw.node1 || null;
    const node2 = raw.node2 || null;
    const weights = raw.weights || {};

    // pH
    if(node1){
      if(typeof node1.ph === 'number') sensors.ph = node1.ph;
      else if(typeof node1.pH === 'number') sensors.ph = node1.pH;
    }

    // EC / temperature
    if(node2){
      if(typeof node2.ec === 'number') sensors.salinity = node2.ec;
      else if(typeof node2.EC === 'number') sensors.salinity = node2.EC;
      if(typeof node2.temperature === 'number') sensors.temperature = node2.temperature;
      else if(typeof node2.Temp === 'number') sensors.temperature = node2.Temp;
    }

    // NEW WEIGHT FORMAT: /crab_monitor/weights/C01 ... C10
    Object.keys(weights).forEach(id=>{
      const m = /^C(\d{2})$/.exec(id);
      if(!m) return;
      const i = parseInt(m[1],10)-1;
      const item = weights[id];
      let w = item && typeof item === 'object'
        ? (item.weight ?? item.value ?? item.weight_g ?? item.weightGrams ?? item.grams ?? item.mass_g ?? item.mass)
        : item;
      if (typeof w === 'string' && w.trim() !== '') w = Number(w);
      if(i < 0 || i >= N || !validWeight(w)) return;
      recordDailyWeight(compartments[i], w, 'firebase');
    });
    // Compatibility with the older website's /crab_monitor/node3/weights array.
    const legacyWeights = raw.node3 && Array.isArray(raw.node3.weights) ? raw.node3.weights : null;
    if (legacyWeights) {
      legacyWeights.slice(0, N).forEach((value, i) => {
        if (validWeight(value) && !(weights && weights[`C${String(i+1).padStart(2,'0')}`] != null)) {
          recordDailyWeight(compartments[i], value, 'firebase');
        }
      });
    }

    saveComps();
    recordSensorSnapshot(!!((node1 && (node1.ph !== undefined || node1.pH !== undefined)) || (node2 && (node2.ec !== undefined || node2.EC !== undefined || node2.temperature !== undefined || node2.Temp !== undefined))));

    lastFbData = new Date();
    setConnBadge('online');
    document.getElementById('fbBadge').style.display='';

    const c01 = weights.C01 && typeof weights.C01 === 'object' ? weights.C01.weight : null;
    const c01Text = (typeof c01 === 'number' || (typeof c01 === 'string' && !isNaN(parseFloat(c01))))
      ? ` C01:${parseFloat(c01).toFixed(1)}g` : ' C01:--';
    updateFbStatus(`✓ Firebase connected | pH:${sensors.ph.toFixed(2)} EC:${sensors.salinity.toFixed(1)} Temp:${sensors.temperature.toFixed(1)}${c01Text}`, true);

    const active = document.querySelector('.page.active')?.id;
    if(active === 'pageOverview') renderOverview();
    if(active === 'pageAnalytics') renderAnalytics();
    renderSidebar();
    checkAlerts();

  }catch(e){
    setConnBadge('offline');
    updateFbStatus('Firebase error: '+e.message, false);
    console.error('Firebase error:', e);
  }
}
async function fetchESP32(){
  if(!cfg.esp) return;
  try{
    const res=await fetch(cfg.esp,{signal:AbortSignal.timeout(4000)});
    if(!res.ok) throw new Error('HTTP '+res.status);
    const data=await res.json();
    ingestData(data,'esp32');
    setConnBadge('online');
  }catch(e){
    if(!cfg.fbUrl) setConnBadge('offline');
  }
}

function ingestData(data, source){
  // Support BOTH formats — Pi format + standard format
     if(typeof data.ph          === 'number') sensors.ph          = data.ph;
        else if(typeof data.pH     === 'number') sensors.ph          = data.pH;

     if(typeof data.salinity    === 'number') sensors.salinity    = data.salinity;
        else if(typeof data.EC     === 'number') sensors.salinity    = data.EC;  // EC → Salinity

     if(typeof data.temperature === 'number') sensors.temperature = data.temperature;
        else if(typeof data.Temp   === 'number') sensors.temperature = data.Temp;
  if (window.ctExtrasIngest) ctExtrasIngest(data, data.extras);
  const incomingWeights = data.weights;
  if (Array.isArray(incomingWeights)) {
    incomingWeights.forEach((w,i)=>{ if(i<N) recordDailyWeight(compartments[i], w, source); });
  } else if (incomingWeights && typeof incomingWeights === 'object') {
    Object.entries(incomingWeights).forEach(([id,item])=>{
      const m=/^C(\d{2})$/.exec(id); if(!m || Number(m[1])<1 || Number(m[1])>N) return;
      const raw=item && typeof item==='object' ? (item.weight ?? item.value ?? item.weight_g ?? item.weightGrams) : item;
      recordDailyWeight(compartments[Number(m[1])-1],raw,source);
    });
  }
  // Also accept common Raspberry Pi API field names without requiring a weights array.
  for(let i=0;i<N;i++){
    const id=`C${String(i+1).padStart(2,'0')}`;
    const raw = data[id] ?? data[`weight_${id}`] ?? data[`${id.toLowerCase()}_weight`] ?? data[`weight${i+1}`];
    if(raw !== undefined) {
      const w = raw && typeof raw==='object' ? (raw.weight ?? raw.value ?? raw.weight_g ?? raw.weightGrams) : raw;
      recordDailyWeight(compartments[i],w,source);
    }
  }
  saveComps();

  // Save sensor analytics only when this payload actually contains sensor fields.
  recordSensorSnapshot(['ph','pH','salinity','EC','temperature','Temp'].some(k => data[k] !== undefined && Number.isFinite(Number(data[k]))));

  // Refresh current page
  const active = document.querySelector('.page.active')?.id;
  if(active === 'pageOverview')  renderOverview();
  if(active === 'pageAnalytics') renderAnalytics();
  renderSidebar();
  checkAlerts();
}

function updateFbStatus(msg, ok){
  const el = document.getElementById('fbStatusText');
  if(el){ el.textContent=msg; el.style.color=ok?'var(--teal)':'var(--amber)'; }
  const ld = document.getElementById('fbLastData');
  if(ld && ok) ld.textContent = new Date().toLocaleTimeString('en-PH');
}

function setConnBadge(state){
  const b = document.getElementById('connBadge');
  if(!cfg.piApi && !cfg.fbUrl && !cfg.esp){
    b.textContent='⬤ DEMO'; b.className='conn-badge demo'; return;
  }
  switch(state){
    case 'online':  b.textContent='⬤ LIVE';          b.className='conn-badge online'; b.title=(cfg.sourceMode==='raspberry-pi'?'Receiving data from the Raspberry Pi':'Receiving data from the cloud (Firebase). The Raspberry Pi is checked separately — see Help & Status.'); break;
    case 'offline': b.textContent=cfg.piApi?'⬤ OFFLINE (cached data)':'⬤ RECONNECTING…'; b.className='conn-badge offline'; break;
    case 'empty':   b.textContent='⬤ WAITING DATA';  b.className='conn-badge demo'; break;
    default:        b.textContent='⬤ CONNECTING…';   b.className='conn-badge demo';
  }
}

let crabTrackPollInProgress = false;
async function pollCrabTrackSources(){
  // Strict source selection: only the chosen source may update dashboard readings.
  // No automatic fallback, so Firebase and Pi values can never race or overwrite each other.
  if(crabTrackPollInProgress) return;
  crabTrackPollInProgress = true;
  try {
    if((cfg.sourceMode || 'firebase') === 'firebase') {
      if(cfg.fbUrl) await fetchFirebase();
      else { setConnBadge('offline'); updateFbStatus('Enter the Firebase URL in Config', false); }
    } else if(cfg.sourceMode === 'raspberry-pi') {
      if(cfg.piApi) await fetchPiAPI();
      else { setConnBadge('offline'); updateFbStatus('Enter the Raspberry Pi API URL in Config', false); }
    }
  } finally { crabTrackPollInProgress = false; }
}
function startPolling(){
  if(pollTimer) clearInterval(pollTimer);
  if(!cfg.piApi && !cfg.fbUrl && !cfg.esp) return;
  pollCrabTrackSources();
  pollTimer = setInterval(pollCrabTrackSources, Math.max(5, Number(cfg.interval) || 10) * 1000);
}

function manualRefresh(){
  if(cfg.piApi||cfg.fbUrl||cfg.esp){
    pollCrabTrackSources();
    showToast('Refreshing…');
  }
  else showToast('Enter a Raspberry Pi API URL in ⚙ Config first','warn');
}

// ══════════════════════════════════════════════════════════
// CONFIG MODAL
// ══════════════════════════════════════════════════════════
function openConfig(){
  if(window.renderFarmSetup) renderFarmSetup();
  const piField = document.getElementById('cfgPiApi');
  if(piField) piField.value = cfg.piApi;
  const tsField = document.getElementById('cfgPiTs'); if(tsField && window.CTPi) tsField.value = window.CTPi.getTailscale();
  const fm = document.getElementById('cfgFindPiMsg'); if(fm) fm.textContent='';
  document.getElementById('cfgFbUrl').value  = cfg.fbUrl;
  const sourceSelect = document.getElementById('cfgSourceMode');
  if(sourceSelect) sourceSelect.value = cfg.sourceMode || 'firebase';
  document.getElementById('cfgFbPath').value = cfg.fbPath;
  document.getElementById('cfgEsp').value    = cfg.esp;
  document.getElementById('cfgApiKey').value = cfg.apiKey;
  document.getElementById('cfgInt').value    = cfg.interval;
  document.getElementById('cfgCalib').value  = cfg.calib;
  document.getElementById('cfgTarget').value = cfg.target;
  // Show current full URL
  const base = cfg.fbUrl.replace(/\/+$/,'');
  const path = cfg.fbPath.startsWith('/')?cfg.fbPath:'/'+cfg.fbPath;
  document.getElementById('fbFullUrl').textContent = cfg.fbUrl ? base+path+'.json' : 'Not configured';
  document.getElementById('cfgOverlay').classList.add('open');
}

// Search the likely Pi addresses (farm name, Tailscale name, saved Tailscale IP, last good address).
async function findPiNow(btn){
  const msg = document.getElementById('cfgFindPiMsg');
  if(!window.CTPi){ if(msg) msg.textContent='Address finder not loaded.'; return null; }
  const typed = document.getElementById('cfgPiApi')?.value.trim();
  const ts = document.getElementById('cfgPiTs')?.value.trim();
  if(ts) window.CTPi.setTailscale(ts);
  if(btn) btn.disabled = true;
  if(msg){ msg.style.color='var(--text3)'; msg.textContent='Looking for the Pi…'; }
  const r = await window.CTPi.find([typed, ts].filter(Boolean));
  if(btn) btn.disabled = false;
  if(r.found){
    cfg.piApi = r.found.base;
    const f = document.getElementById('cfgPiApi'); if(f) f.value = r.found.base;
    if(msg){ msg.style.color='var(--teal)'; msg.textContent='✓ Found the Pi at '+r.found.base+' (saved).'; }
    try{ pollCrabTrackSources(); if(typeof window.ctRecheckHealth==='function') window.ctRecheckHealth(); }catch(_){}
  } else if(msg){
    msg.style.color='var(--amber)';
    msg.textContent='Could not reach the Pi. Tried: '+r.tried.map(t=>t.base.replace('http://','')).join(', ')+'. Turn Tailscale on and enter the Pi’s Tailscale address above.';
  }
  return r;
}
window.findPiNow = findPiNow;

function closeConfig(){ document.getElementById('cfgOverlay').classList.remove('open'); }

function saveConfig(){
  const piField = document.getElementById('cfgPiApi');
  if(piField){
    const piVal = piField.value.trim().replace(/\/+$/,'');
    const uErr = (piVal && window.CTValidate) ? window.CTValidate.url(piVal) : null;
    if(uErr){ showToast('Raspberry Pi API address: '+uErr,'warn'); piField.focus(); return; }
    cfg.piApi = piVal;
  }
  const tsEl = document.getElementById('cfgPiTs');
  if(tsEl && window.CTPi){
    const tsRaw = tsEl.value.trim();
    if(tsRaw && !window.CTPi.normalize(tsRaw)){ showToast('Remote (Tailscale) address is not valid','warn'); tsEl.focus(); return; }
    window.CTPi.setTailscale(tsRaw);
  }
  cfg.sourceMode = (document.getElementById('cfgSourceMode')?.value || 'firebase');
  cfg.fbUrl    = document.getElementById('cfgFbUrl').value.trim().replace(/\/+$/,''); // strip trailing slash
  cfg.fbPath   = document.getElementById('cfgFbPath').value.trim() || '/crab_monitor';
  cfg.esp      = document.getElementById('cfgEsp').value.trim();
  cfg.apiKey   = document.getElementById('cfgApiKey').value.trim();
  cfg.interval = Math.max(1, parseInt(document.getElementById('cfgInt').value)||5);
  cfg.calib    = parseFloat(document.getElementById('cfgCalib').value)||420;
  cfg.target   = parseFloat(document.getElementById('cfgTarget').value)||300; if(cfg.target>10000) cfg.target=cfg.target/1000;

  if(window.CTPi && cfg.piApi){ const n = window.CTPi.set(cfg.piApi); if(n) cfg.piApi = n; } else localStorage.setItem('pi_api_url', cfg.piApi);
  localStorage.setItem('data_source_mode', cfg.sourceMode);
  localStorage.setItem('fb_url',  cfg.fbUrl);
  localStorage.setItem('fb_path', cfg.fbPath);
  localStorage.setItem('esp_url', cfg.esp);
  localStorage.setItem('api_key', cfg.apiKey);
  localStorage.setItem('esp_int', cfg.interval);
  localStorage.setItem('calib',   cfg.calib);
  localStorage.setItem('target',  cfg.target);

  closeConfig();
  setConnBadge('connecting');
  startPolling();
  showToast(cfg.sourceMode === 'firebase' ? 'Using Firebase only…' : 'Using Raspberry Pi only…');
}

async function testFirebase(){
  const url = document.getElementById('cfgFbUrl').value.trim().replace(/\/+$/,'');
  const path = document.getElementById('cfgFbPath').value.trim() || '/crab_monitor';
  const fullUrl = url + (path.startsWith('/')?path:'/'+path) + '.json';
  document.getElementById('fbFullUrl').textContent = fullUrl;
  if(!url){ showToast('Enter Firebase URL first','warn'); return; }
  showToast('Testing Firebase connection…');
  try{
    const res = await fetch(fullUrl, {signal:AbortSignal.timeout(6000)});
    if(!res.ok) throw new Error('HTTP '+res.status+' — check Firebase rules (read=true)');
    const data = await res.json();
    if(data===null){
      document.getElementById('fbStatusText').textContent='URL OK but no data yet — ESP32 not pushed yet';
      document.getElementById('fbStatusText').style.color='var(--amber)';
      showToast('Firebase URL is valid — no data yet','warn');
    } else {
      document.getElementById('fbStatusText').textContent='✓ Connected — data found!';
      document.getElementById('fbStatusText').style.color='var(--teal)';
      document.getElementById('fbLastData').textContent = new Date().toLocaleTimeString();
      showToast('✓ Firebase connected! Data found.','ok');
    }
  }catch(e){
    document.getElementById('fbStatusText').textContent='✗ Error: '+e.message;
    document.getElementById('fbStatusText').style.color='var(--red)';
    showToast('Firebase error: '+e.message,'err');
  }
}

// ══════════════════════════════════════════════════════════
// EXPORT
// ══════════════════════════════════════════════════════════
function reportRange(){
  const from=document.getElementById('reportFrom')?.value || document.getElementById('analyticsFrom')?.value || '';
  const to=document.getElementById('reportTo')?.value || document.getElementById('analyticsTo')?.value || '';
  const inside=d=>(!from||d>=from)&&(!to||d<=to);
  return {from,to,inside};
}
function allReportRows(){
  const {inside}=reportRange();
  const weights=[]; compartments.forEach(c=>(c.history||[]).forEach((h,i,a)=>{if(inside(h.date||'')){const prev=a[i-1];weights.push([c.id,c.name,h.date||'',h.time||'',h.weight,prev?Number((h.weight-prev.weight).toFixed(1)):'',h.note||'',h.source||'']);}}));
  const sensorsRows=sensorHistory.filter(h=>inside((h.time||'').slice(0,10))).map(h=>[h.time||'',h.ph??'',h.sal??'',h.tmp??'']);
  const alertsRows=alertLog.filter(a=>inside((a.time||'').slice(0,10))).map(a=>[a.time||'',a.sensor||'',a.val||'',a.th||'',a.level||'',a.msg||'']);
  const feedingRows=[]; compartments.forEach(c=>(c.feedLog||[]).forEach(f=>{if(inside(f.date||''))feedingRows.push([c.id,c.name,f.date||'',f.time||'',f.type||'',f.amount??'',f.note||'']);}));
  return {weights,sensorsRows,alertsRows,feedingRows};
}
function exportCSV(){
  const {weights,sensorsRows,alertsRows,feedingRows}=allReportRows();
  const esc=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  const sections=[['WEIGHT HISTORY',[['Compartment','Name','Date','Time','Weight(g)','Change(g)','Note','Source'],...weights]],['SENSOR VALUE HISTORY',[['Timestamp','pH','Salinity(mS/cm)','Temperature(C)'],...sensorsRows]],['ALERT HISTORY',[['Timestamp','Sensor','Value','Threshold','Level','Message'],...alertsRows]],['FEEDING HISTORY AND SCHEDULE',[['Compartment','Name','Date','Time','Feed Type','Amount(g)','Note'],...feedingRows]]];
  const csv=sections.map(([title,rows])=>title+'\r\n'+rows.map(r=>r.map(esc).join(',')).join('\r\n')).join('\r\n\r\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8;'}));
  a.download=`crabtrack_full_report_${new Date().toISOString().slice(0,10)}.csv`;a.click();URL.revokeObjectURL(a.href);showToast('Full CSV report exported');
}
// ── Excel export (styled like the "Daily Weights" sheet: Day rows × compartment columns) ──
// One real value per compartment per day (the latest capture of that day). Pure function, no DOM.
function buildDailyGrid(cap, ids){
  const pick={};   // comp -> date -> {k, w}
  cap.forEach(r=>{
    const w=Number(r.weight);
    if(!r.valid||r.weight===''||r.weight===null||!Number.isFinite(w)||!/^\d{4}-\d{2}-\d{2}$/.test(r.date||''))return;
    const m=pick[r.comp]||(pick[r.comp]={}), k=String(r.captured||'');
    if(!m[r.date]||k>=m[r.date].k)m[r.date]={k,w};
  });
  const comps=[...ids]; Object.keys(pick).sort().forEach(c=>{if(!comps.includes(c))comps.push(c);});
  const dates=[...new Set(Object.values(pick).flatMap(m=>Object.keys(m)))].sort();
  if(!dates.length)return {comps,days:[],start:{},final:{}};
  const utc=s=>{const [y,m,d]=s.split('-').map(Number);return Date.UTC(y,m-1,d);};
  const days=[];
  for(let t=utc(dates[0]),end=utc(dates[dates.length-1]),n=0;t<=end&&n<800;t+=86400000,n++){
    const date=new Date(t).toISOString().slice(0,10);
    days.push({date,vals:comps.map(c=>pick[c]&&pick[c][date]?pick[c][date].w:null)});
  }
  const start={},final={};
  comps.forEach((c,i)=>{
    for(let j=0;j<days.length;j++)if(days[j].vals[i]!==null){start[c]=days[j].vals[i];break;}
    for(let j=days.length-1;j>=0;j--)if(days[j].vals[i]!==null){final[c]=days[j].vals[i];break;}
  });
  return {comps,days,start,final};
}
async function exportExcel(){
  if(typeof ExcelJS==='undefined'){ showToast('Styled Excel needs the ExcelJS library (needs internet once). Exporting a basic workbook instead.','warn'); return exportExcelPlain(); }
  try{
    const {from,to}=reportRange();
    const {sensorsRows,alertsRows,feedingRows}=allReportRows();
    let cap=[], capError='';
    try{
      if(!window.CrabCaptured)throw new Error('capture reader not loaded');
      showToast('Reading captured weights…');
      cap=await window.CrabCaptured.exportRows(from,to);
    }catch(e){ capError=e.message||String(e); }
    const nameOf=id=>{const c=compartments.find(x=>x.id===id);return c?c.name:'';};
    const g=buildDailyGrid(cap,compartments.map(c=>c.id));

    const wb=new ExcelJS.Workbook(); wb.creator='CrabTrack'; wb.created=new Date();
    const NAVY='FF1F4E78', BLUE='FF0000FF', F=(o={})=>Object.assign({name:'Arial',size:10},o);
    const colL=n=>{let s='';while(n>0){const m=(n-1)%26;s=String.fromCharCode(65+m)+s;n=Math.floor((n-1)/26);}return s;};
    const head=(w,row,c1,c2)=>{for(let c=c1;c<=c2;c++){const x=w.getCell(row,c);x.font=F({bold:true,color:{argb:'FFFFFFFF'}});x.fill={type:'pattern',pattern:'solid',fgColor:{argb:NAVY}};x.alignment={horizontal:'center',vertical:'middle'};}};
    const label=id=>String(id).replace(/^C0*(\d)/,'C$1');
    const r2=v=>Number(v.toFixed(2));

    // ── Sheet 1: Daily Weights (same layout as the sample) ──
    const ws=wb.addWorksheet('Daily Weights',{views:[{state:'frozen',xSplit:2,ySplit:8}]});
    const nC=g.comps.length, nD=g.days.length, c1=3, c2=2+nC, cT=c2+1, cA=c2+2, L1=colL(c1), L2=colL(c2);
    const put=(r,c,v,font,fmt)=>{const x=ws.getCell(r,c);x.value=v;x.font=font||F();if(fmt)x.numFmt=fmt;return x;};
    put(1,1,'CrabTrack - Captured Daily Weights (g)'+(nD?`, Day 1 to Day ${nD}`:''),F({bold:true,size:14}));
    put(2,1,'Real weights saved by the scheduled captures (Firebase /crab_monitor/weight_history). If a compartment has several captures in one day, the latest one is shown. Blank = no capture that day.');
    put(3,1,`Date range: ${from||'all'} to ${to||'all'}   |   Exported ${new Date().toLocaleString('en-PH')}`+(capError?`   |   WARNING: ${capError}`:''));
    put(5,1,'Start (first capture)',F({bold:true}));
    put(6,1,nD?`Final, Day ${nD} (latest capture)`:'Final (latest capture)',F({bold:true}));
    g.comps.forEach((c,i)=>{
      if(g.start[c]!==undefined)put(5,c1+i,g.start[c],F({color:{argb:BLUE}}));
      if(g.final[c]!==undefined)put(6,c1+i,g.final[c],F({color:{argb:BLUE}}));
    });
    put(8,1,'Day'); put(8,2,'Date');
    g.comps.forEach((c,i)=>put(8,c1+i,label(c))); put(8,cT,'Total (g)'); put(8,cA,'Average (g)');
    head(ws,8,1,cA);
    g.days.forEach((d,k)=>{
      const r=9+k, nums=d.vals.filter(v=>v!==null), sum=nums.reduce((a,b)=>a+b,0), rng=`${L1}${r}:${L2}${r}`;
      put(r,1,k+1,F({bold:true})); put(r,2,d.date);
      d.vals.forEach((v,i)=>{ if(v!==null)put(r,c1+i,v,F(),'0.00'); });
      put(r,cT,{formula:`IF(COUNT(${rng})=0,"",SUM(${rng}))`,result:nums.length?r2(sum):''},F(),'#,##0.00');
      put(r,cA,{formula:`IF(COUNT(${rng})=0,"",AVERAGE(${rng}))`,result:nums.length?r2(sum/nums.length):''},F(),'0.00');
    });
    if(nD){
      const gr=9+nD+1, pr=gr+1, B=F({bold:true});
      put(gr,1,'Gain (g)',B); put(pr,1,'Gain %',B);
      let gainSum=0,gainN=0,startOfGained=0;
      g.comps.forEach((c,i)=>{
        const L=colL(c1+i), s=g.start[c], f=g.final[c], has=s!==undefined&&f!==undefined;
        const gain=has?f-s:null;
        put(gr,c1+i,{formula:`IF(AND(ISNUMBER(${L}5),ISNUMBER(${L}6)),${L}6-${L}5,"")`,result:has?r2(gain):''},B,'0.0;-0.0;0.0');
        put(pr,c1+i,{formula:`IF(AND(ISNUMBER(${L}5),ISNUMBER(${L}${gr})),IF(${L}5=0,"",${L}${gr}/${L}5),"")`,result:has&&s!==0?gain/s:''},B,'0.0%');
        if(has){gainSum+=gain;gainN++;startOfGained+=s;}
      });
      put(gr,cT,{formula:`IF(COUNT(${L1}${gr}:${L2}${gr})=0,"",SUM(${L1}${gr}:${L2}${gr}))`,result:gainN?r2(gainSum):''},B,'0.0;-0.0;0.0');
      put(pr,cT,{formula:`IFERROR(${colL(cT)}${gr}/SUMPRODUCT(--ISNUMBER(${L1}${gr}:${L2}${gr}),${L1}5:${L2}5),"")`,result:gainN&&startOfGained?gainSum/startOfGained:''},B,'0.0%');
    } else put(9,1,'No captured weights found for this date range.',F({italic:true}));
    ws.getColumn(1).width=24; ws.getColumn(2).width=12;
    for(let c=c1;c<=c2;c++)ws.getColumn(c).width=9;
    ws.getColumn(cT).width=12; ws.getColumn(cA).width=12;

    // ── Other sheets: same navy header, Arial, filter ──
    const addTable=(name,rows,widths,fmts={})=>{
      const w=wb.addWorksheet(name,{views:[{state:'frozen',ySplit:1}]});
      rows.forEach((r,ri)=>{const row=w.addRow(r);if(ri>0)row.eachCell({includeEmpty:true},(cell,ci)=>{cell.font=F();if(fmts[ci]&&typeof cell.value==='number')cell.numFmt=fmts[ci];});});
      head(w,1,1,rows[0].length);
      widths.forEach((x,i)=>{w.getColumn(i+1).width=x;});
      if(rows.length>1)w.autoFilter={from:{row:1,column:1},to:{row:rows.length,column:rows[0].length}};
      return w;
    };
    const recHead=['record_id','compartment_id','compartment_name','capture_date','scheduled_time','captured_at','weight_g','weight_valid','status','firebase_path'];
    addTable('Capture Records',[recHead,...cap.map((r,i)=>[i+1,r.comp,nameOf(r.comp),r.date,r.sched,r.captured,r.weight===null?'':r.weight,r.valid?'TRUE':'FALSE',r.status,r.path])],[10,15,18,13,15,20,11,13,12,58],{1:'0',7:'0.00'});
    const latest={};cap.forEach(r=>{const k=r.date+' '+r.captured;if(!latest[r.comp]||k>latest[r.comp].k)latest[r.comp]={k,r};});
    addTable('Latest per Compartment',[['compartment_id','compartment_name','capture_date','captured_at','weight_g','weight_valid','status'],
      ...Object.keys(latest).sort().map(c=>{const r=latest[c].r;return [c,nameOf(c),r.date,r.captured,r.weight===null?'':r.weight,r.valid?'TRUE':'FALSE',r.status];})],[15,18,13,20,11,13,12],{5:'0.00'});
    addTable('Columns',[['column','type','description'],
      ['record_id','integer','Row number in Capture Records (sorted by compartment, date, capture time)'],
      ['compartment_id','text','C01 … C10'],['compartment_name','text','Name shown on the dashboard'],
      ['capture_date','date (YYYY-MM-DD)','Day the scheduled capture belongs to'],['scheduled_time','text (HH:MM)','Time the capture was scheduled for'],
      ['captured_at','datetime (YYYY-MM-DD HH:MM:SS)','When the weight was actually saved, Asia/Manila time'],
      ['weight_g','decimal','Weight in grams exactly as stored; blank if the record has no weight'],
      ['weight_valid','TRUE/FALSE','FALSE when the stored weight is outside 0–10,000 g (the dashboard ignores these)'],
      ['status','text','Status stored with the capture'],['firebase_path','text','Where the record lives in Firebase']],[18,32,80]);
    const sm=wb.addWorksheet('Summary');
    [['CRAB TRACK — CAPTURED WEIGHT REPORT'],['Generated',new Date().toLocaleString('en-PH')],['Date range',from||'all',to||'all'],['Captured records',cap.length],['Days in Daily Weights',nD],['Compartments with records',Object.keys(latest).length],
      ['Source','/crab_monitor/weight_history (saved scheduled captures)'],...(capError?[['WARNING','Captured weights could not be read: '+capError]]:[])]
      .forEach((r,i)=>{const row=sm.addRow(r);row.eachCell(c=>{c.font=F(i===0?{bold:true,size:12}:{});});if(i>0)row.getCell(1).font=F({bold:true});});
    sm.getColumn(1).width=28; sm.getColumn(2).width=52; sm.getColumn(3).width=14;
    addTable('Sensor History',[['Timestamp','pH','Salinity(mS/cm)','Temperature(C)'],...sensorsRows],[20,10,16,16]);
    addTable('Alerts',[['Timestamp','Sensor','Value','Threshold','Level','Message'],...alertsRows],[20,12,10,12,10,60]);
    addTable('Feeding Log',[['Compartment','Name','Date','Time','Feed Type','Amount(g)','Note'],...feedingRows],[13,16,12,10,14,11,30]);

    const buf=await wb.xlsx.writeBuffer();
    const url=URL.createObjectURL(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
    const a=document.createElement('a');a.href=url;a.download=`crabtrack_captured_weights_${localDateKey()}.xlsx`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
    showToast(capError?'Excel exported, but captured weights could not be read: '+capError:`Excel exported: ${cap.length} captured weight record${cap.length===1?'':'s'}, ${nD} day${nD===1?'':'s'}`,capError?'warn':undefined);
  }catch(e){showToast('Export failed: '+e.message,'err');}
}
// Basic (unstyled) fallback, used only when the ExcelJS library could not load.
async function exportExcelPlain(){
  try{
    if(typeof XLSX==='undefined')throw new Error('Excel library is unavailable. Check internet connection and try again.');
    const {from,to}=reportRange();
    const {sensorsRows,alertsRows,feedingRows}=allReportRows();
    // Captured weights come straight from the saved scheduled captures (Firebase weight_history).
    let cap=[], capError='';
    try{
      if(!window.CrabCaptured)throw new Error('capture reader not loaded');
      showToast('Reading captured weights…');
      cap=await window.CrabCaptured.exportRows(from,to);
    }catch(e){ capError=e.message||String(e); }
    const nameOf=id=>{const c=compartments.find(x=>x.id===id);return c?c.name:'';};
    const head=['record_id','compartment_id','compartment_name','capture_date','scheduled_time','captured_at','weight_g','weight_valid','status','firebase_path'];
    const table=[head,...cap.map((r,i)=>[i+1,r.comp,nameOf(r.comp),r.date,r.sched,r.captured,r.weight===null?'':r.weight,r.valid?'TRUE':'FALSE',r.status,r.path])];
    const ws=XLSX.utils.aoa_to_sheet(table);
    ws['!cols']=[{wch:10},{wch:15},{wch:18},{wch:13},{wch:15},{wch:20},{wch:11},{wch:13},{wch:12},{wch:58}];
    ws['!autofilter']={ref:XLSX.utils.encode_range({s:{r:0,c:0},e:{r:Math.max(1,table.length-1),c:head.length-1}})};
    // numeric formats for the number columns
    for(let r=1;r<table.length;r++){
      const w=ws[XLSX.utils.encode_cell({r,c:6})]; if(w&&w.t==='n') w.z='0.00';
      const id=ws[XLSX.utils.encode_cell({r,c:0})]; if(id&&id.t==='n') id.z='0';
    }
    // one row per compartment: newest capture
    const latest={};cap.forEach(r=>{const k=r.date+' '+r.captured;if(!latest[r.comp]||k>latest[r.comp].k)latest[r.comp]={k,r};});
    const latestRows=[['compartment_id','compartment_name','capture_date','captured_at','weight_g','weight_valid','status'],
      ...Object.keys(latest).sort().map(c=>{const r=latest[c].r;return [c,nameOf(c),r.date,r.captured,r.weight===null?'':r.weight,r.valid?'TRUE':'FALSE',r.status];})];
    const wsL=XLSX.utils.aoa_to_sheet(latestRows);wsL['!cols']=[{wch:15},{wch:18},{wch:13},{wch:20},{wch:11},{wch:13},{wch:12}];
    const dict=[['column','type','description'],
      ['record_id','integer','Row number in this export (sorted by compartment, date, capture time)'],
      ['compartment_id','text','C01 … C10'],
      ['compartment_name','text','Name shown on the dashboard'],
      ['capture_date','date (YYYY-MM-DD)','Day the scheduled capture belongs to'],
      ['scheduled_time','text (HH:MM)','Time the capture was scheduled for'],
      ['captured_at','datetime (YYYY-MM-DD HH:MM:SS)','When the weight was actually saved, Asia/Manila time'],
      ['weight_g','decimal','Weight in grams exactly as stored; blank if the record has no weight'],
      ['weight_valid','TRUE/FALSE','FALSE when the stored weight is outside 0–10,000 g (the dashboard ignores these)'],
      ['status','text','Status stored with the capture'],
      ['firebase_path','text','Where the record lives in Firebase, so it can be traced or re-imported']];
    const summary=[['CRAB TRACK — CAPTURED WEIGHT REPORT'],['Generated',new Date().toLocaleString('en-PH')],['Date range',from||'all',to||'all'],['Captured records',cap.length],['Compartments with records',Object.keys(latest).length],
      ['Source','/crab_monitor/weight_history (saved scheduled captures)'],...(capError?[['WARNING','Captured weights could not be read: '+capError]]:[])];
    const wb=XLSX.utils.book_new();const add=(n,w)=>XLSX.utils.book_append_sheet(wb,w,n);
    add('Captured Weights',ws);add('Latest per Compartment',wsL);add('Columns',XLSX.utils.aoa_to_sheet(dict));add('Summary',XLSX.utils.aoa_to_sheet(summary));
    add('Sensor History',XLSX.utils.aoa_to_sheet([['Timestamp','pH','Salinity(mS/cm)','Temperature(C)'],...sensorsRows]));
    add('Alerts',XLSX.utils.aoa_to_sheet([['Timestamp','Sensor','Value','Threshold','Level','Message'],...alertsRows]));
    add('Feeding Log',XLSX.utils.aoa_to_sheet([['Compartment','Name','Date','Time','Feed Type','Amount(g)','Note'],...feedingRows]));
    XLSX.writeFile(wb,`crabtrack_captured_weights_${localDateKey()}.xlsx`);
    showToast(capError?'Excel exported, but captured weights could not be read: '+capError:`Excel exported: ${cap.length} captured weight record${cap.length===1?'':'s'}`,capError?'warn':undefined);
  }catch(e){showToast('Export failed: '+e.message,'err');}
}

async function resetAll(){
  if(!confirm("Start fresh monitoring now? Growth, sensor and alert history in this browser will be cleared. Current live weights become the new baseline. The Pi drain-log cursor will move past old cycle entries so they are not imported again. Feeding records, calibration, thresholds, configuration and raw Raspberry Pi/Firebase data will be kept.")) return;

  const now = Date.now();
  // Advance the Pi log cursor to the latest row BEFORE clearing local history.
  // This prevents old weight_taken_* events from being replayed into the new session.
  const base = (cfg.piApi || '').replace(/\/+$/, '');
  try {
    if(base){
      const res = await fetch(base + '/api/drain-cycle/log?limit=100', {cache:'no-store', signal:AbortSignal.timeout(4000)});
      if(res.ok){
        const rows = await res.json();
        if(Array.isArray(rows)){
          const newestId = rows.reduce((max,row)=>Math.max(max,Number(row && row.id)||0),Number(localStorage.getItem('crabtrack_last_drain_weight_log_id')||0));
          localStorage.setItem('crabtrack_last_drain_weight_log_id',String(newestId));
        }
      }
    }
  } catch(e) {
    // The persistent session timestamp below also filters older timestamped log rows if the Pi is offline.
    console.warn('[CrabTrack] Could not advance Pi drain-log cursor during reset:', e.message);
  }

  // The cutoff persists across reloads; the old two-minute-only guard was too short.
  localStorage.setItem('crabtrack_session_started_at',String(now));
  localStorage.setItem('crabtrack_fresh_until',String(now+120000));

  // Keep current live readings as the new baseline so the growth calculation restarts at zero.
  // Preserve feeding logs and all non-monitoring settings, including working calibration.
  compartments = compartments.map(c => ({...c, weight:validWeight(c.weight)?Number(c.weight):0, initWeight:validWeight(c.weight)?Number(c.weight):0, history:[], obsLog:[], feedLog:Array.isArray(c.feedLog)?c.feedLog:[]}));
  sensorHistory=[]; alertLog=[];
  localStorage.setItem('comps_v2',JSON.stringify(compartments));
  localStorage.setItem('sensorHistory','[]');
  localStorage.setItem('alertLog','[]');
  notifiedKeys = new Set();
  renderOverview(); renderAnalytics(); renderAlertsPage(); renderFeedingPage(); renderSidebar();
  showToast('Fresh monitoring started — old history cleared','warn');
}

// ══════════════════════════════════════════════════════════
// TOAST
// ══════════════════════════════════════════════════════════
let toastTimer;
function showToast(msg,type='ok'){
  const t=document.getElementById('toast');
  t.textContent=msg; t.className=`show t-${type}`;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.className='',2800);
}

// ══════════════════════════════════════════════════════════
// SIGN-IN REQUIRED ONLY FOR IMPORTANT CHANGES (auth-gate.js)
// Viewing is open. These actions ask you to sign in once; after that you stay signed in on this device.
// ══════════════════════════════════════════════════════════
[['saveThresholds','Sign in to change alert thresholds.'],['saveConfig','Sign in to change the connection settings.'],
 ['resetAll','Sign in to start fresh data.'],['delWeight','Sign in to delete records.'],['delObs','Sign in to delete records.'],['delFeed','Sign in to delete records.']]
.forEach(([name,why])=>{
  const orig=window[name]; if(typeof orig!=='function') return;
  window[name]=function(...args){
    if(!window.CTAuth||CTAuth.isAuthed()) return orig.apply(this,args);
    CTAuth.require(()=>orig.apply(this,args),why);
  };
});

// ══════════════════════════════════════════════════════════
// BOOT
// ══════════════════════════════════════════════════════════
compartments.forEach(c=>{ c.history=c.history.filter(h=>h && h.date<=localDateKey() && validWeight(h.weight)); updateStatus(c); });
const _analyticsTo=document.getElementById('analyticsTo'); if(_analyticsTo && !_analyticsTo.value) _analyticsTo.value=localDateKey();
renderSidebar();
renderOverview();

// No fabricated sensor history: charts repopulate when actual sensor readings arrive.

if(cfg.piApi || cfg.fbUrl || cfg.esp){
  setConnBadge('connecting');
  startPolling();
} else {
  // No config — show helpful message
  showToast('⚙ Click Config to connect to your Raspberry Pi','warn');
}

updateSyncBadge();
window.addEventListener('online', ()=>{ showToast('Back online — syncing…'); syncOfflineQueue(); });

// ══════════════════════════════════════════════════════════
// PWA — install prompt, service worker, feeding notifications
// ══════════════════════════════════════════════════════════

// ── Service worker: lets the dashboard open with no network at all ──
if('serviceWorker' in navigator){
  window.addEventListener('load', ()=>{
    navigator.serviceWorker.register('sw.js')
      .then(reg=>console.log('[pwa] service worker ready, scope:', reg.scope))
      .catch(err=>console.warn('[pwa] service worker failed (needs http:// or https://, not file://):', err.message));
  });
}

// ── "Install App" button (Chrome / Edge / Android) ──
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e=>{
  e.preventDefault();
  deferredInstall = e;
  const b = document.getElementById('installBtn');
  if(b) b.style.display = 'inline-block';
});
document.getElementById('installBtn')?.addEventListener('click', async ()=>{
  if(!deferredInstall){
    alert('To install:\n\n• iPhone/iPad (Safari): Share → Add to Home Screen\n• Android (Chrome): ⋮ menu → Install app\n• Desktop Chrome/Edge: the ⊕ icon in the address bar');
    return;
  }
  deferredInstall.prompt();
  await deferredInstall.userChoice;
  deferredInstall = null;
  document.getElementById('installBtn').style.display = 'none';
});
window.addEventListener('appinstalled', ()=>{
  const b = document.getElementById('installBtn');
  if(b) b.style.display = 'none';
});

// ══════════════════════════════════════════════════════════
// Feeding alerts — polls the Pi so reminders show even if the
// browser-side timers were reset. The Pi ALSO checks on its own
// every 5 min and can message your phone, so this is the on-screen
// half of a two-layer system, not the only line of defence.
// ══════════════════════════════════════════════════════════
const CT_API = () => ((window.CTPi && window.CTPi.get()) || localStorage.getItem('crabtrack_api_url') || cfg.piApi || 'http://crabtrackpi.local:3000').replace(/\/$/,'');

async function ctNotify(title, body, tag){
  if(!('Notification' in window)) return;
  if(Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker?.getRegistration();
  if(reg) reg.active?.postMessage({ type:'NOTIFY', title, body, tag });
  else new Notification(title, { body, icon:'icons/icon-192.png', tag });
}

let ctSeenFeeding = new Set(JSON.parse(localStorage.getItem('ct_seen_feeding') || '[]'));

async function ctPollFeeding(){
  try{
    const res = await fetch(CT_API() + '/api/feeding-alerts', { cache:'no-store' });
    if(!res.ok) return;
    const d = await res.json();
    const items = [...(d.scheduled || []), ...(d.interval || [])];

    items.forEach(a=>{
      const key = a.compId + '|' + (a.dueAt || a.hoursSinceFed);
      if(ctSeenFeeding.has(key)) return;
      ctSeenFeeding.add(key);

      // Push into the dashboard's existing alert log so it appears on the Alerts page
      try{
        const log = JSON.parse(localStorage.getItem('alertLog') || '[]');
        log.unshift({
          sensor: a.compId + ' Feeding',
          val: a.minutesLate != null ? a.minutesLate + 'm late' : (a.hoursSinceFed != null ? a.hoursSinceFed + 'h' : 'due'),
          th: a.dueAt ? 'scheduled' : 'interval',
          level: a.level,
          time: new Date().toLocaleString('en-PH'),
          msg: a.msg,
        });
        localStorage.setItem('alertLog', JSON.stringify(log.slice(0,200)));
      }catch(_){}

      ctNotify(a.level === 'alert' ? '🚨 Feeding overdue' : '🍤 Time to feed', a.msg, 'feed-' + a.compId);
      document.getElementById('bellDot')?.classList.add('show');
    });

    // keep the "already notified" set from growing forever
    ctSeenFeeding = new Set([...ctSeenFeeding].slice(-200));
    localStorage.setItem('ct_seen_feeding', JSON.stringify([...ctSeenFeeding]));
  }catch(_){ /* Pi unreachable — the Pi's own cron still records the alert */ }
}

// Ask for notification permission on the first real user click (browsers
// reject the request if it isn't triggered by a gesture).
document.addEventListener('click', function askOnce(){
  if('Notification' in window && Notification.permission === 'default'){
    Notification.requestPermission().catch(()=>{});
  }
  document.removeEventListener('click', askOnce);
}, { once:true });

// The ringing feeding alarm (feeding-alarm.js) replaces the old silent 2-minute poll.
// It starts after sign-in and also covers desktop/phone notifications.
