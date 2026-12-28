// loading a photo (file picker, drag and drop, paste) into the document and view
import { ANNOTATE, state } from "./state.js";
import { $, view, stage } from "./dom.js";
import { loadDocument } from "./document.js";
import { resetHistory } from "./history.js";
import { replacePlates } from "./plates.js";
import { resetView } from "./viewport.js";
import { scheduleRender } from "./render.js";
import { autoDetect } from "./detection.js";

export function loadImage(img){
  state.NW=img.naturalWidth; state.NH=img.naturalHeight;
  loadDocument(img);
  view.width=state.NW; view.height=state.NH;
  replacePlates([]); resetHistory();
  if(ANNOTATE){ state.ratingValue=null; const sl=$("#anRating");
    if(sl){ sl.value=0; const l=$("#anRateLbl"); if(l) l.textContent="Bewertung (optional)"; } }
  view.style.display="block"; $("#drop").style.display="none";
  $("#zoomctl").style.display="flex";
  resetView();
  $("#dims").textContent=`${state.NW}×${state.NH}px`;
  scheduleRender();
}

// back to the empty drop zone (the tour leaves its demo image this way)
export function unloadImage(){
  state.NW=0; state.NH=0; replacePlates([]); resetHistory();
  view.style.display="none"; $("#drop").style.display="";
  $("#zoomctl").style.display="none";
  $("#dims").textContent="kein Bild geladen";
  resetView(); scheduleRender();
}

function handleFile(f){ if(!f||!f.type.startsWith("image/"))return;
  window.__bbLog?.("- image -");
  const t0=performance.now();
  const img=new Image();
  img.onload=()=>{ window.__bbLog?.("decode", performance.now()-t0); loadImage(img); autoDetect(); };
  img.src=URL.createObjectURL(f); }

export function initImageInput(){
  $("#file").addEventListener("change",e=>handleFile(e.target.files[0]));
  const drop=$("#drop");
  ["dragenter","dragover"].forEach(ev=>stage.addEventListener(ev,e=>{e.preventDefault();drop.classList.add("hot");}));
  ["dragleave","drop"].forEach(ev=>stage.addEventListener(ev,e=>{e.preventDefault();
    if(ev==="dragleave"&&e.relatedTarget&&stage.contains(e.relatedTarget))return;
    drop.classList.remove("hot");}));
  stage.addEventListener("drop",e=>{ if(e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
  window.addEventListener("paste",e=>{ const it=[...(e.clipboardData?.items||[])].find(i=>i.type.startsWith("image/"));
    if(it) handleFile(it.getAsFile()); });
}
