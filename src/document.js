// the working image: the loaded photo with every applied effect baked in, plus
// the undo history and the jpeg export
import { $ } from "./dom.js";
import { renderEffect } from "./effects.js";

export const doc = document.createElement("canvas");
const dctx = doc.getContext("2d");
const history = [];            // snapshots (canvases) for undo

export function loadDocument(img){
  doc.width=img.naturalWidth; doc.height=img.naturalHeight;
  dctx.drawImage(img,0,0);
  history.length=0;
}

export const historySize = () => history.length;
export function clearHistory(){ history.length=0; }

function snapshot(){ const c=document.createElement("canvas"); c.width=doc.width; c.height=doc.height;
  c.getContext("2d").drawImage(doc,0,0); history.push(c); if(history.length>15) history.shift(); }

// bake an effect into the document as one undo step
export function commitQuad(quad, s){
  snapshot();
  renderEffect(dctx, quad, doc, s);
}

// restore the last snapshot; false if there is nothing to undo
export function undo(){
  if(!history.length) return false;
  const c=history.pop();
  dctx.clearRect(0,0,doc.width,doc.height); dctx.drawImage(c,0,0);
  return true;
}

export function downloadJpeg(){
  doc.toBlob(b=>{ const a=$("#dl"); a.href=URL.createObjectURL(b);
    a.download="kennzeichen-anonym.jpg"; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000); },"image/jpeg",0.95);
}
