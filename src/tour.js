// lightweight guided tour; dark overlay with a spotlight on each target and
// an explaining popover; no dependencies. steps fall back to a secondary
// selector when the primary target is not visible, and a step whose target is
// not on screen at all is skipped.
const STEPS = [
  { title:"Willkommen",
    text:"In wenigen Schritten machst du Kennzeichen auf deinen Fotos unkenntlich, komplett im Browser. Dein Bild wird nie hochgeladen.", demo:"none" },
  { sel:"#drop", fallback:".stage", title:"1 · Foto laden",
    text:"Zieh ein Bild hierher, klick auf <b>Bild auswählen</b> oder füg es mit <b>Strg&nbsp;+&nbsp;V</b> aus der Zwischenablage ein. Wir nehmen für diese Tour ein Beispielfoto.", demo:"none" },
  { sel:"#modes", title:"2 · Effekt wählen",
    text:"Schwarzer <b>Balken</b>, weiche <b>Unschärfe</b> oder ein täuschend echtes <b>Dummy-Kennzeichen</b>.", demo:"none" },
  { sel:"#plateField", title:"Kennzeichen gestalten",
    text:"Land, Vorder- oder Rückseite mit TÜV, eigener Text, optionaler Halter mit Aufdruck, dazu Licht und Patina, damit sich das Schild ins Foto einfügt.", demo:"none" },
  { sel:".stage", id:"corners", title:"3 · Die vier Ecken setzen",
    text:"Tippe im Bild nacheinander die Ecken des Kennzeichens an: oben-links, oben-rechts, unten-rechts, unten-links. Jede Ecke bleibt danach frei verschiebbar. Schau zu:", demo:"animate" },
  { sel:"#zoomctl", fallback:".stage", title:"Genau arbeiten",
    text:"Zoom per Buttons, Mausrad oder zwei Fingern. Auf leerer Fläche ziehen verschiebt den Ausschnitt, so triffst du jede Ecke exakt.", demo:"all" },
  { sel:"#addPlate", title:"4 · Weitere Kennzeichen",
    text:"Der Effekt liegt sofort auf dem Kennzeichen und bleibt bis zum Speichern änderbar. Für ein weiteres Kennzeichen hier klicken (oder <b>Enter</b>) und dessen Ecken setzen. Ein Klick in ein Kennzeichen wählt es wieder aus.", demo:"all" },
  { sel:".btn-2", title:"Korrigieren",
    text:"Einzelne Schritte rückgängig machen (<b>Strg&nbsp;+&nbsp;Z</b>), wiederholen oder mit <b>Alles zurück</b> zum Ausgangsstand.", demo:"all" },
  { sel:"#download", title:"5 · Speichern",
    text:"Lade das fertige Bild als JPEG herunter. Fertig!", demo:"all" },
];

const store = {
  seen(){ try{ return !!localStorage.getItem("bb_tour_seen"); }catch(e){ return false; } },
  mark(){ try{ localStorage.setItem("bb_tour_seen","1"); }catch(e){} },
};

let root=null, idx=0, walk=0;
let api={}, demoActive=false;

const visible = el => { if(!el) return false; const r=el.getBoundingClientRect(); return r.width>2 && r.height>2; };
function targetFor(step){
  let el = step.sel ? document.querySelector(step.sel) : null;
  if(el && !visible(el) && step.fallback) el = document.querySelector(step.fallback);
  return (el && visible(el)) ? el : null;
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
  root.querySelector(".tour-prev").onclick=()=>go(idx-1,-1);
  root.querySelector(".tour-next").onclick=()=>go(idx+1);
  window.addEventListener("keydown",onKey,true);
  window.addEventListener("resize",reposition);
}
function onKey(e){
  if(!root) return;
  if(e.key==="Escape"){ e.preventDefault(); end(); }
  else if(e.key==="ArrowRight"){ e.preventDefault(); if(idx<STEPS.length-1) go(idx+1); }
  else if(e.key==="ArrowLeft"){ e.preventDefault(); if(idx>0) go(idx-1,-1); }
}
const frame = () => new Promise(r=>requestAnimationFrame(r));
// show step i, or the nearest one in direction dir that has its target on screen.
// past the last step the tour is over; the first step has no target and always shows
async function go(i, dir=1){
  const mine=++walk;
  for(;; i+=dir){
    if(i>=STEPS.length) return end();
    const step=STEPS[i];
    if(demoActive && api.showPoints) api.showPoints(step.demo||"none");
    await frame();               // the page follows the demo state, then the target is known
    if(!root || mine!==walk) return;
    const el=targetFor(step);
    if(el || !step.sel || i===0) return show(i,el);
  }
}
function show(i, el){
  idx=i;
  const step=STEPS[idx];
  root.querySelector(".tour-step").textContent=`${idx+1} / ${STEPS.length}`;
  root.querySelector(".tour-title").textContent=step.title;
  root.querySelector(".tour-text").innerHTML=step.text;
  root.querySelector(".tour-prev").style.visibility = idx===0 ? "hidden":"visible";
  root.querySelector(".tour-next").textContent = idx===STEPS.length-1 ? "Fertig":"Weiter";
  if(el) el.scrollIntoView({block:"center",inline:"nearest",behavior:"auto"});
  requestAnimationFrame(()=>position(el));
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
    const cands=[
      {t:r.bottom+gap,             l:r.left+r.width/2-pw/2, fit:r.bottom+gap+ph<=vh-pad},
      {t:r.top-gap-ph,             l:r.left+r.width/2-pw/2, fit:r.top-gap-ph>=pad},
      {t:r.top+r.height/2-ph/2,    l:r.left-gap-pw,         fit:r.left-gap-pw>=pad},
      {t:r.top+r.height/2-ph/2,    l:r.right+gap,           fit:r.right+gap+pw<=vw-pad},
    ];
    const c=cands.find(x=>x.fit)||cands[0];
    pop.style.left=clamp(c.l,pad,vw-pw-pad)+"px";
    pop.style.top=clamp(c.t,pad,vh-ph-pad)+"px";
  } else {
    root.style.background="rgba(0,0,0,.6)";
    spot.style.display="none";
    pop.style.left=((vw-pw)/2)+"px"; pop.style.top=((vh-ph)/2)+"px";
  }
}
function reposition(){ if(root) position(targetFor(STEPS[idx])); }
async function start(){
  if(root) return;
  demoActive=false;
  if(api.hasImage && !api.hasImage() && api.loadDemo){   // teach on a demo image
    demoActive=true; await api.loadDemo();
  }
  if(root) return;   // guard: ended during async load
  build(); go(0);
}
function end(){
  if(!root) return;
  window.removeEventListener("keydown",onKey,true);
  window.removeEventListener("resize",reposition);
  root.remove(); root=null; store.mark();
  if(demoActive && api.clearDemo) api.clearDemo();
  demoActive=false;
}

export function initTour(bridge){
  api=bridge||{};
  // with auto-detection live the corners are already on the plate when the user
  // drops a photo, so telling them to tap four corners contradicts what they see
  if(api.detects?.()){
    const s=STEPS.find(x=>x.id==="corners");
    if(s){
      s.title="3 · Die Ecken prüfen";
      s.text="Die vier Ecken des Kennzeichens werden <b>automatisch vorgeschlagen</b>. "
        + "Prüf sie kurz und zieh sie bei Bedarf nach, jede Ecke bleibt frei verschiebbar. "
        + "Wurde nichts gefunden, tippst du sie selbst an: oben-links, oben-rechts, "
        + "unten-rechts, unten-links. Schau zu:";
    }
  }
  const btn=document.querySelector("#tourBtn");
  if(btn) btn.addEventListener("click",start);
  if(!store.seen()) setTimeout(start,700);   // auto-run on first visit
}
