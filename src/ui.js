// side panel wiring: effect controls of the selected plate, list actions, the
// download gate, keyboard shortcuts and the hint/status lines
import { ANNOTATE, state, defaults } from "./state.js";
import { TEMPLATES } from "./templates.js";
import { $, typingIn } from "./dom.js";
import { downloadJpeg } from "./document.js";
import { scheduleRender, onUiRefresh, refreshUi } from "./render.js";
import { canDetect, detectionBusy } from "./detection.js";
import { undo, redo, rewind, canUndo, canRedo, seal } from "./history.js";
import { deselect, removeActive, editFx } from "./plates.js";

const ORDER = ["oben-links","oben-rechts","unten-rechts","unten-links"];
const pad2 = n => String(n).padStart(2,"0");
const show = (sel, visible, as="flex") => { $(sel).style.display = visible ? as : "none"; };
const mark = (sel, key, value) => [...$(sel).children].forEach(b=>b.classList.toggle("on", b.dataset[key]===value));

// which fields are visible follows the effect, the template and the toggles
function showLayout(fx){
  const isDE = fx.tpl.country==="D";
  mark("#modes","mode",fx.mode); mark("#sideSeg","side",fx.plateSide);
  show("#plateField", fx.mode==="plate"); show("#blurField", fx.mode==="blur");
  show("#deExtras", isDE, "block"); show("#huRow", isDE && fx.plateSide==="rear");
  show("#seasonRow", fx.seasonOn); show("#holderRow", fx.holderOn);
}
// write every control from fx. only when another effect comes into the panel
// (selection, undo/redo), never while typing: huText would be reformatted under the caret
function showValues(fx){
  $("#tpl").value=fx.tpl.id;
  $("#huText").value=`${pad2(fx.huMM)}/${pad2(fx.huYY%100)}`;
  $("#seasonOn").checked=fx.seasonOn; $("#seasonFrom").value=fx.seasonFrom; $("#seasonTo").value=fx.seasonTo;
  $("#plateText").value=fx.plateText;
  $("#holderOn").checked=fx.holderOn; $("#holderText").value=fx.holderText;
  for(const [id,v] of [["light",fx.lightAdapt*100],["wear",fx.wearAmt*100],["blur",fx.blurAmt]]){
    $("#"+id).value=Math.round(v); $(`#${id}Val`).textContent=Math.round(v);
  }
}

// why the last download click was refused: "empty" (no plate) | "draft" (1 to 3 corners) | null
let gate = null;
function requestDownload(){
  gate = state.draft.length ? "draft" : state.plates.length ? null : "empty";
  if(!gate) downloadJpeg(state.plates);
  refreshUi();
}
function showGate(){
  const {NW,plates,draft}=state;
  if(!NW || (gate==="draft" && !draft.length) || (gate==="empty" && (plates.length||draft.length))) gate=null;
  $("#dlNote").hidden=!gate;
  $("#dlDropDraft").hidden=gate!=="draft"; $("#dlAnyway").hidden=gate!=="empty";
  $("#dlNoteText").innerHTML = gate==="draft"
    ? `Ein Kennzeichen ist erst mit <b>${draft.length} von 4 Ecken</b> markiert und würde nicht verdeckt. `
      + `Setze die fehlenden Ecken oder verwirf die Markierung, dann noch einmal herunterladen.`
    : gate==="empty"
    ? `<b>Kein Kennzeichen markiert.</b> Das Foto würde unverändert gespeichert, Kennzeichen bleiben lesbar.`
    : ``;
}

function hintText(){
  const {plates,selected,draft}=state;
  if(selected) return `Ecken ziehen · Fläche ziehen = ganzes Schild verschieben · <b>Enter</b> = weiteres Kennzeichen`;
  return `Punkt <b>${draft.length+1}/4</b> setzen · <b>${ORDER[draft.length]}</b> des Schilds`
    + (draft.length ? ` · gesetzte Punkte frei ziehbar` : plates.length ? ` · Kennzeichen antippen = bearbeiten` : ``);
}

let shownFx = null;            // effect object whose values the controls currently hold
function updateUI(){
  const {NW,NH,plates,selected,draft}=state;
  const fx=selected ? selected.fx : defaults;
  if(fx!==shownFx){ shownFx=fx; showValues(fx); }
  showLayout(fx);
  $("#addPlate").disabled=!selected;
  $("#remove").disabled=!selected && !draft.length;
  $("#remove").textContent=draft.length ? "Markierung verwerfen" : "Kennzeichen entfernen";
  $("#undo").disabled=!canUndo();
  $("#redo").disabled=!canRedo();
  $("#reset").disabled=!canUndo();
  $("#download").disabled=!NW;
  $("#autodetect").disabled = !canDetect() || !NW || detectionBusy();
  showGate();
  const hint=$("#hint");
  hint.style.display=NW ? "block" : "none";
  if(NW) hint.innerHTML=hintText();
  $("#status").innerHTML = `<span class="dot">●</span> ${NW?`${NW}×${NH}px`:"kein Bild"} · `
    + `${plates.length} Kennzeichen`
    + (draft.length?` · ${draft.length}/4 Punkte`:"");
}

function initEffectControls(){
  const edit = patch => { editFx(patch); scheduleRender(); };
  const segment = (sel, key, prop) => $(sel).addEventListener("click",e=>{
    const b=e.target.closest("button"); if(b) edit({[prop]:b.dataset[key]}); });
  const field = (id, event, read) => $("#"+id).addEventListener(event,e=>edit(read(e.target)));
  const slider = (id, apply) => $("#"+id).addEventListener("input",e=>{
    $(`#${id}Val`).textContent=e.target.value; apply(+e.target.value); scheduleRender(); });

  segment("#modes","mode","mode");
  segment("#sideSeg","side","plateSide");   // Schild-Seite (vorne/hinten)
  TEMPLATES.forEach(t=>{ const o=document.createElement("option"); o.value=t.id; o.textContent=t.name; $("#tpl").appendChild(o); });
  field("tpl","change",el=>({ tpl:TEMPLATES.find(t=>t.id===el.value)||TEMPLATES[0] }));
  // HU Monat/Jahr
  field("huText","input",el=>{
    const m=el.value.split(/[^0-9]+/).filter(Boolean);
    let y=parseInt(m[1]); if(isNaN(y)) y=27;
    return { huMM:Math.min(12,Math.max(1,parseInt(m[0])||12)), huYY:y<100?2000+y:y };
  });
  field("seasonOn","change",el=>({ seasonOn:el.checked }));
  field("seasonFrom","input",el=>({ seasonFrom:el.value }));
  field("seasonTo","input",el=>({ seasonTo:el.value }));
  field("plateText","input",el=>({ plateText:el.value }));
  field("holderOn","change",el=>({ holderOn:el.checked }));
  field("holderText","input",el=>({ holderText:el.value }));
  slider("light", v=>editFx({ lightAdapt:v/100 }));
  slider("wear", v=>editFx({ wearAmt:v/100 }));
  slider("blur", v=>editFx({ blurAmt:v }));
  slider("alpha", v=>{ state.previewAlpha=v/100; });
  // a committed field (blur, slider release) closes its undo step
  $(".panel").addEventListener("change",seal);
}

function initActions(){
  const act = fn => () => { fn(); scheduleRender(); };
  // escape backs out one level: an unfinished marking first, then the selection
  const cancel = () => { state.draft.length ? removeActive() : deselect(); };
  $("#addPlate").addEventListener("click",act(deselect));
  $("#remove").addEventListener("click",act(removeActive));
  $("#undo").addEventListener("click",act(undo));
  $("#redo").addEventListener("click",act(redo));
  $("#reset").addEventListener("click",act(rewind));
  $("#download").addEventListener("click",requestDownload);
  $("#dlDropDraft").addEventListener("click",act(removeActive));
  $("#dlAnyway").addEventListener("click",()=>{ gate=null; downloadJpeg(state.plates); refreshUi(); });
  // a button pressed with the pointer hands the keys back to the canvas shortcuts
  // (detail 0 is a keyboard activation, that one keeps its focus)
  $(".wrap").addEventListener("click",e=>{ if(e.detail>0) e.target.closest("button")?.blur(); });
  document.addEventListener("keydown",e=>{
    if(typingIn(e.target)) return;
    const mod=e.metaKey||e.ctrlKey, key=e.key.toLowerCase();
    let fn=null;
    if(mod && key==="z") fn=e.shiftKey ? redo : undo;
    // annotate.js owns the plain y, enter, delete and backspace keys of its mode
    else if(mod && key==="y" && !ANNOTATE) fn=redo;
    else if(key==="escape") fn=ANNOTATE ? removeActive : cancel;
    else if(ANNOTATE || mod) return;
    // a button that still has the focus was reached by keyboard: enter is its own
    else if(key==="enter" && state.selected && !e.target.closest?.("button")) fn=deselect;
    else if(key==="delete" || key==="backspace") fn=removeActive;
    if(!fn) return;
    e.preventDefault(); fn(); scheduleRender();
  });
}

export function initPanel(){
  initEffectControls();
  initActions();
  onUiRefresh(updateUI);
}
