/* CrabTrack crabs: a few small, natural-colored crabs scuttle along the four edges of every page.
   Purely decorative: no pointer events, hidden from assistive tech, off when reduced motion is
   requested, hidden when printing. Include on any page.
   Interaction: hover a crab and it stops and waves its claws; click it and it hops, says something
   and scuttles off. If the page defines window.crabFeedHint() (returns {text,click} or null) the
   crabs also nudge you when feeding is due, and clicking that bubble runs click(). */
(function(){
  'use strict';
  if(window.__crabRoam)return;window.__crabRoam=true;
  try{if(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches)return;}catch(e){}
  const SIZE=26, EDGE=2, BH=SIZE*42/64;          // body width, gap to the screen edge, body height
  const EDGES=['bottom','top','left','right','bottom','top','left','right'];   // 2 crabs per edge
  // natural crab colours: shore-crab green, mud-crab brown, rock-crab red, sand, blue-swimmer slate, ghost-crab tan
  const COLORS=['#B5532F','#8A5A3B','#C9663D','#7F8F57','#5F7390','#C9A27A','#9C4B3A','#6B5A44'];
  const SVG=col=>'<svg class="cr-body" viewBox="0 0 64 42" width="'+SIZE+'" height="'+BH.toFixed(1)+'" xmlns="http://www.w3.org/2000/svg">'+
    '<g stroke="'+col+'" stroke-width="3.2" stroke-linecap="round" fill="none">'+
    '<path class="leg la" d="M17 27 L8 32 L6 38"/><path class="leg lb" d="M20 30 L13 36 L12 40"/>'+
    '<path class="leg la" d="M47 27 L56 32 L58 38"/><path class="leg lb" d="M44 30 L51 36 L52 40"/>'+
    '</g>'+
    '<g class="claw cl"><path d="M18 19 L9 13" stroke="'+col+'" stroke-width="3.2" stroke-linecap="round" fill="none"/><circle cx="7" cy="11" r="5" fill="'+col+'"/></g>'+
    '<g class="claw cr2"><path d="M46 19 L55 13" stroke="'+col+'" stroke-width="3.2" stroke-linecap="round" fill="none"/><circle cx="57" cy="11" r="5" fill="'+col+'"/></g>'+
    '<ellipse cx="32" cy="25" rx="19" ry="12" fill="'+col+'"/>'+
    '<ellipse cx="32" cy="22" rx="12" ry="6" fill="#fff" opacity=".13"/>'+
    '<line x1="26" y1="15" x2="26" y2="10" stroke="'+col+'" stroke-width="2"/><line x1="38" y1="15" x2="38" y2="10" stroke="'+col+'" stroke-width="2"/>'+
    '<circle cx="26" cy="9" r="3" fill="#fff"/><circle cx="38" cy="9" r="3" fill="#fff"/>'+
    '<circle cx="26" cy="9" r="1.4" fill="#1a1a1a"/><circle cx="38" cy="9" r="1.4" fill="#1a1a1a"/></svg>';
  const css='#crab-roam{position:fixed;inset:0;pointer-events:none;z-index:60;overflow:hidden}'+
    '#crab-roam .cr{position:absolute;left:0;top:0;will-change:transform;opacity:.9;transform-origin:50% 50%;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.4))}'+
    '#crab-roam .cr-body{display:block}'+
    '#crab-roam .cr.walk .cr-body{animation:crBob .16s ease-in-out infinite}'+
    '#crab-roam .leg{transform-box:fill-box;transform-origin:top center}'+
    '#crab-roam .cr.walk .la{animation:crLegA .14s ease-in-out infinite}'+
    '#crab-roam .cr.walk .lb{animation:crLegB .14s ease-in-out infinite}'+
    '@keyframes crBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-.8px)}}'+
    '@keyframes crLegA{0%,100%{transform:rotate(-10deg)}50%{transform:rotate(10deg)}}'+
    '@keyframes crLegB{0%,100%{transform:rotate(10deg)}50%{transform:rotate(-10deg)}}'+
    '#crab-roam .cr::after{content:"";position:absolute;inset:-9px;pointer-events:auto;cursor:pointer}'+
    '#crab-roam .claw{transform-box:view-box}'+
    '#crab-roam .claw.cl{transform-origin:18px 19px}#crab-roam .claw.cr2{transform-origin:46px 19px}'+
    '#crab-roam .cr.wave .cl{animation:crClawL .2s ease-in-out infinite alternate}'+
    '#crab-roam .cr.wave .cr2{animation:crClawR .2s ease-in-out infinite alternate}'+
    '#crab-roam .cr .cr-body.hop{animation:crHop .42s ease-out}'+
    '#crab-roam .cr:hover{opacity:1}'+
    '@keyframes crClawL{from{transform:rotate(-8deg)}to{transform:rotate(-38deg)}}'+
    '@keyframes crClawR{from{transform:rotate(8deg)}to{transform:rotate(38deg)}}'+
    '@keyframes crHop{0%{transform:translateY(0) scale(1)}35%{transform:translateY(-11px) scale(1.18)}70%{transform:translateY(0) scale(.94)}100%{transform:translateY(0) scale(1)}}'+
    '.cr-bubble{position:fixed;z-index:61;pointer-events:none;white-space:nowrap;font:600 12px/1 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;color:#EAF1F8;background:rgba(15,26,45,.96);border:1px solid rgba(148,170,200,.3);border-radius:10px;padding:7px 11px;box-shadow:0 8px 20px -8px rgba(0,0,0,.7);animation:crPop .22s ease-out}'+
    '.cr-bubble.act{pointer-events:auto;cursor:pointer;border-color:#F59E0B;color:#FDE68A}'+
    '.cr-bubble.out{opacity:0;transition:opacity .3s}'+
    '@keyframes crPop{from{opacity:0;transform:translateY(4px) scale(.9)}to{opacity:1;transform:none}}'+
    '@media print{#crab-roam,.cr-bubble{display:none}}';
  const rand=(a,b)=>a+Math.random()*(b-a);
  const ROT={bottom:0,top:180,left:90,right:-90};
  const crabs=[];
  const LINES=['Snap!','Hey, careful!','Hello! \ud83e\udd80','Sideways is the way','Got any snacks?','Tickles!','Boop!','Just passing through','Nice dashboard!'];
  const zoom=()=>{try{return parseFloat(getComputedStyle(document.documentElement).zoom)||1;}catch(e){return 1;}};
  let W=innerWidth/zoom(),H=innerHeight/zoom(),last=0,raf=0;
  const len=c=>(c.edge==='top'||c.edge==='bottom')?W:H;
  const lo=()=>SIZE/2, hi=c=>Math.max(SIZE/2+1,len(c)-SIZE/2);
  function pick(c){
    c.target=rand(lo(),hi(c));
    c.speed=Math.random()<.2?rand(150,210):rand(55,115);   // mostly a steady scuttle, sometimes a dash
    c.pause=0;
  }
  function place(c){
    let cx,cy;
    if(c.edge==='bottom'){cx=c.pos;cy=H-EDGE-BH/2;}
    else if(c.edge==='top'){cx=c.pos;cy=EDGE+BH/2;}
    else if(c.edge==='left'){cx=EDGE+BH/2;cy=c.pos;}
    else{cx=W-EDGE-BH/2;cy=c.pos;}
    c.cx=cx;c.cy=cy;
    c.el.style.transform='translate3d('+(cx-SIZE/2).toFixed(1)+'px,'+(cy-BH/2).toFixed(1)+'px,0) rotate('+ROT[c.edge]+'deg) scaleX('+c.dir+')';
  }
  function hint(){try{return typeof window.crabFeedHint==='function'?window.crabFeedHint():null;}catch(e){return null;}}
  function say(c,text,click){
    if(c.bubble){c.bubble.remove();c.bubble=null;}
    const b=document.createElement('div');b.className='cr-bubble'+(click?' act':'');b.textContent=text;
    document.body.appendChild(b);c.bubble=b;
    const w=b.offsetWidth,h=b.offsetHeight;let x,y;
    if(c.edge==='bottom'){x=c.cx-w/2;y=c.cy-BH/2-10-h;}
    else if(c.edge==='top'){x=c.cx-w/2;y=c.cy+BH/2+10;}
    else if(c.edge==='left'){x=c.cx+BH/2+10;y=c.cy-h/2;}
    else{x=c.cx-BH/2-10-w;y=c.cy-h/2;}
    b.style.left=Math.max(8,Math.min(W-w-8,x))+'px';b.style.top=Math.max(8,Math.min(H-h-8,y))+'px';
    if(click)b.addEventListener('click',()=>{b.remove();try{click();}catch(e){}});
    setTimeout(()=>{b.classList.add('out');setTimeout(()=>{b.remove();if(c.bubble===b)c.bubble=null;},320);},click?5000:1900);
  }
  function hop(c){const b=c.el.firstChild;b.classList.remove('hop');void b.offsetWidth;b.classList.add('hop');setTimeout(()=>b.classList.remove('hop'),450);}
  function flee(c){
    let d=(Math.random()<.5?-1:1)*rand(180,380);
    if(c.pos+d<lo()||c.pos+d>hi(c))d=-d;
    c.target=Math.max(lo(),Math.min(hi(c),c.pos+d));c.speed=rand(300,380);c.pause=0;c.flee=1.4;
    if(!c.walking){c.walking=true;c.el.classList.add('walk');}
  }
  function poke(c){
    const h=hint();
    hop(c);c.el.classList.add('wave');setTimeout(()=>{if(!c.hover)c.el.classList.remove('wave');},1100);
    if(h&&h.text)say(c,h.text,h.click);else say(c,LINES[Math.floor(Math.random()*LINES.length)]);
    flee(c);
  }
  function init(){
    if(!document.body)return;
    const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
    const layer=document.createElement('div');layer.id='crab-roam';layer.setAttribute('aria-hidden','true');
    document.body.appendChild(layer);
    EDGES.forEach((edge,i)=>{
      const el=document.createElement('div');el.className='cr walk';el.innerHTML=SVG(COLORS[i%COLORS.length]);layer.appendChild(el);
      const c={el,edge,pos:0,dir:1,walking:true,pause:rand(0,2)};
      c.pos=rand(lo(),hi(c));pick(c);crabs.push(c);place(c);
      el.addEventListener('mouseenter',()=>{c.hover=true;el.classList.add('wave');});
      el.addEventListener('mouseleave',()=>{c.hover=false;if(!(c.flee>0))el.classList.remove('wave');});
      el.addEventListener('click',e=>{e.stopPropagation();poke(c);});
    });
    addEventListener('resize',()=>{W=innerWidth/zoom();H=innerHeight/zoom();crabs.forEach(c=>{c.pos=Math.min(c.pos,hi(c));});});
    document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelAnimationFrame(raf);raf=0;}else if(!raf){last=0;raf=requestAnimationFrame(tick);}});
    raf=requestAnimationFrame(tick);
    // feeding nudge: while feeding is due, a crab occasionally hops and asks for food
    setInterval(()=>{
      if(document.hidden)return;const h=hint();if(!h||!h.text)return;
      const c=crabs[Math.floor(Math.random()*crabs.length)];hop(c);say(c,h.text,h.click);
    },45000);
  }
  function tick(t){
    const dt=last?Math.min(.05,(t-last)/1000):0;last=t;
    for(const c of crabs){
      if(c.hover){if(c.walking){c.walking=false;c.el.classList.remove('walk');}c.pause=Math.max(c.pause,.4);place(c);continue;}
      if(c.flee>0){c.flee-=dt;if(c.flee<=0)c.el.classList.remove('wave');}
      if(c.pause>0){
        c.pause-=dt;
        if(c.walking){c.walking=false;c.el.classList.remove('walk');}
        if(c.pause<=0){pick(c);c.walking=true;c.el.classList.add('walk');}
      }else{
        const d=c.target-c.pos,ad=Math.abs(d);
        if(ad<2){c.pause=rand(.2,1.6);}
        else{
          if(!(c.flee>0)&&Math.random()<dt*.25)pick(c);                 // change of mind
          c.pos+=Math.sign(d)*Math.min(ad,c.speed*dt);
          c.dir=d>0?1:-1;
        }
      }
      place(c);
    }
    raf=requestAnimationFrame(tick);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
