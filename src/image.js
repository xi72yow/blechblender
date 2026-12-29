// loading a photo (file picker, drag and drop, paste) into the document and view
import { ANNOTATE, state } from "./state.js";
import { $, view } from "./dom.js";
import { loadDocument } from "./document.js";
import { resetHistory } from "./history.js";
import { replacePlates } from "./plates.js";
import { resetView } from "./viewport.js";
import { scheduleRender } from "./render.js";
import { autoDetect, forgetOutcome } from "./detection.js";

export function loadImage(img, name=null){
  state.NW=img.naturalWidth; state.NH=img.naturalHeight; state.sourceName=name;
  loadDocument(img);
  view.width=state.NW; view.height=state.NH;
  replacePlates([]); resetHistory(); forgetOutcome();
  if(ANNOTATE){ state.ratingValue=null; const sl=$("#anRating");
    if(sl){ sl.value=0; const l=$("#anRateLbl"); if(l) l.textContent="Bewertung (optional)"; } }
  resetView();
  $("#dims").textContent=`${state.NW}×${state.NH}px`;
  scheduleRender();
}

// a photo the user opens goes through the detection, wherever it comes from
export function openPhoto(img, name=null){ loadImage(img, name); autoDetect(); }

// back to the start page (the tour leaves its demo image this way)
export function unloadImage(){
  state.NW=0; state.NH=0; state.sourceName=null; replacePlates([]); resetHistory(); forgetOutcome();
  $("#dims").textContent="";
  resetView(); scheduleRender();
}

function handleFile(f, name=f?.name){ if(!f||!f.type.startsWith("image/"))return;
  window.__bbLog?.("- image -");
  const t0=performance.now();
  const img=new Image();
  img.onload=()=>{ window.__bbLog?.("decode", performance.now()-t0); openPhoto(img, name); };
  img.src=URL.createObjectURL(f); }

export function initImageInput(){
  const file=$("#file"), pick=()=>file.click();
  // emptied after each pick, so choosing the same photo again loads it again
  file.addEventListener("change",()=>{ handleFile(file.files[0]); file.value=""; });
  $("#pick").addEventListener("click",pick);
  $("#newPhoto").addEventListener("click",pick);
  // a photo can be dropped anywhere, also onto the one that is open
  const hot=on=>document.body.classList.toggle("dropping",on);
  ["dragenter","dragover"].forEach(ev=>window.addEventListener(ev,e=>{ e.preventDefault(); hot(true); }));
  window.addEventListener("dragleave",e=>{ if(!e.relatedTarget) hot(false); });
  window.addEventListener("drop",e=>{ e.preventDefault(); hot(false); handleFile(e.dataTransfer.files[0]); });
  window.addEventListener("paste",e=>{ const it=[...(e.clipboardData?.items||[])].find(i=>i.type.startsWith("image/"));
    // browsers name every pasted image "image.png", which says nothing about the photo
    if(it) handleFile(it.getAsFile(), null); });
}
