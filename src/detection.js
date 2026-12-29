// plate auto-detection: rollout gate, the detect button and turning model hits
// into plates
import { ANNOTATE, state } from "./state.js";
import { $, anStatus } from "./dom.js";
import { doc } from "./document.js";
import { scheduleRender, refreshUi, onUiRefresh } from "./render.js";
import { insideQuad } from "./geometry.js";
import { checkpoint, pristine } from "./history.js";
import { addPlates, replacePlates } from "./plates.js";
import { detectPlate, detectorReady } from "./detect.js";

// detection feature rollout. flip DETECT_PHASE as the product launches; with the
// phase off the app leads straight into marking by hand. NOTE: only "soon" (off)
// and "free" (open) are enforced today. "limited" (N free uses, account/IP based)
// and "paid" (premium: presets, saved plate, purchase) are placeholders - the usage
// metering / billing / preset storage behind them is not built yet.
const DETECT_PHASE = "free";   // soon | free | limited | paid
const PHASES = { soon:false, free:true, limited:true, paid:false };
export const phaseOn = () => PHASES[DETECT_PHASE];
// detection is always live in the labelling harness (?annotate), independent of the
// public rollout phase; gate the detect button + preload on this, not phaseOn alone,
// else #autodetect stays disabled in annotate and the harness waitDetect() polls 20s
export const detectOn = () => phaseOn() || ANNOTATE;

// auto-detect the plate and drop a 4-corner suggestion the user can fine-tune
let detecting=false;
let detector="loading";   // pose model: loading | ready | missing
let stale=false;   // another image arrived while the model was busy: that result is void
let outcome=null;  // how the last run on this image ended, when it added nothing: none | nothing-new | failed
export const detectionBusy = () => detecting;
export const canDetect = () => detector==="ready" && detectOn();
// nothing automatic to expect: the phase is off or the model file is not there
export const detectionOff = () => !detectOn() || detector==="missing";
export const detectionOutcome = () => outcome;
export const forgetOutcome = () => { outcome=null; };
// annotate shows a found-count badge; registered there so this module stays ui-agnostic
let onFound = () => {};
export const setFoundHandler = fn => { onFound=fn; };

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
  detecting=true; stale=false; outcome=null; refreshUi();
  if(!(await detectorReady())){ detecting=false; detector="missing"; refreshUi(); return; }
  detector="ready"; stale=false;   // whatever arrived while the model loaded is the photo in doc by now
  anStatus("Suche Kennzeichen …");
  const t0=performance.now();
  const done=(result,msg)=>{ detecting=false; outcome=result; window.__bbLog?.("detect total", performance.now()-t0);
    anStatus(msg); refreshUi(); };
  try{
    const r=await detectPlate(doc);
    if(stale){ detecting=false; return autoDetect(); }
    if(!r||!r.length){ done("none","Kein Kennzeichen gefunden"); if(ANNOTATE) onFound(0); return; }
    const before=state.plates.length, n=applyDetections(r);
    if(ANNOTATE){ onFound(n); anStatus(`${n} Kennzeichen gefunden, Ecken prüfen`); }
    if(ANNOTATE || state.plates.length>before) done(null,"Vorschlag gesetzt, Ecken prüfen");
    else done("nothing-new","Keine weiteren Kennzeichen gefunden");
  }catch(e){ console.error(e); done("failed","Erkennung fehlgeschlagen"); }
}

export function initDetection(){
  $("#autodetect").addEventListener("click",autoDetect);
  // the bb-trainer harness waits on this button: disabled while a run is under way
  onUiRefresh(()=>{ $("#autodetect").disabled = !canDetect() || !state.NW || detecting; });
  // only load a model when the feature is active
  if(detectOn()) detectorReady().then(ok=>{ detector=ok ? "ready" : "missing"; refreshUi(); });
  else refreshUi();
}
