// the result sheet: status line, a card with a close-up per plate, the effect for
// all plates, the way into marking by hand and the download with its gate
import { state } from "./state.js";
import { $, view, setText, markChoice, icon } from "./dom.js";
import { downloadJpeg } from "./document.js";
import { scheduleRender, onUiRefresh, refreshUi } from "./render.js";
import { pristine } from "./history.js";
import { listed, removePlate, removeActive, editFx } from "./plates.js";
import { screen, adjustPlate, markAnother } from "./screen.js";

// how much of its close-up a plate takes up, across and upright
const PLATE_ON_CARD = 110;     // a single card shows the plate in its surroundings: css px across, at most half
const PLATE_IN_ROW = 0.86;     // the rows of several plates crop to the plate, so that its text can be read

function card(plate, n){
  const li=document.createElement("li");
  li.className="card"; li.dataset.id=plate.id;
  li.innerHTML=`<canvas class="thumb" role="img" aria-label="Nahansicht von Kennzeichen ${n}"></canvas>`
    + `<div class="bar"><span class="name">Kennzeichen ${n}</span>`
    + `<button class="btn sm" data-act="adjust" aria-label="Kennzeichen ${n} anpassen">Anpassen</button>`
    + `<button class="btn sm x" data-act="remove" aria-label="Kennzeichen ${n} nicht verdecken" title="Nicht verdecken">${icon("trash")}</button></div>`;
  return li;
}
let cardIds="";                // the plates the cards stand for
function showCards(plates){
  const ids=plates.map(p=>p.id).join(), ul=$("#plateList");
  if(ids===cardIds) return;
  cardIds=ids;
  const focusInside=ul.contains(document.activeElement);
  ul.classList.toggle("many", plates.length>1);
  ul.replaceChildren(...plates.map((p,i)=>card(p,i+1)));
  if(focusInside) (ul.querySelector("button")||$("#addPlate")).focus();
}
// the part of the photo a close-up shows: the plate takes up at most the given
// share of it across and upright, and the cut stays inside the photo
function cutOut(quad, aspect, across, upright){
  const {NW,NH}=state, xs=quad.map(p=>p.x), ys=quad.map(p=>p.y);
  const x0=Math.min(...xs), x1=Math.max(...xs), y0=Math.min(...ys), y1=Math.max(...ys);
  const w=Math.min(NW, NH*aspect, Math.max((x1-x0)/across, (y1-y0)/upright*aspect)), h=w/aspect;
  return { x:Math.max(0,Math.min(NW-w,(x0+x1)/2-w/2)), y:Math.max(0,Math.min(NH-h,(y0+y1)/2-h/2)), w, h };
}
// close-ups are cut from the view, which holds the composed photo (unless the original is peeked at)
function drawCloseUps(){
  if(state.peek) return;
  const scale=window.devicePixelRatio||1, rows=$("#plateList").classList.contains("many");
  for(const li of $("#plateList").children){
    const plate=state.plates.find(p=>p.id===+li.dataset.id), thumb=li.firstElementChild;
    const w=Math.round(thumb.clientWidth*scale), h=Math.round(thumb.clientHeight*scale);
    if(!plate || !w || !h) continue;
    if(thumb.width!==w || thumb.height!==h){ thumb.width=w; thumb.height=h; }
    const c=rows ? cutOut(plate.quad, w/h, PLATE_IN_ROW, PLATE_IN_ROW)
                 : cutOut(plate.quad, w/h, Math.min(PLATE_ON_CARD/thumb.clientWidth, 0.5), 0.5);
    thumb.getContext("2d").drawImage(view, c.x,c.y,c.w,c.h, 0,0,w,h);
  }
}

// why the last download click was refused: "empty" (no plate) | "draft" (1 to 3 corners) | null
let gate = null;
function requestDownload(){
  gate = state.draft.length ? "draft" : state.plates.length ? null : "empty";
  if(!gate) downloadJpeg(state.plates, state.sourceName);
  refreshUi();
}
function showGate(){
  const {NW,plates,draft}=state;
  if(!NW || (gate==="draft" && !draft.length) || (gate==="empty" && (plates.length||draft.length))) gate=null;
  $("#dlNote").hidden=!gate;
  $("#dlDropDraft").hidden=gate!=="draft"; $("#dlAnyway").hidden=gate!=="empty";
  const note = gate==="draft"
    ? `Ein Kennzeichen ist erst mit <b>${draft.length} von 4 Ecken</b> markiert und würde nicht verdeckt. `
      + `Setze die fehlenden Ecken oder verwirf die Markierung, dann noch einmal herunterladen.`
    : gate==="empty"
    ? `<b>Kein Kennzeichen markiert.</b> Das Foto würde unverändert gespeichert, Kennzeichen bleiben lesbar.`
    : ``;
  if($("#dlNoteText").innerHTML!==note) $("#dlNoteText").innerHTML=note;
}

function update(){
  const {NW,NH,plates}=state, s=screen(), n=plates.length;
  if(s==="search"){
    setText("#resultTitle","Suche Kennzeichen …");
    setText("#resultSub","Einen Moment, das Foto bleibt auf deinem Gerät.");
  } else if(s==="overview"){
    setText("#resultTitle",`${n} Kennzeichen verdeckt`);
    setText("#resultSub",pristine() ? "Automatisch erkannt. Passt alles?" : "Passt alles? Dann herunterladen.");
    showCards(listed()); drawCloseUps();
    setText("#modesAllLbl",n>1 ? "Alle verdecken mit" : "Verdecken mit");
    const mode=plates[0].fx.mode;
    markChoice("#modesAll","mode",plates.every(p=>p.fx.mode===mode) ? mode : null);
  }
  // the button stays clickable without a plate: the click is what explains the lock
  $("#download").disabled=s==="search";
  $("#download").classList.toggle("locked",!n);
  showGate();
  setText("#meta",NW ? `JPEG · ${NW} × ${NH} px · ohne Standortdaten` : "");
}

function initPeek(){
  const peek=$("#peek");
  const show=on=>{ if(state.peek===on) return; state.peek=on; peek.setAttribute("aria-pressed",on); scheduleRender(); };
  peek.addEventListener("pointerdown",e=>{ peek.setPointerCapture(e.pointerId); show(true); });
  for(const ev of ["pointerup","pointercancel","blur"]) peek.addEventListener(ev,()=>show(false));
  peek.addEventListener("keydown",e=>{ if(e.key===" " || e.key==="Enter") show(true); });
  peek.addEventListener("keyup",()=>show(false));
  // no long-press menu on touch, the press is the control
  peek.addEventListener("contextmenu",e=>e.preventDefault());
}

export function initOverview(){
  const act = fn => () => { fn(); scheduleRender(); };
  const plateOf = el => state.plates.find(p=>p.id===+el.closest(".card").dataset.id);
  $("#plateList").addEventListener("click",e=>{
    const action=e.target.closest("[data-act]")?.dataset.act || (e.target.matches(".thumb") && "adjust");
    if(action==="adjust") adjustPlate(plateOf(e.target));
    else if(action==="remove"){ removePlate(plateOf(e.target)); scheduleRender(); }
  });
  $("#modesAll").addEventListener("click",e=>{
    const tile=e.target.closest("button"); if(!tile) return;
    editFx({ mode:tile.dataset.mode }, true); scheduleRender();
  });
  $("#addPlate").addEventListener("click",markAnother);
  $("#download").addEventListener("click",requestDownload);
  $("#dlDropDraft").addEventListener("click",act(removeActive));
  $("#dlAnyway").addEventListener("click",()=>{ gate=null; downloadJpeg(state.plates, state.sourceName); refreshUi(); });
  initPeek();
  onUiRefresh(update);
}
