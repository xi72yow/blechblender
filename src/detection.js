// plate auto-detection: rollout gate, the detect button and turning model hits
// into plates
import { ANNOTATE, state } from "./state.js";
import { $, anStatus } from "./dom.js";
import { doc } from "./document.js";
import { scheduleRender, refreshUi } from "./render.js";
import { insideQuad } from "./geometry.js";
import { checkpoint, pristine } from "./history.js";
import { addPlates, replacePlates } from "./plates.js";
import { detectPlate, detectorReady } from "./detect.js";

// detection feature rollout. flip DETECT_PHASE as the product launches; the
// button text + enabled state follow. NOTE: only "soon" (off) and "free" (open)
// are enforced today. "limited" (N free uses, account/IP based) and "paid"
// (premium: presets, saved plate, purchase) are placeholder labels - the usage
// metering / billing / preset storage behind them is not built yet.
const DETECT_PHASE = "free";   // soon | free | limited | paid
const PHASES = {
  soon:    { on:false, label:"Erkennung: bald verfügbar",     title:"Automatische Kennzeichen-Erkennung kommt bald" },
  free:    { on:true,  label:"Kennzeichen automatisch finden", title:"" },
  limited: { on:true,  label:"Kennzeichen automatisch finden", title:"kostenlos begrenzt nutzbar" },
  paid:    { on:false, label:"Erkennung: Premium",            title:"Premium-Feature, bitte freischalten" },
};
export const phaseOn = () => PHASES[DETECT_PHASE].on;
// detection is always live in the labelling harness (?annotate), independent of the
// public rollout phase; gate the detect button + preload on this, not phaseOn alone,
// else #autodetect stays disabled in annotate and the harness waitDetect() polls 20s
export const detectOn = () => phaseOn() || ANNOTATE;

// auto-detect the plate and drop a 4-corner suggestion the user can fine-tune
let detecting=false, detectorOK=false;   // detectorOK: a pose model has loaded
let stale=false;   // another image arrived while the model was busy: that result is void
export const detectionBusy = () => detecting;
export const canDetect = () => detectorOK && detectOn();
// annotate shows a found-count badge; registered there so this module stays ui-agnostic
let onFound = () => {};
export const setFoundHandler = fn => { onFound=fn; };
// reflect model + phase on the detect button (called on state change, not per-frame,
// so it never clobbers the transient "Suche…" / result messages autoDetect sets)
function applyDetectState(){
  const ad=$("#autodetect");
  if(detectorOK && detectOn()){ ad.textContent="Kennzeichen automatisch finden"; ad.removeAttribute("title"); }
  else { const ph = phaseOn() ? PHASES.soon : PHASES[DETECT_PHASE];   // model missing -> show "soon"
    ad.textContent=ph.label; ph.title ? ad.title=ph.title : ad.removeAttribute("title"); }
  refreshUi();
}
// two quads mark the same plate when either centre lies inside the other
const centre = q => ({ x:q.reduce((a,p)=>a+p.x,0)/4, y:q.reduce((a,p)=>a+p.y,0)/4 });
const samePlate = (a,b) => insideQuad(centre(a),b) || insideQuad(centre(b),a);
// turn model hits into plates (shared by autoDetect and the annotate confidence
// slider) and return the hit count. annotate swaps the list for the hits, the
// app keeps what is there and adds every hit that is not marked yet. on an
// untouched image the result is the baseline undo returns to, later it is a step
export function applyDetections(hits){
  const quads=(hits||[]).map(h=>h.quad);
  const fresh = ANNOTATE ? quads : quads.filter(q=>!state.plates.some(p=>samePlate(p.quad,q)));
  if(ANNOTATE || fresh.length){
    if(!pristine()) checkpoint("detect");
    ANNOTATE ? replacePlates(fresh) : addPlates(fresh);
  }
  scheduleRender();
  return quads.length;
}
export async function autoDetect(){
  if(!state.NW) return;
  if(detecting){ stale=true; return; }
  // the public app respects the rollout phase; the labelling harness (?annotate)
  // always detects, it's the internal tool and the model is present locally
  if(!ANNOTATE && !phaseOn()) return;
  if(!(await detectorReady())){ detectorOK=false; applyDetectState(); return; }
  detectorOK=true;
  const btn=$("#autodetect");
  detecting=true; stale=false; btn.disabled=true; btn.textContent="Suche Kennzeichen…";
  anStatus("Suche Kennzeichen …");
  const t0=performance.now();
  const done=msg=>{ detecting=false; btn.textContent=msg; window.__bbLog?.("detect total", performance.now()-t0);
    anStatus(msg==="Kennzeichen automatisch finden" ? "Vorschlag gesetzt, Ecken prüfen" : msg);
    if(msg!=="Kennzeichen automatisch finden") setTimeout(()=>{ btn.textContent="Kennzeichen automatisch finden"; refreshUi(); },2000);
    else refreshUi(); };
  try{
    const r=await detectPlate(doc);
    if(stale){ stale=false; detecting=false; return autoDetect(); }
    if(!r||!r.length){ done("Kein Kennzeichen gefunden"); if(ANNOTATE) onFound(0); return; }
    const before=state.plates.length, n=applyDetections(r);
    if(ANNOTATE){ onFound(n); anStatus(`${n} Kennzeichen gefunden, Ecken prüfen`); }
    done(ANNOTATE || state.plates.length>before ? "Kennzeichen automatisch finden" : "Keine weiteren Kennzeichen gefunden");
  }catch(e){ console.error(e); done("Erkennung fehlgeschlagen"); }
}

export function initDetection(){
  $("#autodetect").addEventListener("click",autoDetect);
  // set the initial button state; only load a model when the feature is active
  if(detectOn()) detectorReady().then(ok=>{ detectorOK=ok; applyDetectState(); });
  else applyDetectState();
}
