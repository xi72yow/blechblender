// side panel wiring: effect controls, apply/undo/download, keyboard shortcuts
// and the hint/status lines
import { ANNOTATE, state, settings } from "./state.js";
import { TEMPLATES } from "./templates.js";
import { $ } from "./dom.js";
import { commitQuad, undo as undoDocument, historySize, downloadJpeg } from "./document.js";
import { scheduleRender, onUiRefresh } from "./render.js";
import { canDetect, detectionBusy } from "./detection.js";

const ORDER = ["oben-links","oben-rechts","unten-rechts","unten-links"];

function apply(){
  if(state.points.length!==4) return;
  commitQuad(state.points, settings);
  state.points=[]; scheduleRender();
}
function undo(){ if(undoDocument()) scheduleRender(); }
function discard(){ state.points=[]; scheduleRender(); }

function updatePlateControls(){
  const isDE = settings.tpl.country==="D";
  $("#deExtras").style.display = isDE ? "block":"none";
  $("#huRow").style.display   = (isDE && settings.plateSide==="rear") ? "flex":"none";
  $("#seasonRow").style.display = settings.seasonOn ? "flex":"none";
}

function updateUI(){
  const {points,NW,NH}=state, applied=historySize();
  const has4=points.length===4;
  $("#apply").disabled=!has4;
  $("#discard").disabled=points.length===0;
  $("#undo").disabled=applied===0;
  $("#reset").disabled=applied===0;
  $("#download").disabled=!NW;
  $("#autodetect").disabled = !canDetect() || !NW || detectionBusy();
  const hint=$("#hint");
  if(!NW){ hint.style.display="none"; }
  else if(points.length<4){
    hint.style.display="block";
    hint.innerHTML=`Punkt <b>${points.length+1}/4</b> setzen · <b>${ORDER[points.length]}</b> des Schilds` +
      (points.length?` · gesetzte Punkte frei ziehbar`:``);
  } else {
    hint.style.display="block";
    hint.innerHTML=`Ecken ziehen · Fläche ziehen = ganzes Schild verschieben · <b>Enter</b> = anwenden`;
  }
  const st=$("#status");
  st.innerHTML = `<span class="dot">●</span> ${NW?`${NW}×${NH}px`:"kein Bild"} · `
    + `${applied} Bereich${applied===1?"":"e"} gesetzt`
    + (points.length&&points.length<4?` · ${points.length}/4 Punkte`:"");
}

function initEffectControls(){
  const rerenderIn = mode => { if(settings.mode===mode) scheduleRender(); };
  const rerenderPlate = () => rerenderIn("plate");
  const modesEl=$("#modes"), plateField=$("#plateField"), blurField=$("#blurField");
  modesEl.addEventListener("click",e=>{ const b=e.target.closest("button"); if(!b)return;
    settings.mode=b.dataset.mode;
    [...modesEl.children].forEach(x=>x.classList.toggle("on",x===b));
    plateField.style.display = settings.mode==="plate"?"flex":"none";
    blurField.style.display = settings.mode==="blur"?"flex":"none";
    if(settings.mode==="plate") updatePlateControls();
    scheduleRender();
  });
  const tplSel=$("#tpl");
  TEMPLATES.forEach(t=>{ const o=document.createElement("option"); o.value=t.id; o.textContent=t.name; tplSel.appendChild(o); });
  tplSel.addEventListener("change",e=>{ settings.tpl=TEMPLATES.find(t=>t.id===e.target.value)||TEMPLATES[0];
    updatePlateControls(); rerenderPlate(); });
  // Schild-Seite (vorne/hinten)
  $("#sideSeg").addEventListener("click",e=>{ const b=e.target.closest("button"); if(!b)return;
    settings.plateSide=b.dataset.side;
    [...$("#sideSeg").children].forEach(x=>x.classList.toggle("on",x===b));
    updatePlateControls(); rerenderPlate();
  });
  // HU Monat/Jahr
  $("#huText").addEventListener("input",e=>{
    const m=e.target.value.split(/[^0-9]+/).filter(Boolean);
    settings.huMM=Math.min(12,Math.max(1,parseInt(m[0])||12));
    let y=parseInt(m[1]); if(isNaN(y))y=27; settings.huYY=y<100?2000+y:y;
    rerenderPlate();
  });
  $("#seasonOn").addEventListener("change",e=>{ settings.seasonOn=e.target.checked; updatePlateControls(); rerenderPlate(); });
  $("#seasonFrom").addEventListener("input",e=>{ settings.seasonFrom=e.target.value; rerenderPlate(); });
  $("#seasonTo").addEventListener("input",e=>{ settings.seasonTo=e.target.value; rerenderPlate(); });

  $("#plateText").addEventListener("input",e=>{ settings.plateText=e.target.value; rerenderPlate(); });
  $("#holderOn").addEventListener("change",e=>{ settings.holderOn=e.target.checked;
    $("#holderRow").style.display=settings.holderOn?"flex":"none"; rerenderPlate(); });
  $("#holderText").addEventListener("input",e=>{ settings.holderText=e.target.value; rerenderPlate(); });
  $("#light").addEventListener("input",e=>{ settings.lightAdapt=e.target.value/100; $("#lightVal").textContent=e.target.value; rerenderPlate(); });
  $("#wear").addEventListener("input",e=>{ settings.wearAmt=e.target.value/100; $("#wearVal").textContent=e.target.value; rerenderPlate(); });
  $("#alpha").addEventListener("input",e=>{ settings.plateAlpha=e.target.value/100;
    $("#alphaVal").textContent=e.target.value; rerenderPlate(); });
  $("#blur").addEventListener("input",e=>{ settings.blurAmt=+e.target.value; $("#blurVal").textContent=settings.blurAmt; rerenderIn("blur"); });
}

function initActions(){
  $("#apply").addEventListener("click",apply);
  $("#discard").addEventListener("click",discard);
  $("#undo").addEventListener("click",undo);
  $("#reset").addEventListener("click",()=>{ while(historySize()) undo(); });
  $("#download").addEventListener("click",()=>{
    // a pending quad is only a preview on the view canvas; commit it so the
    // export matches what is shown
    if(!ANNOTATE) apply();
    downloadJpeg();
  });
  document.addEventListener("keydown",e=>{
    if(!ANNOTATE&&e.key==="Enter"&&state.points.length===4){ apply(); }
    else if(e.key==="Escape"){ discard(); }
    else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="z"){ e.preventDefault(); undo(); }
  });
}

export function initPanel(){
  initEffectControls();
  initActions();
  onUiRefresh(updateUI);
}
