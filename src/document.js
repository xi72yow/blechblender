// the loaded photo, kept unmodified, and everything painted from it: the view and
// the jpeg export both come out of compose
import { $ } from "./dom.js";
import { renderEffect, plateLayer } from "./effects.js";

export const doc = document.createElement("canvas");
const dctx = doc.getContext("2d");
const below = document.createElement("canvas");   // composeView cache
let belowKey = null;

export function loadDocument(img){
  doc.width=img.naturalWidth; doc.height=img.naturalHeight;
  dctx.drawImage(img,0,0);
  belowKey=null;
}

// one plate's effect. alpha below 1 is the see-through alignment preview, dummy plate only
export function paintPlate(ctx, plate, alpha=1){
  if(alpha<1 && plate.fx.mode==="plate") plateLayer(ctx,plate.quad,doc,plate.fx,alpha);
  else renderEffect(ctx,plate.quad,doc,plate.fx);
}

// the photo with every plate's effect in list order
export function compose(ctx, plates, alphaOf=()=>1){
  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0,0,doc.width,doc.height);
  ctx.drawImage(doc,0,0);
  for(const p of plates) paintPlate(ctx,p,alphaOf(p));
}

// compose for the view, with the top plate at topAlpha. everything below it
// changes rarely and stays composed in a cache, so dragging or restyling the
// plate being edited renders one effect per frame instead of all of them
export function composeView(ctx, plates, topAlpha=1){
  const top=plates.at(-1), rest=plates.slice(0,-1);
  if(!rest.length) return compose(ctx, plates, ()=>topAlpha);
  const key=JSON.stringify(rest.map(p=>[p.quad,p.fx]));
  if(key!==belowKey){
    below.width=doc.width; below.height=doc.height;
    compose(below.getContext("2d"), rest);
    belowKey=key;
  }
  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0,0,doc.width,doc.height);
  ctx.drawImage(below,0,0);
  paintPlate(ctx,top,topAlpha);
}

// the export only reads: photo and plates in, a fresh opaque canvas out
export function exportCanvas(plates){
  const c=document.createElement("canvas"); c.width=doc.width; c.height=doc.height;
  compose(c.getContext("2d"), plates);
  return c;
}
const exportName = sourceName =>
  sourceName ? sourceName.replace(/\.[^.]*$/,"")+"-anonymisiert.jpg" : "kennzeichen-anonym.jpg";

export function downloadJpeg(plates, sourceName){
  exportCanvas(plates).toBlob(b=>{ const a=$("#dl"); a.href=URL.createObjectURL(b);
    a.download=exportName(sourceName); a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000); },"image/jpeg",0.95);
}
