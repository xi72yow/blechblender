// lightweight guided tour: a spotlight on each target and an explaining popover
// beside it; no dependencies. three steps along the way through the app. a step
// lists its targets in order of preference and takes the first that is on screen,
// so the tour reads right on the demo photo and on a photo the user has open
const AUTOSTART = true;        // run the tour by itself on the first visit

const PASTE = "Am Rechner kannst du es auch auf die Seite ziehen oder mit <b>Strg&nbsp;+&nbsp;V</b> einfügen. "
  + "Es bleibt auf deinem Gerät, hochgeladen wird nichts.";
const CARD = "<b>Anpassen</b> öffnet Ecken, Text und Effekt, der Papierkorb nimmt ein Kennzeichen wieder heraus.";
const STEPS = [
  { title:"Foto laden", demo:"empty", views:[
    { sel:"#drop", text:()=>`Mit <b>Foto auswählen</b> öffnest du ein Bild. ${PASTE} Diese Anleitung nimmt ein Beispielfoto.` },
    { sel:"#newPhoto", text:()=>`Mit <b>Neues Foto</b> öffnest du das nächste Bild. ${PASTE}` },
  ] },
  { title:"Ergebnis prüfen", demo:"result", views:[
    { sel:"#plateList", text:()=>api.detects()
      ? `Jedes erkannte Kennzeichen ist schon verdeckt. Schau kurz drauf: ${CARD} Fehlt eines, hilft <b>Selbst markieren</b>.`
      : `Du tippst die vier Ecken des Kennzeichens an, danach ist es verdeckt. ${CARD} Für ein weiteres: <b>Selbst markieren</b>.` },
    { sel:".panel", text:()=>"Hier steht, was im Foto verdeckt ist. "
      + (api.detects() ? "Die Erkennung übernimmt jedes Kennzeichen, das sie findet, ein fehlendes markierst du selbst mit vier Ecken. "
                       : "Tippe die vier Ecken eines Kennzeichens an, dann ist es verdeckt. ")
      + "Jedes lässt sich danach anpassen oder wieder herausnehmen." },
  ] },
  { title:"Herunterladen", demo:"result", views:[
    { sel:"#download", text:()=>"<b>Bild herunterladen</b> speichert das Foto als JPEG, mit verdeckten Kennzeichen und ohne Standortdaten. "
      + "Ist noch kein Kennzeichen verdeckt, fragt der Knopf vorher nach." },
  ] },
];

const store = {
  seen(){ try{ return !!localStorage.getItem("bb_tour_seen"); }catch(e){ return false; } },
  mark(){ try{ localStorage.setItem("bb_tour_seen","1"); }catch(e){} },
};

let root=null, idx=0;
let api={}, demoActive=false;

const visible = el => { if(!el) return false; const r=el.getBoundingClientRect(); return r.width>2 && r.height>2; };
// what a step shows right now: its first target on screen and the text that goes with it
function viewOf(step){
  for(const v of step.views){ const el=document.querySelector(v.sel); if(visible(el)) return { el, text:v.text() }; }
  return { el:null, text:step.views[0].text() };
}

function build(){
  root=document.createElement("div"); root.className="tour-overlay";
  root.innerHTML=`
    <div class="tour-spot"></div>
    <div class="tour-pop" role="dialog" aria-modal="true">
      <button class="tour-x" aria-label="Schliessen">&times;</button>
      <div class="tour-step"></div>
      <h3 class="tour-title"></h3>
      <p class="tour-text"></p>
      <div class="tour-nav">
        <button class="tour-skip">Überspringen</button>
        <button class="tour-prev">Zurück</button>
        <button class="tour-next">Weiter</button>
      </div>
    </div>`;
  document.body.appendChild(root);
  root.querySelector(".tour-x").onclick=end;
  root.querySelector(".tour-skip").onclick=end;
  root.querySelector(".tour-prev").onclick=()=>go(idx-1);
  root.querySelector(".tour-next").onclick=()=>go(idx+1);
  window.addEventListener("keydown",onKey,true);
  window.addEventListener("resize",reposition);
}
function onKey(e){
  if(!root) return;
  if(e.key==="Escape"){ e.preventDefault(); end(); }
  else if(e.key==="ArrowRight"){ e.preventDefault(); if(idx<STEPS.length-1) go(idx+1); }
  else if(e.key==="ArrowLeft"){ e.preventDefault(); if(idx>0) go(idx-1); }
}
// show step i; past the last step the tour is over
function go(i){
  if(i>=STEPS.length) return end();
  idx=i;
  const step=STEPS[idx], last=idx===STEPS.length-1;
  if(demoActive) api.showDemo(step.demo);   // the page follows at once, so the target is known
  const {el,text}=viewOf(step);
  root.querySelector(".tour-step").textContent=`${idx+1} von ${STEPS.length}`;
  root.querySelector(".tour-title").textContent=step.title;
  root.querySelector(".tour-text").innerHTML=text;
  root.querySelector(".tour-prev").style.visibility = idx===0 ? "hidden":"visible";
  root.querySelector(".tour-skip").style.visibility = last ? "hidden":"visible";
  root.querySelector(".tour-next").textContent = last ? "Fertig":"Weiter";
  if(el) el.scrollIntoView({block:"nearest",inline:"nearest",behavior:"auto"});
  requestAnimationFrame(()=>{ if(idx===i) position(el); });
}
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
function position(el){
  if(!root) return;
  const spot=root.querySelector(".tour-spot"), pop=root.querySelector(".tour-pop");
  const vw=window.innerWidth, vh=window.innerHeight, pad=8, gap=12;
  const pw=pop.offsetWidth, ph=pop.offsetHeight;
  if(el){
    const r=el.getBoundingClientRect();
    root.style.background="transparent";
    spot.style.display="block";
    spot.style.left=(r.left-pad)+"px"; spot.style.top=(r.top-pad)+"px";
    spot.style.width=(r.width+2*pad)+"px"; spot.style.height=(r.height+2*pad)+"px";
    // prefer a side with room so the popover doesn't cover the highlight
    const reach=pad+gap;
    const cands=[
      {t:r.bottom+reach,           l:r.left+r.width/2-pw/2, fit:r.bottom+reach+ph<=vh-pad},
      {t:r.top-reach-ph,           l:r.left+r.width/2-pw/2, fit:r.top-reach-ph>=pad},
      {t:r.top+r.height/2-ph/2,    l:r.left-reach-pw,       fit:r.left-reach-pw>=pad},
      {t:r.top+r.height/2-ph/2,    l:r.right+reach,         fit:r.right+reach+pw<=vw-pad},
    ];
    const c=cands.find(x=>x.fit)||cands[0];
    pop.style.left=clamp(c.l,pad,vw-pw-pad)+"px";
    pop.style.top=clamp(c.t,pad,vh-ph-pad)+"px";
  } else {
    // no target on screen (the demo photo failed to load): the text alone, centred
    root.style.background="rgba(0,0,0,.6)";
    spot.style.display="none";
    pop.style.left=((vw-pw)/2)+"px"; pop.style.top=((vh-ph)/2)+"px";
  }
}
function reposition(){ if(root) position(viewOf(STEPS[idx]).el); }
async function start(){
  if(root) return;
  demoActive=!api.hasImage();
  if(demoActive) await api.loadDemo();   // teach on a demo photo
  else api.leaveAdjust();                // the user's photo: its overview has the targets
  if(root) return;   // guard: started twice during the async load
  build(); go(0);
}
function end(){
  if(!root) return;
  window.removeEventListener("keydown",onKey,true);
  window.removeEventListener("resize",reposition);
  root.remove(); root=null; store.mark();
  if(demoActive) api.showDemo("empty");
  demoActive=false;
}

export function initTour(bridge){
  api=bridge;
  document.querySelector("#tourBtn").addEventListener("click",start);
  if(AUTOSTART && !store.seen()) setTimeout(start,700);
}
