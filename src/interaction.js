// pointer input on the view canvas: place and drag corners, select and move
// plates, pan, pinch and wheel zoom
import { ANNOTATE, state } from "./state.js";
import { view, anStatus } from "./dom.js";
import { insideQuad } from "./geometry.js";
import { vp, clampZoom, clampPan, applyView, zoomAt, evtPt } from "./viewport.js";
import { scheduleRender } from "./render.js";
import { checkpoint } from "./history.js";
import { activePoints, unselected, placePoint } from "./plates.js";
import { screen, adjustPlate } from "./screen.js";

const pointers=new Map();      // active pointer id -> client {x,y}
let pinch=null;                // {dist,midX,midY} while two fingers are down
let panning=false;             // single-pointer drag on empty space pans the view
let moveFrom=null;             // last natural point while the whole quad is dragged
let picked=null;               // unselected plate under the press, selected on a tap
let dragSaved=false;           // the running corner/plate drag already has its undo step
let downClient=null;           // press origin in client coords (tap vs pan/place)
const PAN_THRESH=8;            // client px before a drag counts as pan, not a tap

function nearIndex(p){
  const R=28*state.NW/(view.getBoundingClientRect().width||state.NW); let best=-1,bd=R*R; // grab radius constant in screen px
  activePoints().forEach((q,i)=>{ const d=(q.x-p.x)**2+(q.y-p.y)**2; if(d<bd){bd=d;best=i;} });
  return best;
}
const insideSelected = p => !!state.selected && insideQuad(p,state.selected.quad);
// topmost plate under p that is not the one being edited
const plateAt = p => unselected().findLast(q=>insideQuad(p,q.quad)) || null;
// one undo step per drag, taken when the pointer first moves
function saveDrag(){ if(!dragSaved){ checkpoint(); dragSaved=true; } }
function startPinch(){
  const [a,b]=[...pointers.values()];
  pinch={ dist:Math.hypot(b.x-a.x,b.y-a.y)||1, midX:(a.x+b.x)/2, midY:(a.y+b.y)/2 };
}
// free space takes a corner only while a plate is being marked (annotate: whenever none is selected)
const placing = () => ANNOTATE ? !state.selected : screen()==="mark";
const idleCursor = () => placing() ? "crosshair" : (vp.zoom>1?"grab":"default");

export function initInteraction(){
  view.addEventListener("pointerdown",e=>{
    if(!state.NW) return; e.preventDefault(); view.setPointerCapture(e.pointerId);
    // preventDefault keeps the focus where it was: release it by hand, else a text
    // field or button keeps the keys after the user is back on the canvas
    document.activeElement?.blur();
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2){
      state.dragIndex=-1; state.hoverIndex=-1; panning=false; downClient=null;
      startPinch(); scheduleRender(); return;
    }
    if(pointers.size>2) return;
    const p=evtPt(e), hit=nearIndex(p);
    panning=false; downClient={x:e.clientX,y:e.clientY}; picked=null; dragSaved=false;
    if(hit>=0){ state.dragIndex=hit; view.style.cursor="grabbing"; }  // grab existing point
    else if(insideSelected(p)){
      state.movingQuad=true; moveFrom=p; view.style.cursor="grabbing";   // drag the whole plate
    }
    else if((picked=plateAt(p))){
      state.dragIndex=-1; view.style.cursor="pointer";   // tap on another plate -> select on up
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
    const corner=activePoints()[state.dragIndex];   // gone if an undo landed mid-drag
    if(corner){ const p=evtPt(e);
      saveDrag();
      corner.x=Math.max(0,Math.min(state.NW,p.x));
      corner.y=Math.max(0,Math.min(state.NH,p.y));
      scheduleRender(); return; }
    if(state.movingQuad && state.selected){ const p=evtPt(e), quad=state.selected.quad;
      // shift all four points together, clamped so none leaves the image
      const xs=quad.map(q=>q.x), ys=quad.map(q=>q.y);
      let dx=Math.max(-Math.min(...xs),Math.min(state.NW-Math.max(...xs),p.x-moveFrom.x));
      let dy=Math.max(-Math.min(...ys),Math.min(state.NH-Math.max(...ys),p.y-moveFrom.y));
      saveDrag();
      quad.forEach(q=>{ q.x+=dx; q.y+=dy; });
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
      : insideSelected(hp) ? "move"
      : plateAt(hp) ? "pointer"
      : idleCursor();
  });
  view.addEventListener("pointerleave",()=>{
    if(pointers.size===0 && state.hoverIndex!==-1){ state.hoverIndex=-1; scheduleRender(); }
  });
  const endDrag=e=>{
    pointers.delete(e.pointerId);
    if(pointers.size<2) pinch=null;
    if(pointers.size===0){
      // a tap (no pan, no grab): open the plate under it, else place a corner
      if(state.dragIndex<0 && !panning && !state.movingQuad && downClient && state.NW){
        const p=evtPt(e);
        if(picked){ adjustPlate(picked); anStatus("Kennzeichen ausgewählt, Ecken anpassen oder Entfernen"); }
        else if(placing() && nearIndex(p)<0) placePoint(p);
      }
      state.dragIndex=-1; panning=false; state.movingQuad=false; moveFrom=null; downClient=null; picked=null;
      state.hoverIndex = state.NW ? nearIndex(evtPt(e)) : -1;
      view.style.cursor = state.hoverIndex>=0 ? "grab" : idleCursor();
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
