// guided tour bridge: the tour drives a demo image + point animation through
// this small api so it can teach the core interaction without touching a
// user's own image
import { ANNOTATE, state } from "./state.js";
import { view } from "./dom.js";
import { vp, clampPan, applyView, resetView } from "./viewport.js";
import { scheduleRender } from "./render.js";
import { detectOn } from "./detection.js";
import { loadImage, unloadImage } from "./image.js";
import { resetHistory } from "./history.js";
import { activePoints, replacePlates, placePoint } from "./plates.js";
import { initTour } from "./tour.js";
import demoUrl from "./assets/demo.jpg";

// tunable demo values (normalized 0..1)
const DEMO_QUAD=[[0.074,0.552],[0.194,0.549],[0.196,0.598],[0.075,0.602]];
const DEMO_FOCUS={zoom:5, cx:0.135, cy:0.575};   // zoom + center the demo homes in on
let demoTimers=[], demoCycle=0;
const clearDemoAnim=()=>{ demoTimers.forEach(clearTimeout); demoTimers=[]; };
const demoPts=()=>DEMO_QUAD.map(([u,v])=>({x:u*state.NW,y:v*state.NH}));
// the demo plates are staged, not edited: no undo steps pile up behind the tour
function showDemo(quads){ replacePlates(quads); resetHistory(); scheduleRender(); }
function tourLoadDemo(){
  return new Promise(res=>{
    const img=new Image();
    img.onload=()=>{ loadImage(img); res(); };
    img.onerror=res; img.src=demoUrl;
  });
}
// smoothly move a normalized image point to the stage center at a given zoom
function tourFocus(){
  const {zoom:z,cx,cy}=DEMO_FOCUS;
  view.classList.add("tour-zooming");
  vp.zoom=z; vp.panX=-(cx-0.5)*view.offsetWidth*z; vp.panY=-(cy-0.5)*view.offsetHeight*z;
  clampPan(); applyView();
  demoTimers.push(setTimeout(()=>view.classList.remove("tour-zooming"),550));
}
function tourReset(){
  view.classList.add("tour-zooming");
  resetView();
  demoTimers.push(setTimeout(()=>view.classList.remove("tour-zooming"),550));
}
function tourShowPoints(kind){
  clearDemoAnim();
  if(!state.NW) return;
  if(kind==="none"){ showDemo([]); tourReset(); return; }
  tourFocus();                       // zoom onto the plate so it's readable on mobile
  if(kind==="all"){ showDemo([demoPts()]); return; }
  loopCorners();                     // repeat while the step stays active
}
// ease a corner from its current spot to a target over dur ms (start captured
// on the first frame so it works within the scheduled timeline)
function tweenTo(i,target,startMs,dur){
  const n=Math.max(1,Math.round(dur/40)); let from=null;
  for(let f=0;f<=n;f++) demoTimers.push(setTimeout(()=>{
    const pts=activePoints();
    if(pts.length<4) return;
    if(f===0) from={x:pts[i].x,y:pts[i].y};
    if(!from) return;
    const t=f/n, e=t<0.5?2*t*t:1-Math.pow(-2*t+2,2)/2;   // easeInOut
    pts[i]={x:from.x+(target.x-from.x)*e, y:from.y+(target.y-from.y)*e};
    scheduleRender();
  },startMs+f*40));
}
// a point pushed radially outward from the quad center
function outward(i,k){
  const q=demoPts(), cx=(q[0].x+q[1].x+q[2].x+q[3].x)/4, cy=(q[0].y+q[1].y+q[2].y+q[3].y)/4;
  const dx=q[i].x-cx, dy=q[i].y-cy, dl=Math.hypot(dx,dy)||1;
  return {x:q[i].x+dx/dl*state.NW*k, y:q[i].y+dy/dl*state.NW*k};
}
// one cycle: place corners, drag one corner out and leave it, drag another out,
// then move both back onto the plate. rotating which corners move each cycle
// keeps it varied and shows every corner is freely draggable
function loopCorners(){
  const q=demoPts();
  const A=demoCycle%4, B=(demoCycle+2)%4; demoCycle++;   // two opposite corners, rotating
  showDemo([]);
  let t=350;
  q.forEach((p,i)=>demoTimers.push(setTimeout(()=>{ placePoint({x:p.x,y:p.y}); scheduleRender(); },t+i*440)));
  t+=4*440+550;
  tweenTo(A, outward(A,0.028), t, 550); t+=550+750;      // drag A out, leave it
  tweenTo(B, outward(B,0.028), t, 550); t+=550+900;      // then drag B out, leave it
  tweenTo(A, q[A], t, 500); tweenTo(B, q[B], t, 500); t+=500+950;   // both snap back
  demoTimers.push(setTimeout(loopCorners, t));           // loop
}
function tourClearDemo(){
  clearDemoAnim();
  unloadImage();
}

export function initTourBridge(){
  if(!ANNOTATE) initTour({
    hasImage:()=>state.NW>0,
    loadDemo:tourLoadDemo,
    showPoints:tourShowPoints,
    clearDemo:tourClearDemo,
    detects:()=>detectOn(),   // tour wording follows the rollout phase
  });
}
