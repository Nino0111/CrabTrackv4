/* CrabTrack Weight Monitoring add-on.
   Live values (dashboard dropdown only) are sourced from the Pi node heartbeat (/api/data -> nodes).
   Scheduled captures are read-only from Firebase weight_history.
   This file never writes, synthesizes, or substitutes weight records. */
(function(){
  'use strict';
  const ids=Array.from({length:(window.CTFarm&&CTFarm.count)||10},(_,i)=>`C${String(i+1).padStart(2,'0')}`);
  const $=id=>document.getElementById(id);
  const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const validWeight=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=10000;
  const localDate=()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
  const fmtTime=v=>{
    if(v==null||v==='')return 'Time not stored';
    const d=new Date(v);
    if(!Number.isNaN(d.getTime()))return new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:true}).format(d);
    return String(v);
  };
  const fmtDate=v=>{
    if(!v)return '—';
    const d=new Date(String(v).length===10?`${v}T12:00:00`:v);
    return Number.isNaN(d.getTime())?String(v):new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',day:'2-digit',month:'short',year:'numeric'}).format(d);
  };
  // ── Live weight data provider (used by the dashboard dropdown only) ──
  // The Weight Monitoring page no longer shows live weights. This keeps the
  // heartbeat-verified live values available as window.CrabLiveWeights.
  const liveState={weights:{},online:false,checkedAt:null,source:'none'};
  function extractNodeWeight(node){
    const p=node&&node.lastPayload||{};
    let v=p.weight??p.weight_g??p.grams;
    if(!validWeight(v)&&Array.isArray(p.weights))v=p.weights[0];
    return validWeight(v)?Number(v):null;
  }
  function compartmentForNode(n){
    const p=n.lastPayload||{};
    if(/^C\d{2}$/.test(p.compartment||'')&&ids.includes(p.compartment))return p.compartment;
    const m=String(n.nodeId||'').match(/^(?:weight|node)(\d{1,2})$/i);
    if(m&&Number(m[1])>=1&&Number(m[1])<=ids.length)return `C${String(Number(m[1])).padStart(2,'0')}`;
    if(Number.isInteger(p.weight_offset)){
      const arr=Array.isArray(p.weights)?p.weights:[p.weight??p.weight_g];
      if(arr.length===1)return `C${String(p.weight_offset+1).padStart(2,'0')}`;
    }
    return null;
  }
  // Boards that write no timestamp count as live while their value keeps changing.
  const track={};
  function applyChangeLiveness(out){
    ids.forEach(c=>{
      const r=out[c];
      if(!r||r.weight===null&&r.raw===undefined)return;
      const raw=r.raw;
      if(raw===undefined||raw===null)return;
      const t=track[c];
      if(!t){track[c]={sig:String(raw),changedAt:null};return}
      if(t.sig!==String(raw)){t.sig=String(raw);t.changedAt=Date.now();}
      if(!r.online&&t.changedAt&&Date.now()-t.changedAt<=60000&&liveNum(raw)){
        r.weight=Number(raw);r.online=true;r.lastSeen=new Date(t.changedAt).toISOString();
      }
    });
  }
  function notifyLive(){try{if(typeof window.onLiveWeights==='function')window.onLiveWeights(liveState);}catch(e){console.warn(e);}}
  const liveNum=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
  async function fillFromFirebase(out){
    try{
      const db=await firebaseReady();
      const snap=await db.ref('/crab_monitor/weights').once('value');
      const values=snap.val()||{},now=Date.now();
      ids.forEach(c=>{
        if(out[c]&&out[c].online)return;
        const v=values[c]&&typeof values[c]==='object'?values[c]:{weight:values[c]};
        const raw=v.weight??v.weight_g??v.grams??v.value;
        let stamp=v.updated_at??v.updatedAt??v.timestamp??v.ts??null;
        if(typeof stamp==='number'&&stamp<1000000000000)stamp*=1000;
        else if(typeof stamp==='string'&&!/^\d+$/.test(stamp)){const parsed=Date.parse(stamp);stamp=Number.isNaN(parsed)?null:parsed;}
        else if(typeof stamp==='string')stamp=Number(stamp)*(Number(stamp)<1000000000000?1000:1);
        // Match the previous website's live-weight behavior: read the current
        // Firebase /crab_monitor/weights value even when the ESP32 does not
        // publish a timestamp. If a timestamp exists, retain it for display;
        // an explicit online:false still marks the node offline.
        const hasValue=liveNum(raw)&&Number(raw)>=0&&Number(raw)<=10000;
        const fresh=hasValue&&v.online!==false&&(
          !Number.isFinite(stamp) ||
          (now-stamp>=-5000&&now-stamp<=30000)
        );
        out[c]={weight:fresh?Number(raw):null,online:fresh,lastSeen:Number.isFinite(stamp)?new Date(stamp).toISOString():null,raw:hasValue?raw:undefined};
      });
      liveState.source=liveState.source==='pi'?'pi+firebase':'firebase';
    }catch(fbError){ if(liveState.source!=='pi')liveState.source='none'; }
  }
  async function loadLive(){
    const base=(window.cfg&&cfg.piApi||localStorage.getItem('pi_api_url')||'http://crabtrackpi.local:3000').replace(/\/+$/,'');
    const out={};ids.forEach(c=>out[c]={weight:null,online:false,lastSeen:null});
    try{
      const res=await fetch(base+'/api/data',{cache:'no-store',signal:AbortSignal.timeout(5000)});
      if(!res.ok)throw Error(`Pi API HTTP ${res.status}`);
      const data=await res.json();
      const live={};
      (Array.isArray(data.nodes)?data.nodes:[]).forEach(n=>{
        const c=compartmentForNode(n);if(!c)return;
        live[c]={node:n,weight:extractNodeWeight(n)};
      });
      ids.forEach((c,i)=>{
        if(!live[c]&&Array.isArray(data.weights)&&validWeight(data.weights[i])){
          const node=(data.nodes||[]).find(n=>compartmentForNode(n)===c);
          if(node)live[c]={node,weight:Number(data.weights[i])};
        }
      });
      ids.forEach(c=>{
        const item=live[c],n=item&&item.node;
        const seenAt=n&&n.lastSeen?Date.parse(n.lastSeen):NaN;
        const fresh=!!(n&&n.online&&Number.isFinite(seenAt)&&Date.now()-seenAt>=-5000&&Date.now()-seenAt<=30000);
        out[c]={weight:fresh&&item.weight!==null?item.weight:null,online:fresh,lastSeen:n&&n.lastSeen||null,raw:item&&item.weight!==null&&item.weight!==undefined?item.weight:undefined};
      });
      liveState.source='pi';
    }catch(piError){liveState.source='none';}
    if(ids.some(c=>!out[c].online))await fillFromFirebase(out);
    applyChangeLiveness(out);
    liveState.weights=out;liveState.checkedAt=Date.now();
    notifyLive();
  }
  window.CrabLiveWeights={get:()=>liveState,refresh:loadLive};
  function captureFields(raw,date,comp,key,path){
    const item=raw&&typeof raw==='object'?raw:{weight_g:raw};
    const wr=item.weight_g??item.weight??item.grams??item.value??item.weightGrams??item.mass_g??item.mass;
    const dateValue=item.date||item.capture_date||item.captureDate||date;
    const captured=item.captured_at??item.capturedAt??item.timestamp??item.created_at??item.createdAt??item.time_captured??item.time??null;
    const sched=item.scheduled_time??item.scheduledTime??item.schedule_time??item.scheduleTime??item.time_scheduled??null;
    const status=item.status||(item.online===false||item.valid===false?'Offline/invalid':(validWeight(wr)?'Saved':'Weight missing'));
    const rawNum=(wr!==null&&wr!==undefined&&wr!==''&&Number.isFinite(Number(wr)))?Number(wr):null;
    return {comp:item.compartment||item.node||item.compartment_id||comp,raw:rawNum,weight:validWeight(wr)?Number(wr):null,date:String(dateValue),captured,sched,status,key:String(key??''),path};
  }
  async function firebaseReady(){
    if(typeof initFirebaseSDK!=='function')throw Error('CrabTrack Firebase SDK is not initialized.');
    const ready=await initFirebaseSDK();
    if(!ready||typeof firebaseDb==='undefined'||!firebaseDb)throw Error('Firebase connection is not ready. Check the existing CrabTrack Firebase configuration and authentication.');
    return firebaseDb;
  }
  async function loadCaptured(){
    const start=$('wmFrom').value,end=$('wmTo').value,selected=$('wmComp').value;
    if(!start||!end||start>end){$('wmCapturedStatus').textContent='Choose a valid date range.';return;}
    const dayCount=(Date.parse(end+'T12:00:00')-Date.parse(start+'T12:00:00'))/86400000+1;
    if(dayCount>366){$('wmCapturedStatus').textContent='Choose a date range of 366 days or less.';return;}
    $('wmLoadCaptured').disabled=true;
    $('wmCapturedStatus').textContent='Reading saved scheduled captures from Firebase…';
    $('wmCapturedRows').innerHTML='<div class="wm-empty">Loading saved records…</div>';
    try{
      const db=await firebaseReady(), records=[], targets=selected==='ALL'?ids:[selected];
      const cursor=new Date(start+'T12:00:00'), last=new Date(end+'T12:00:00'), dates=[];
      while(cursor<=last){dates.push(`${cursor.getFullYear()}-${String(cursor.getMonth()+1).padStart(2,'0')}-${String(cursor.getDate()).padStart(2,'0')}`);cursor.setDate(cursor.getDate()+1);}
      const requests=[];
      for(const c of targets)for(const d of dates)requests.push((async()=>{
        const snap=await db.ref(`/crab_monitor/weight_history/${c}/${d}`).once('value');
        let v=snap.val();
        if(v==null){
          const alt=await db.ref(`/crab_monitor/weight_history/${c}`).once('value');
          const all=alt.val();if(all&&typeof all==='object')v=all[d]??all[d.replaceAll('-','')]??null;
        }
        return {c,d,v};
      })());
      const results=await Promise.all(requests);
      const seen=new Set();
      results.forEach(({c,d,v})=>{
        if(v==null)return;
        const hasWeight=x=>x&&typeof x==='object'&&['weight_g','weight','grams','value','weightGrams','mass_g','mass'].some(k=>x[k]!==undefined);
        let entries=[];
        if(hasWeight(v)||typeof v==='number'||typeof v==='string')entries=[['',v]];
        else if(typeof v==='object')entries=Object.entries(v).filter(([,x])=>x!==null);
        entries.forEach(([key,raw])=>{
          const rec=captureFields(raw,d,c,key,`/crab_monitor/weight_history/${c}/${d}`);
          const identity=`${rec.path}/${key}`;
          if(seen.has(identity))return;seen.add(identity);
          records.push(rec);
        });
      });
      records.sort((a,b)=>a.comp.localeCompare(b.comp)||String(a.date).localeCompare(String(b.date))||String(a.captured||'').localeCompare(String(b.captured||'')));
      renderCaptured(records,start,end);
      $('wmCapturedStatus').textContent=`${records.length} saved record${records.length===1?'':'s'} · ${start===end?start:start+' to '+end} · refreshed ${new Date().toLocaleTimeString('en-PH')}`;
    }catch(e){
      $('wmCapturedRows').innerHTML='<div class="wm-empty">Unable to load saved captures.</div>';
      $('wmCapturedStatus').textContent='Captured history unavailable: '+e.message;
    }finally{$('wmLoadCaptured').disabled=false;}
  }
  // ── Latest scheduled capture per compartment (feeds the dashboard's "Captured weight" view) ──
  // Reads the newest date node under /crab_monitor/weight_history/Cxx and takes its newest entry,
  // so the overview always matches what the Weight Monitoring table shows for that day.
  const capturedState={loaded:false,weights:{},records:{},latest:null,checkedAt:null,pickDate:'',missing:false};
  const hasWeightField=x=>x&&typeof x==='object'&&['weight_g','weight','grams','value','weightGrams','mass_g','mass'].some(k=>x[k]!==undefined);
  const bestOf=(date,v,c,stamp)=>{
    const entries=(hasWeightField(v)||typeof v!=='object')?[['',v]]:Object.entries(v).filter(([,x])=>x!==null);
    let best=null;
    entries.forEach(([key,raw])=>{const r=captureFields(raw,date,c,key,'');if(!best||stamp(r)>stamp(best))best=r;});
    return best;
  };
  async function loadLatestCaptured(){
    try{
      const db=await firebaseReady();
      const stamp=r=>String(r.date)+' '+String(r.captured||'');
      const pick=capturedState.pickDate||'';           // '' = newest saved capture; 'YYYY-MM-DD' = that day only
      const out={},recs={};
      await Promise.all(ids.map(async c=>{
        let date=null,v=null;
        if(pick){
          // History may be keyed 2026-11-21 or 20261121; try both.
          for(const k of [pick,pick.replace(/-/g,'')]){
            const val=(await db.ref(`/crab_monitor/weight_history/${c}/${k}`).once('value')).val();
            if(val!=null){date=k;v=val;break;}
          }
          if(v==null)return;
        }else{
          const snap=await db.ref(`/crab_monitor/weight_history/${c}`).orderByKey().limitToLast(1).once('value');
          const node=snap.val();if(!node||typeof node!=='object')return;
          date=Object.keys(node)[0];v=node[date];if(v==null)return;
        }
        const best=bestOf(date,v,c,stamp);
        if(best){recs[c]=best;out[c]=best.weight;}
      }));
      const newest=Object.values(recs).sort((x,y)=>stamp(y).localeCompare(stamp(x)))[0];
      capturedState.latest=newest?{date:fmtDate(newest.date),time:fmtTime(newest.captured)}:null;
      capturedState.missing=!!pick&&!newest;
      capturedState.weights=out;capturedState.records=recs;capturedState.loaded=true;capturedState.checkedAt=Date.now();
      try{if(typeof window.onCapturedWeights==='function')window.onCapturedWeights(capturedState);}catch(e){console.warn(e);}
    }catch(e){/* keep previous values; dashboard falls back to its stored weight */}
  }
  // Dashboard date picker: show the captures saved on one chosen day ('' = back to the latest capture).
  function setCapturedDate(d){
    capturedState.pickDate=/^\d{4}-\d{2}-\d{2}$/.test(d||'')?d:'';
    return loadLatestCaptured();
  }
  // Full saved capture history for one compartment (used by the detail page chart and log).
  async function loadCaptureHistory(c){
    const db=await firebaseReady();
    const all=(await db.ref(`/crab_monitor/weight_history/${c}`).once('value')).val()||{};
    const hasWeight=x=>x&&typeof x==='object'&&['weight_g','weight','grams','value','weightGrams','mass_g','mass'].some(k=>x[k]!==undefined);
    const rows=[];
    Object.entries(all).forEach(([d,v])=>{
      if(v==null)return;
      const entries=(hasWeight(v)||typeof v!=='object')?[['',v]]:Object.entries(v).filter(([,x])=>x!==null);
      entries.forEach(([key,raw])=>{
        const r=captureFields(raw,d,c,key,'');
        if(r.weight===null)return;
        rows.push({date:r.date,time:fmtTime(r.captured),weight:r.weight,note:'Scheduled capture',source:'capture',_cap:String(r.captured||'')});
      });
    });
    rows.sort((a,b)=>String(a.date).localeCompare(String(b.date))||a._cap.localeCompare(b._cap));
    return rows;
  }
  // Every saved capture (all compartments, optional date range) as flat database rows, for the Excel export.
  async function loadExportRows(from,to){
    const db=await firebaseReady();
    const hasWeight=x=>x&&typeof x==='object'&&['weight_g','weight','grams','value','weightGrams','mass_g','mass'].some(k=>x[k]!==undefined);
    const manila=v=>{
      if(v==null||v==='')return '';
      const t=String(v);
      if(/^\d{4}-\d{2}-\d{2}T/.test(t)){
        const d=new Date(t);
        if(!Number.isNaN(d.getTime())){
          const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d).reduce((o,x)=>(o[x.type]=x.value,o),{});
          return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
        }
      }
      return t;
    };
    const rows=[];
    await Promise.all(ids.map(async c=>{
      const all=(await db.ref(`/crab_monitor/weight_history/${c}`).once('value')).val()||{};
      Object.entries(all).forEach(([d,v])=>{
        if(v==null)return;
        const entries=(hasWeight(v)||typeof v!=='object')?[['',v]]:Object.entries(v).filter(([,x])=>x!==null);
        entries.forEach(([key,raw])=>{
          const item=raw&&typeof raw==='object'?raw:{};
          const r=captureFields(raw,d,c,key,`/crab_monitor/weight_history/${c}/${d}`);
          const date=/^\d{8}$/.test(r.date)?`${r.date.slice(0,4)}-${r.date.slice(4,6)}-${r.date.slice(6)}`:r.date;
          if(from&&date<from)return;if(to&&date>to)return;
          rows.push({comp:r.comp,date,sched:item.scheduled_time??item.scheduledTime??item.schedule_time??item.scheduleTime??'',captured:manila(r.captured),weight:r.raw,valid:r.weight!==null,status:String(r.status||''),path:r.path+(key?'/'+key:'')});
        });
      });
    }));
    rows.sort((a,b)=>a.comp.localeCompare(b.comp)||a.date.localeCompare(b.date)||a.captured.localeCompare(b.captured));
    return rows;
  }
  window.CrabCaptured={get:()=>capturedState,refresh:loadLatestCaptured,setDate:setCapturedDate,history:loadCaptureHistory,exportRows:loadExportRows};
  function badge(rec){
    if(!rec)return '<span class="wm-badge none">No record</span>';
    const st=String(rec.status||'').toLowerCase();
    if(rec.weight===null)return '<span class="wm-badge warn">No reading</span>';
    if(st==='captured'||st==='saved')return '<span class="wm-badge ok">Captured</span>';
    return `<span class="wm-badge warn">${esc(rec.status)}</span>`;
  }
  const schedTime=r=>r.sched||'—';
  function capturedAt(r){
    if(r.captured==null||r.captured==='')return '—';
    const d=new Date(r.captured);
    if(/^\d{4}-\d{2}-\d{2}T/.test(String(r.captured))&&!Number.isNaN(d.getTime()))return fmtDate(r.captured)+' · '+fmtTime(r.captured);
    return String(r.captured);
  }
  function weightCell(r){
    if(!r||r.weight===null)return '<td class="w zero">—</td>';
    return `<td class="w${r.weight===0?' zero':''}">${r.weight.toFixed(2)}</td>`;
  }
  function renderCaptured(records,start,end){
    const latest={};
    const stamp=r=>String(r.date)+' '+String(r.captured||'');
    records.forEach(r=>{if(ids.includes(r.comp)&&(!latest[r.comp]||stamp(r)>stamp(latest[r.comp])))latest[r.comp]=r;});
    // Summary
    const have=ids.filter(c=>latest[c]);
    const total=ids.reduce((t,c)=>t+(latest[c]&&latest[c].weight!==null?latest[c].weight:0),0);
    const newest=records.filter(r=>r.captured!=null).sort((x,y)=>String(y.date).localeCompare(String(x.date))||String(y.captured).localeCompare(String(x.captured)))[0];
    $('wmStatCount').innerHTML=`${have.length}<small>of ${ids.length}</small>`;
    $('wmStatTotal').innerHTML=`${(total/1000).toFixed(2)}<small>kg</small>`;
    $('wmStatLast').textContent=newest?`${fmtDate(newest.date)}, ${fmtTime(newest.captured)}`:'No captures yet';
    if(!records.length){$('wmCapturedRows').innerHTML='<div class="wm-empty">No saved capture records for this selection.</div>';return;}
    const groups=[...new Set(records.map(r=>r.comp))].sort();
    $('wmCapturedRows').innerHTML=groups.map(c=>{
      const rows=records.filter(r=>r.comp===c);
      const vals=rows.filter(r=>r.weight!==null);
      const avg=vals.length?(vals.reduce((t,r)=>t+r.weight,0)/vals.length).toFixed(2)+' g':'—';
      const body=rows.map(r=>`<tr><td>${esc(r.date)}</td>${weightCell(r)}<td>${esc(schedTime(r))}</td><td>${esc(capturedAt(r))}</td><td>${badge(r)}</td></tr>`).join('');
      return `<details class="wm-group" open><summary><span class="l">${esc(c)} · ${rows.length} record(s)</span><span class="avg">Average: ${esc(avg)}</span></summary><div class="wm-table-wrap"><table class="wm-table"><thead><tr><th>Date</th><th>Weight (g)</th><th>Scheduled time</th><th>Captured at</th><th>Status</th></tr></thead><tbody>${body}</tbody></table></div></details>`;
    }).join('');
  }
  function init(){
    const today=localDate();$('wmFrom').value=today;$('wmTo').value=today;
    ids.forEach(c=>{const o=document.createElement('option');o.value=c;o.textContent=c;$('wmComp').appendChild(o);});
    $('wmRefresh').addEventListener('click',loadCaptured);
    $('wmLoadCaptured').addEventListener('click',loadCaptured);
    $('wmRefresh').addEventListener('click',loadLatestCaptured);
    // Live heartbeat polling feeds the dashboard's Live/Captured dropdown.
    loadLive();setInterval(()=>{if(document.visibilityState==='visible'&&window.weightView==='live')loadLive();},5000);
    // Initial captured records: today only; no fabricated data is inserted.
    loadCaptured();
    loadLatestCaptured();setInterval(()=>{if(document.visibilityState==='visible')loadLatestCaptured();},30000);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
