// pointer input on the view canvas: place and drag corners, move the whole
// quad, pan, pinch and wheel zoom
import { ANNOTATE, state } from "./state.js";
import { view } from "./dom.js";
import { insideQuad } from "./geometry.js";
import { vp, clampZoom, clampPan, applyView, zoomAt, evtPt } from "./viewport.js";
import { scheduleRender } from "./render.js";
import { reselect } from "./annotate.js";

const pointers=new Map();      // active pointer id -> client {x,y}
let pinch=null;                // {dist,midX,midY} while two fingers are down
let panning=false;             // single-pointer drag on empty space pans the view
let moveFrom=null;             // last natural point while the whole quad is dragged
let reselectIdx=-1;            // annotate: staged plate under the press, for tap-to-reselect
let downClient=null;           // press origin in client coords (tap vs pan/place)
const PAN_THRESH=8;            // client px before a drag counts as pan, not a tap

function nearIndex(p){
  const R=28*state.NW/(view.getBoundingClientRect().width||state.NW); let best=-1,bd=R*R; // grab radius constant in screen px
  state.points.forEach((q,i)=>{ const d=(q.x-p.x)**2+(q.y-p.y)**2; if(d<bd){bd=d;best=i;} });
  return best;
}
function startPinch(){
  const [a,b]=[...pointers.values()];
  pinch={ dist:Math.hypot(b.x-a.x,b.y-a.y)||1, midX:(a.x+b.x)/2, midY:(a.y+b.y)/2 };
}

export function initInteraction(){
  view.addEventListener("pointerdown",e=>{
    if(!state.NW) return; e.preventDefault(); view.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2){
      state.dragIndex=-1; state.hoverIndex=-1; panning=false; downClient=null;
      startPinch(); scheduleRender(); return;
    }
    if(pointers.size>2) return;
    const p=evtPt(e), hit=nearIndex(p);
    panning=false; downClient={x:e.clientX,y:e.clientY}; reselectIdx=-1;
    if(hit>=0){ state.dragIndex=hit; view.style.cursor="grabbing"; }  // grab existing point
    else if(state.points.length===4 && insideQuad(p,state.points)){
      state.movingQuad=true; moveFrom=p; view.style.cursor="grabbing";   // drag the whole plate
    }
    else if(ANNOTATE && (reselectIdx=state.stagedPlates.findIndex(q=>insideQuad(p,q)))>=0){
      state.dragIndex=-1; view.style.cursor="pointer";   // tap on a staged plate -> reselect on up
    }
    else { state.dragIndex=-1; }        // empty space: tap places a point, drag pans
    scheduleRender();
  });
  view.addEventListener("pointermove",e=>{
    const prev=pointers.get(e.pointerId);
    if(prev) pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pinch && pointers.size>=2){
      const [a,b]=[...pointers.values()];
      const dist=Math.hypot(b.x-a.x,b.y-a.y)||1, midX=(a.x+b.x)/2, midY=(a.y+b.y)/2;
      const r=view.getBoundingClientRect();
      const cenX=r.left+r.width/2, cenY=r.top+r.height/2;
      const nz=clampZoom(vp.zoom*(dist/pinch.dist)), f=nz/vp.zoom;
      // zoom around the finger midpoint plus pan following its movement
      vp.panX+=(midX-cenX)*(1-f)+(midX-pinch.midX);
      vp.panY+=(midY-cenY)*(1-f)+(midY-pinch.midY);
      vp.zoom=nz; pinch={dist,midX,midY}; clampPan(); applyView(); return;
    }
    if(state.dragIndex>=0){ const p=evtPt(e);
      state.points[state.dragIndex].x=Math.max(0,Math.min(state.NW,p.x));
      state.points[state.dragIndex].y=Math.max(0,Math.min(state.NH,p.y));
      scheduleRender(); return; }
    if(state.movingQuad){ const p=evtPt(e);
      // shift all four points together, clamped so none leaves the image
      const xs=state.points.map(q=>q.x), ys=state.points.map(q=>q.y);
      let dx=Math.max(-Math.min(...xs),Math.min(state.NW-Math.max(...xs),p.x-moveFrom.x));
      let dy=Math.max(-Math.min(...ys),Math.min(state.NH-Math.max(...ys),p.y-moveFrom.y));
      state.points.forEach(q=>{ q.x+=dx; q.y+=dy; });
      moveFrom=p; scheduleRender(); return; }
    // single pointer on empty space: pan once past the tap threshold
    if(prev && pointers.size===1 && downClient){
      if(!panning && vp.zoom>1 && Math.hypot(e.clientX-downClient.x,e.clientY-downClient.y)>PAN_THRESH){
        panning=true; view.style.cursor="grabbing";
      }
      if(panning){ vp.panX+=e.clientX-prev.x; vp.panY+=e.clientY-prev.y; clampPan(); applyView(); }
      return;
    }
    // hover feedback (mouse, no button held)
    if(!state.NW) return;
    const hp=evtPt(e), hi=nearIndex(hp);
    if(hi!==state.hoverIndex){ state.hoverIndex=hi; scheduleRender(); }
    view.style.cursor = hi>=0 ? "grab"
      : (state.points.length===4 && insideQuad(hp,state.points)) ? "move"
      : (ANNOTATE && state.stagedPlates.some(q=>insideQuad(hp,q))) ? "pointer"
      : (state.points.length<4 ? "crosshair" : (vp.zoom>1?"grab":"default"));
  });
  view.addEventListener("pointerleave",()=>{
    if(pointers.size===0 && state.hoverIndex!==-1){ state.hoverIndex=-1; scheduleRender(); }
  });
  const endDrag=e=>{
    pointers.delete(e.pointerId);
    if(pointers.size<2) pinch=null;
    if(pointers.size===0){
      // a tap (no pan, no grab): reselect a staged plate, else place a corner
      if(state.dragIndex<0 && !panning && !state.movingQuad && downClient && state.NW){
        const p=evtPt(e);
        if(reselectIdx>=0) reselect(reselectIdx);
        else if(nearIndex(p)<0 && state.points.length<4) state.points.push(p);
      }
      state.dragIndex=-1; panning=false; state.movingQuad=false; moveFrom=null; downClient=null; reselectIdx=-1;
      state.hoverIndex = state.NW ? nearIndex(evtPt(e)) : -1;
      view.style.cursor = state.hoverIndex>=0 ? "grab" : (state.points.length<4?"crosshair":(vp.zoom>1?"grab":"default"));
      scheduleRender();
    }
  };
  view.addEventListener("pointerup",endDrag);
  view.addEventListener("pointercancel",endDrag);
  // suppress the long-press "save image" callout; downloading is via the button
  view.addEventListener("contextmenu",e=>e.preventDefault());
  view.addEventListener("wheel",e=>{
    if(!state.NW) return; e.preventDefault();
    zoomAt(e.deltaY<0?1.15:1/1.15, e.clientX, e.clientY);
  },{passive:false});
}
