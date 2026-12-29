// what the app shows on top of the photo: a numbered frame around every covered
// plate, and for the plate or draft being edited its outline and corners. drawn
// on a canvas of its own that spans the stage in screen pixels, so the markers
// stay crisp and keep their size whatever the zoom or the photo's resolution
import { ANNOTATE, state } from "./state.js";
import { $, view, stage } from "./dom.js";
import { activePoints, unselected, numberOf } from "./plates.js";
import { roundRect } from "./plate.js";

const ACCENT="#2ee6c4", ACCENT_INK="#04261f", SHADE="rgba(4,38,31,.4)", GLOW="rgba(46,230,196,.2)";
const marks=$("#marks"), ctx=marks.getContext("2d");
const centre = pts => ({ x:pts.reduce((a,p)=>a+p.x,0)/pts.length, y:pts.reduce((a,p)=>a+p.y,0)/pts.length });

// a frame clear of the plate with its number above it: shows where something
// was covered without hiding the result
function drawPin(quad, number){
  const xs=quad.map(p=>p.x), ys=quad.map(p=>p.y), pad=6;
  const x=Math.min(...xs)-pad, y=Math.min(...ys)-pad, w=Math.max(...xs)+pad-x, h=Math.max(...ys)+pad-y;
  roundRect(ctx,x,y,w,h,10);
  ctx.lineWidth=10; ctx.strokeStyle=GLOW; ctx.stroke();
  ctx.lineWidth=2; ctx.strokeStyle=ACCENT; ctx.stroke();
  // the badge moves below a plate that sits at the upper edge of the stage
  const bw=28, bh=22, gap=8, above=y-gap-bh>=0;
  const bx=x+w/2, by=above ? y-gap-bh/2 : y+h+gap+bh/2;
  roundRect(ctx,bx-bw/2,by-bh/2,bw,bh,bh/2); ctx.fillStyle=ACCENT; ctx.fill();
  ctx.font="700 13px system-ui"; ctx.textAlign="center"; ctx.textBaseline="middle";
  ctx.fillStyle=ACCENT_INK; ctx.fillText(String(number),bx,by+1);
}

function drawOutline(points){
  ctx.lineWidth=2; ctx.strokeStyle=ACCENT; ctx.setLineDash([8,6]);
  ctx.beginPath(); ctx.moveTo(points[0].x,points[0].y);
  for(let i=1;i<points.length;i++) ctx.lineTo(points[i].x,points[i].y);
  if(points.length===4) ctx.closePath();
  ctx.stroke(); ctx.setLineDash([]);
}
function drawRing(x, y, r, hot, held){
  ctx.beginPath(); ctx.arc(x,y,r,0,7);
  ctx.fillStyle=hot ? "rgba(46,230,196,.3)" : SHADE; ctx.fill();
  ctx.lineWidth=2; ctx.strokeStyle=held ? "#fff" : ACCENT; ctx.stroke();
}
function drawDot(p){
  ctx.beginPath(); ctx.arc(p.x,p.y,4,0,7); ctx.fillStyle="rgba(4,38,31,.75)"; ctx.fill();
  ctx.beginPath(); ctx.arc(p.x,p.y,2.2,0,7); ctx.fillStyle="#fff"; ctx.fill();
}
// a corner of a finished plate: a dot on the exact spot and the grip beside it,
// pushed away from the plate so that even a small plate stays in view
function drawGrip(p, from, hot, held){
  const dx=p.x-from.x, dy=p.y-from.y, dl=Math.hypot(dx,dy)||1, r=hot ? 14 : 12, off=r+2;
  drawRing(p.x+dx/dl*off, p.y+dy/dl*off, r, hot, held);
  drawDot(p);
}
// a corner of the draft: its ring sits on the spot, numbered in the order set
function drawDraftCorner(p, i, hot, held){
  drawRing(p.x, p.y, hot ? 13 : 11, hot, held);
  drawDot(p);
  ctx.font="700 12px system-ui"; ctx.textAlign="center"; ctx.textBaseline="middle";
  ctx.lineWidth=3; ctx.strokeStyle="rgba(4,38,31,.75)"; ctx.strokeText(String(i+1),p.x,p.y-22);
  ctx.fillStyle="#fff"; ctx.fillText(String(i+1),p.x,p.y-22);
}

export function drawMarkers(){
  if(ANNOTATE) return;
  const box=stage.getBoundingClientRect(), photo=view.getBoundingClientRect(), dpr=window.devicePixelRatio||1;
  const w=Math.round(box.width*dpr), h=Math.round(box.height*dpr);
  if(marks.width!==w || marks.height!==h){ marks.width=w; marks.height=h; }
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,box.width,box.height);
  if(!state.NW) return;
  // image px to stage px, through the photo's place on screen (zoom, pan and a running glide included)
  const kx=photo.width/view.width, ky=photo.height/view.height, ox=photo.left-box.left, oy=photo.top-box.top;
  const onStage = quad => quad.map(p=>({ x:ox+p.x*kx, y:oy+p.y*ky }));
  for(const plate of unselected()) drawPin(onStage(plate.quad), numberOf(plate));
  const points=onStage(activePoints());
  if(!points.length) return;
  drawOutline(points);
  const from=centre(points), {dragIndex,hoverIndex,selected}=state;
  points.forEach((p,i)=>{
    const held=i===dragIndex, hot=held || (dragIndex<0 && i===hoverIndex);
    selected ? drawGrip(p,from,hot,held) : drawDraftCorner(p,i,hot,held);
  });
}

let pending=false;
export function scheduleMarkers(){ if(pending) return; pending=true;
  requestAnimationFrame(()=>{ pending=false; drawMarkers(); }); }
// redraw every frame while fn says so (a glide moves the photo without any event)
export function followMarkers(whileTrue){
  const step=()=>{ drawMarkers(); if(whileTrue()) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
// the stage changes size with the window and with the sheet next to it
new ResizeObserver(scheduleMarkers).observe(stage);
