// draws the view canvas: document, live effect preview of the active quad and
// the selection overlay; dom state follows through the ui refresh hooks
import { ANNOTATE, state, settings } from "./state.js";
import { view, vctx } from "./dom.js";
import { doc } from "./document.js";
import { renderEffect, plateLayer } from "./effects.js";

const uiHooks = [];
export const onUiRefresh = fn => { uiHooks.push(fn); };
export function refreshUi(){ uiHooks.forEach(fn=>fn()); }

function render(){
  const {NW,NH,points,stagedPlates}=state;
  vctx.setTransform(1,0,0,1,0,0);
  vctx.clearRect(0,0,NW,NH);
  vctx.drawImage(doc,0,0);
  if(ANNOTATE){
    // transparent dummy-plate guide for every plate (staged + the active one if
    // complete); with the corners right it lines up with the real plate
    const quads = points.length===4 ? [...stagedPlates, points] : stagedPlates;
    for(const q of quads) annoPreview(q);
    drawStaged();
  }
  else if(points.length===4){
    if(settings.mode!=="plate") renderEffect(vctx,points,doc,settings);
    else {
      // while a corner or the whole plate is being dragged, thin it out further
      // so the real plate underneath stays visible to aim at
      const a=(state.dragIndex>=0||state.movingQuad) ? Math.min(settings.plateAlpha,0.55) : settings.plateAlpha;
      if(a<1) plateLayer(vctx,points,doc,settings,a); else renderEffect(vctx,points,doc,settings);
    }
  }
  drawOverlay();
  if(ANNOTATE) drawStagedArrows();
  refreshUi();
}
function annoPreview(q){ if(q.length===4) plateLayer(vctx,q,doc,settings,0.3); }
// annotate: thin dashed outline + number for each already-staged plate
function drawStaged(){
  const {NW,stagedPlates}=state;
  if(!stagedPlates.length) return;
  const s=1.35*NW/(view.getBoundingClientRect().width||NW);
  vctx.save();
  vctx.lineWidth=Math.max(1.2,1.6*s); vctx.strokeStyle="rgba(46,230,196,.55)";
  vctx.setLineDash([6*s,5*s]);
  stagedPlates.forEach((q,i)=>{
    vctx.beginPath(); vctx.moveTo(q[0].x,q[0].y);
    for(let k=1;k<4;k++) vctx.lineTo(q[k].x,q[k].y);
    vctx.closePath(); vctx.stroke();
    const cx=q.reduce((a,p)=>a+p.x,0)/4, cy=q.reduce((a,p)=>a+p.y,0)/4;
    vctx.setLineDash([]);
    vctx.font=`700 ${13*s}px system-ui`; vctx.textAlign="center"; vctx.textBaseline="middle";
    vctx.lineWidth=3*s; vctx.strokeStyle="rgba(5,20,17,.5)"; vctx.strokeText(String(i+1),cx,cy);
    vctx.fillStyle="rgba(46,230,196,.95)"; vctx.fillText(String(i+1),cx,cy);
    vctx.setLineDash([6*s,5*s]); vctx.strokeStyle="rgba(46,230,196,.55)";
  });
  vctx.restore();
}
function drawOverlay(){
  const {NW,points,dragIndex,hoverIndex}=state;
  if(points.length===0) return;
  // markers keep a constant screen size regardless of zoom or image resolution
  const s=1.35*NW/(view.getBoundingClientRect().width||NW);
  vctx.save();
  vctx.lineWidth=Math.max(1.4,2*s);
  vctx.strokeStyle="rgba(46,230,196,.9)";
  vctx.setLineDash([8*s,6*s]);
  vctx.beginPath(); vctx.moveTo(points[0].x,points[0].y);
  for(let i=1;i<points.length;i++) vctx.lineTo(points[i].x,points[i].y);
  if(points.length===4) vctx.closePath();
  vctx.stroke(); vctx.setLineDash([]);
  // quad center to push labels radially outward, clear of the selection
  const gcx=points.reduce((a,p)=>a+p.x,0)/points.length;
  const gcy=points.reduce((a,p)=>a+p.y,0)/points.length;
  const R0=12*s;
  points.forEach((p,i)=>{
    const active=i===dragIndex, hover=(dragIndex<0 && i===hoverIndex);
    const hot=active||hover, R=hot?R0*1.2:R0;
    if(hot){ vctx.beginPath(); vctx.arc(p.x,p.y,R*1.7,0,7);
      vctx.fillStyle=active?"rgba(46,230,196,.20)":"rgba(46,230,196,.12)"; vctx.fill(); }
    // thin, semi-transparent ring; no fill, so the photo stays visible
    vctx.beginPath(); vctx.arc(p.x,p.y,R,0,7);
    vctx.lineWidth=2.2*s; vctx.strokeStyle="rgba(5,20,17,.30)"; vctx.stroke();
    vctx.lineWidth=(hot?1.4:1)*s;
    vctx.strokeStyle=active?"rgba(255,255,255,.95)":hover?"#fff":"rgba(46,230,196,.8)"; vctx.stroke();
    // fine crosshair pinpointing the corner
    const xr=R*0.5;
    const cross=()=>{ vctx.beginPath();
      vctx.moveTo(p.x-xr,p.y-xr); vctx.lineTo(p.x+xr,p.y+xr);
      vctx.moveTo(p.x+xr,p.y-xr); vctx.lineTo(p.x-xr,p.y+xr); vctx.stroke(); };
    vctx.lineCap="round";
    vctx.lineWidth=1.8*s; vctx.strokeStyle="rgba(5,20,17,.30)"; cross();
    vctx.lineWidth=(hot?1.1:0.8)*s;
    vctx.strokeStyle=active?"rgba(255,255,255,.95)":hover?"#fff":"rgba(46,230,196,.9)"; cross();
    vctx.lineCap="butt";
    // index sits outside the ring, away from center
    const dx=p.x-gcx, dy=p.y-gcy, dl=Math.hypot(dx,dy)||1;
    const lx=p.x+dx/dl*R*1.7, ly=p.y+dy/dl*R*1.7;
    vctx.font=`700 ${11*s}px system-ui`;
    vctx.textAlign="center"; vctx.textBaseline="middle";
    vctx.lineWidth=2.6*s; vctx.strokeStyle="rgba(5,20,17,.55)";
    vctx.strokeText(String(i+1),lx,ly);
    vctx.fillStyle="rgba(255,255,255,.85)"; vctx.fillText(String(i+1),lx,ly);
  });
  vctx.restore();
}
// annotate: bold red arrow over every staged (not currently selected) plate so the
// ones still to check stay obvious; the active quad being edited gets none
function drawStagedArrows(){
  const {NW,stagedPlates}=state;
  if(!stagedPlates.length) return;
  const s=NW/(view.getBoundingClientRect().width||NW);   // natural px per screen px
  const L=82*s, HEAD=24*s, GAP=12*s;
  vctx.save();
  vctx.strokeStyle="#ff3b30"; vctx.fillStyle="#ff3b30";
  vctx.lineWidth=Math.max(5,8*s); vctx.lineCap="round"; vctx.lineJoin="round";
  for(const q of stagedPlates){
    const tipX=q.reduce((a,p)=>a+p.x,0)/4, tipY=Math.min(...q.map(p=>p.y))-GAP;
    const tailX=tipX-L*0.45, tailY=tipY-L;        // come in from the upper-left
    vctx.beginPath(); vctx.moveTo(tailX,tailY); vctx.lineTo(tipX,tipY); vctx.stroke();
    const ang=Math.atan2(tipY-tailY, tipX-tailX);
    vctx.beginPath(); vctx.moveTo(tipX,tipY);
    vctx.lineTo(tipX-HEAD*Math.cos(ang-0.45), tipY-HEAD*Math.sin(ang-0.45));
    vctx.lineTo(tipX-HEAD*Math.cos(ang+0.45), tipY-HEAD*Math.sin(ang+0.45));
    vctx.closePath(); vctx.fill();
  }
  vctx.restore();
}
let rafPending = false;
export function scheduleRender(){ if(rafPending)return; rafPending=true;
  requestAnimationFrame(()=>{ rafPending=false; render(); }); }
