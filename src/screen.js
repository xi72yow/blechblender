// which screen is up and the moves between them. the screen follows from the
// plate list alone; body[data-screen] lets the css show the parts that belong to it
import { ANNOTATE, state } from "./state.js";
import { $, setText, typingIn } from "./dom.js";
import { scheduleRender, onUiRefresh, refreshUi } from "./render.js";
import { detectionBusy, detectionOutcome } from "./detection.js";
import { undo, redo, canUndo, canRedo, pristine } from "./history.js";
import { select, deselect, startMarking, removeActive, numberOf } from "./plates.js";
import { glide, focusQuad, resetView } from "./viewport.js";

export const CORNERS = ["oben links","oben rechts","unten rechts","unten links"];

// empty | search | overview | adjust | mark. without a plate there is nothing to
// look over, so the photo goes straight to marking by hand
export function screen(){
  const {NW,plates,selected,draft,marking}=state;
  if(!NW) return "empty";
  if(selected) return "adjust";
  if(draft.length) return "mark";
  if(detectionBusy()) return "search";
  return marking || !plates.length ? "mark" : "overview";
}

// open one plate for editing and bring it up close
export function adjustPlate(plate){
  select(plate);
  if(!ANNOTATE){ refreshUi(); glide(()=>focusQuad(plate.quad)); }   // the stage has its size once the ui followed
  scheduleRender();
}
function showWhole(){ glide(resetView); scheduleRender(); }
export function finishAdjust(){ deselect(); showWhole(); }
export function markAnother(){ startMarking(); scheduleRender(); }
export function leaveMarking(){ removeActive(); deselect(); showWhole(); }
// remove what is being edited; a removed plate leaves the close-up behind
export function removeCurrent(){
  const plate=!!state.selected;
  if(removeActive() && plate) showWhole();
  scheduleRender();
}
// escape backs out one level: an unfinished marking first, then the screen
function back(){
  if(state.draft.length) removeActive();
  else if(state.selected) finishAdjust();
  else if(state.marking) leaveMarking();
  scheduleRender();
}
// undo and redo bring plates back, not screens: from the overview they stay there
function travel(step){
  const from=ANNOTATE ? null : screen(), was=state.selected;
  if(!step()) return;
  if(from==="overview" && state.selected) deselect();
  if(from){
    refreshUi();
    const now=screen();
    if(now==="adjust" && state.selected.id!==was?.id) glide(()=>focusQuad(state.selected.quad));
    else if(now==="overview" && from!=="overview") glide(resetView);
  }
  scheduleRender();
}

function statusText(s){
  const {plates,selected,draft}=state;
  if(s==="search") return "Suche Kennzeichen";
  if(s==="overview") return `${plates.length} Kennzeichen verdeckt`;
  if(s==="adjust") return `Kennzeichen ${numberOf(selected)} anpassen`;
  if(s==="mark") return (detectionOutcome()==="none" ? "Kein Kennzeichen erkannt. " : "")
    + `Kennzeichen markieren, Ecke ${draft.length+1} von 4: ${CORNERS[draft.length]}`;
  return "";
}
function hintText(s){
  if(s==="adjust") return `Zieh die Ecken, bis das Schild genau sitzt.<small>In der Fläche ziehen verschiebt das ganze Schild.</small>`;
  const n=state.draft.length;
  return `Ecke <b>${n+1} von 4</b>: tippe <b>${CORNERS[n]}</b> aufs Kennzeichen.`
    + `<small>${n ? "Gesetzte Ecken lassen sich noch ziehen." : "Zum Zielen ins Foto zoomen."}</small>`;
}

let shownHint="";
function update(){
  const s=screen(), body=document.body;
  if(body.dataset.screen!==s){
    const focused=document.activeElement;
    body.dataset.screen=s;
    // focus that sat on a part that just left moves to the heading of what replaced it
    if(focused && focused!==body && !focused.getClientRects().length) $(`.panel>[data-s~=${s}] [tabindex="-1"]`)?.focus();
  }
  if(s!=="overview") state.peek=false;
  setText("#status", statusText(s));
  const hint=s==="adjust"||s==="mark" ? hintText(s) : "";
  if(hint!==shownHint){ shownHint=hint; $("#hint").innerHTML=hint; }
  $("#history").hidden=pristine();
  $("#undo").disabled=!canUndo(); $("#redo").disabled=!canRedo();
}

export function initScreen(){
  onUiRefresh(update);
  const undoStep=()=>travel(undo), redoStep=()=>travel(redo);
  $("#undo").addEventListener("click",undoStep);
  $("#redo").addEventListener("click",redoStep);
  // a button pressed with the pointer hands the keys back to the canvas shortcuts
  // (detail 0 is a keyboard activation, that one keeps its focus)
  $(".work").addEventListener("click",e=>{ if(e.detail>0) e.target.closest("button")?.blur(); });
  document.addEventListener("keydown",e=>{
    if(typingIn(e.target)) return;
    const mod=e.metaKey||e.ctrlKey, key=e.key.toLowerCase();
    let fn=null;
    if(mod && key==="z") fn=e.shiftKey ? redoStep : undoStep;
    // annotate.js owns the plain y, enter, delete and backspace keys of its mode
    else if(mod && key==="y" && !ANNOTATE) fn=redoStep;
    else if(key==="escape") fn=ANNOTATE ? removeActive : back;
    else if(ANNOTATE || mod) return;
    // a control that still has the focus was reached by keyboard: enter is its own
    else if(key==="enter" && state.selected && !e.target.closest?.("button,summary")) fn=finishAdjust;
    else if(key==="delete" || key==="backspace") fn=removeCurrent;
    if(!fn) return;
    e.preventDefault(); fn(); scheduleRender();
  });
}
