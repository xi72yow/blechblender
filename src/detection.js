// plate auto-detection: rollout gate, the detect button and turning model hits
// into the active (and, in annotate, staged) quads
import { ANNOTATE, state } from "./state.js";
import { $, anStatus } from "./dom.js";
import { doc } from "./document.js";
import { scheduleRender, refreshUi } from "./render.js";
import { detectPlate, detectorReady } from "./detect.js";

// detection feature rollout. flip DETECT_PHASE as the product launches; the
// button text + enabled state follow. NOTE: only "soon" (off) and "free" (open)
// are enforced today. "limited" (N free uses, account/IP based) and "paid"
// (premium: presets, saved plate, purchase) are placeholder labels - the usage
// metering / billing / preset storage behind them is not built yet.
const DETECT_PHASE = "free";   // soon | free | limited | paid
const PHASES = {
  soon:    { on:false, label:"Erkennung – bald verfügbar",     title:"Automatische Kennzeichen-Erkennung kommt bald" },
  free:    { on:true,  label:"Kennzeichen automatisch finden", title:"" },
  limited: { on:true,  label:"Kennzeichen automatisch finden", title:"kostenlos begrenzt nutzbar" },
  paid:    { on:false, label:"Erkennung – Premium",            title:"Premium-Feature, bitte freischalten" },
};
export const phaseOn = () => PHASES[DETECT_PHASE].on;
// detection is always live in the labelling harness (?annotate), independent of the
// public rollout phase; gate the detect button + preload on this, not phaseOn alone,
// else #autodetect stays disabled in annotate and the harness waitDetect() polls 20s
export const detectOn = () => phaseOn() || ANNOTATE;

// auto-detect the plate and drop a 4-corner suggestion the user can fine-tune
let detecting=false, detectorOK=false;   // detectorOK: a pose model has loaded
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
// set the active + staged quads from a detection array (shared by autoDetect and
// the annotate confidence slider). returns how many plates were applied.
export function applyDetections(r){
  state.points = (r && r.length) ? r[0].quad.map(p=>({x:p.x,y:p.y})) : [];
  state.stagedPlates = (ANNOTATE && r && r.length) ? r.slice(1).map(d=>d.quad.map(p=>({x:p.x,y:p.y}))) : [];
  scheduleRender();
  return (r && r.length) || 0;
}
export async function autoDetect(){
  if(!state.NW||detecting) return;
  // the public app respects the rollout phase; the labelling harness (?annotate)
  // always detects, it's the internal tool and the model is present locally
  if(!ANNOTATE && !phaseOn()) return;
  if(!(await detectorReady())){ detectorOK=false; applyDetectState(); return; }
  detectorOK=true;
  const btn=$("#autodetect");
  detecting=true; btn.disabled=true; btn.textContent="Suche Kennzeichen…";
  anStatus("Suche Kennzeichen …");
  const t0=performance.now();
  const done=msg=>{ detecting=false; btn.textContent=msg; window.__bbLog?.("detect total", performance.now()-t0);
    anStatus(msg==="Kennzeichen automatisch finden" ? "Vorschlag gesetzt, Ecken prüfen" : msg);
    if(msg!=="Kennzeichen automatisch finden") setTimeout(()=>{ btn.textContent="Kennzeichen automatisch finden"; refreshUi(); },2000);
    else refreshUi(); };
  try{
    const r=await detectPlate(doc);
    if(!r||!r.length){ done("Kein Kennzeichen gefunden"); if(ANNOTATE) onFound(0); return; }
    const n=applyDetections(r);   // first = active quad, rest staged (annotate)
    if(ANNOTATE){ onFound(n); anStatus(`${n} Kennzeichen gefunden, Ecken prüfen`); }
    done("Kennzeichen automatisch finden");
  }catch(e){ console.error(e); done("Erkennung fehlgeschlagen"); }
}

export function initDetection(){
  $("#autodetect").addEventListener("click",autoDetect);
  // set the initial button state; only load a model when the feature is active
  if(detectOn()) detectorReady().then(ok=>{ detectorOK=ok; applyDetectState(); });
  else applyDetectState();
}
