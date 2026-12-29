// css zoom/pan of the view canvas; lets you place points precisely on mobile
import { $, view, stage } from "./dom.js";
import { scheduleMarkers, followMarkers } from "./overlay.js";

export const vp = { zoom:1, panX:0, panY:0 };
const FOCUS_SHARE = 0.36;      // part of the stage a plate fills once it is brought up close
const GLIDE_MS = 500;        // the transition of #view.gliding

export function applyView(){
  view.style.transform=`translate(${vp.panX}px,${vp.panY}px) scale(${vp.zoom})`;
  stage.classList.toggle("zoomed", vp.zoom>1 || vp.panX!==0 || vp.panY!==0);
  scheduleMarkers();
}
export const clampZoom=z=>Math.max(1,Math.min(20,z));
export function clampPan(){
  // allow panning any part of the zoomed image to the stage center; the range
  // grows with zoom so you can reach the edges at high magnification
  const s=stage.getBoundingClientRect();
  const scaledW=view.offsetWidth*vp.zoom, scaledH=view.offsetHeight*vp.zoom;
  const mx=Math.max(s.width*0.5, scaledW*0.5), my=Math.max(s.height*0.5, scaledH*0.5);
  vp.panX=Math.max(-mx,Math.min(mx,vp.panX)); vp.panY=Math.max(-my,Math.min(my,vp.panY));
}
export function resetView(){ vp.zoom=1; vp.panX=0; vp.panY=0; applyView(); }
// zoom by factor keeping the point (cx,cy) in client coords fixed
export function zoomAt(factor,cx,cy){
  const r=view.getBoundingClientRect();
  const cenX=r.left+r.width/2, cenY=r.top+r.height/2;
  const nz=clampZoom(vp.zoom*factor), f=nz/vp.zoom;
  if(f===1) return;
  vp.panX+=(cx-cenX)*(1-f); vp.panY+=(cy-cenY)*(1-f);
  vp.zoom=nz; clampPan(); applyView();
}
export function zoomAtCenter(f){ const s=stage.getBoundingClientRect(); zoomAt(f,s.left+s.width/2,s.top+s.height/2); }
// show the image point (x,y) in the middle at the given zoom
export function centreOn(x,y,zoom){
  const k=view.offsetWidth/view.width;   // layout px per image px
  vp.zoom=clampZoom(zoom);
  vp.panX=(view.width/2-x)*k*vp.zoom; vp.panY=(view.height/2-y)*k*vp.zoom;
  clampPan(); applyView();
}
// bring a plate up close: centred, filling a fixed share of the stage
export function focusQuad(quad){
  const xs=quad.map(p=>p.x), ys=quad.map(p=>p.y), k=view.offsetWidth/view.width;
  const x0=Math.min(...xs), x1=Math.max(...xs), y0=Math.min(...ys), y1=Math.max(...ys);
  const s=stage.getBoundingClientRect();
  centreOn((x0+x1)/2, (y0+y1)/2, FOCUS_SHARE*Math.min(s.width/((x1-x0)*k), s.height/((y1-y0)*k)));
}
// let a view change travel instead of jump. the timer ends a glide whose
// transition never ran (nothing changed) or got stuck behind slow frames
let glideTimer=0;
function arrive(){ clearTimeout(glideTimer); view.classList.remove("gliding"); }
export function glide(change){
  view.classList.add("gliding"); change();
  followMarkers(()=>view.classList.contains("gliding"));
  clearTimeout(glideTimer); glideTimer=setTimeout(arrive,GLIDE_MS+250);
}
view.addEventListener("transitionend",arrive);

// getBoundingClientRect already reflects the css transform, so evtPt maps
// client coords straight back to canvas pixels regardless of zoom/pan
export function evtPt(e){
  const r=view.getBoundingClientRect();
  return { x:(e.clientX-r.left)*(view.width/r.width),
           y:(e.clientY-r.top)*(view.height/r.height) };
}

export function initZoomControls(){
  $("#zoomIn").addEventListener("click",()=>zoomAtCenter(1.4));
  $("#zoomOut").addEventListener("click",()=>zoomAtCenter(1/1.4));
  $("#zoomFit").addEventListener("click",resetView);
}
