// client-side plate detection via onnxruntime-web: the clean-room pose model
// (/plate-pose.onnx, from bb-trainer) predicts the 4 corner keypoints directly.
// detectPlate returns an array of { quad, score }, one per plate (empty if none,
// or if no model is present). the model is served from public/ (in Drive, not git).
import * as ort from "onnxruntime-web";

ort.env.wasm.wasmPaths = "/ort/";   // served locally, no external CDN
ort.env.wasm.numThreads = 1;        // single thread avoids SharedArrayBuffer/COOP-COEP

const SIZE = 640;
const POSE_CONF = 0.5;   // operating point from the val sweep: ~85% precision at
                         // ~95% recall (0.4 was recall-heavy with more stray boxes)
const POSE_URL = "/plate-pose.onnx";   // served from public/ (in Drive, not git)

let posePromise=null, poseTried=false;
function getPose(){
  if(poseTried) return posePromise;
  poseTried=true;
  const t0=performance.now();
  posePromise = ort.InferenceSession.create(POSE_URL, { executionProviders:["wasm"] })
    .then(s=>{ globalThis.__bbLog?.("model load", performance.now()-t0); return s; })
    .catch(()=>null);   // no model present -> no auto-suggest, user marks manually
  return posePromise;
}

// preload weights so the first detect isn't slow
export function warmDetector(){ getPose().catch(()=>{}); }

// true once a pose model has loaded; false if none is present (detection is a
// premium feature not shipped in the public build). the UI gates on this.
export async function detectorReady(){ return (await getPose()) != null; }

// letterbox src into 640x640 (preserve aspect), return the padded tensor + mapping
function preprocess(src){
  const w=src.width, h=src.height, scale=Math.min(SIZE/w,SIZE/h);
  const nw=Math.round(w*scale), nh=Math.round(h*scale);
  const dx=Math.floor((SIZE-nw)/2), dy=Math.floor((SIZE-nh)/2);
  const c=document.createElement("canvas"); c.width=SIZE; c.height=SIZE;
  const g=c.getContext("2d");
  g.fillStyle="#727272"; g.fillRect(0,0,SIZE,SIZE);
  g.drawImage(src,0,0,w,h,dx,dy,nw,nh);
  const {data}=g.getImageData(0,0,SIZE,SIZE), plane=SIZE*SIZE;
  const arr=new Float32Array(3*plane);
  for(let i=0;i<plane;i++){
    arr[i]=data[i*4]/255; arr[plane+i]=data[i*4+1]/255; arr[2*plane+i]=data[i*4+2]/255;
  }
  return { tensor:new ort.Tensor("float32",arr,[1,3,SIZE,SIZE]), scale, dx, dy };
}

// returns an array of { quad, score }, one per detected plate (empty if no model
// or nothing found); the app fine-tunes each quad
export async function detectPlate(src){
  const pose = await getPose();
  return pose ? detectPose(pose, src) : [];
}

// suppress overlapping duplicate detections (same plate hit by several anchors)
const quadBox = q => { const xs=q.map(p=>p.x), ys=q.map(p=>p.y);
  return { x1:Math.min(...xs), y1:Math.min(...ys), x2:Math.max(...xs), y2:Math.max(...ys) }; };
function iou(a, b){
  const ix=Math.max(0,Math.min(a.x2,b.x2)-Math.max(a.x1,b.x1));
  const iy=Math.max(0,Math.min(a.y2,b.y2)-Math.max(a.y1,b.y1));
  const inter=ix*iy, ua=(a.x2-a.x1)*(a.y2-a.y1)+(b.x2-b.x1)*(b.y2-b.y1)-inter;
  return ua>0 ? inter/ua : 0;
}
function nms(dets, thresh=0.4){
  dets.sort((a,b)=>b.score-a.score);
  const keep=[];
  for(const d of dets){ const box=quadBox(d.quad);
    if(keep.every(k=>iou(box, quadBox(k.quad))<thresh)) keep.push(d); }
  return keep;
}

// anchor grid, reconstructed to match bb-trainer make_anchors() exactly: row-major
// per scale (gy outer, gx inner), scales concatenated in stride order 8,16,32.
const STRIDES=[8,16,32];
let ANCHORS=null;
function buildAnchors(){
  const a=[];
  for(const s of STRIDES){ const n=SIZE/s;
    for(let gy=0;gy<n;gy++) for(let gx=0;gx<n;gx++)
      a.push({ cx:(gx+0.5)*s, cy:(gy+0.5)*s, s });
  }
  return a;
}

// pose backend (clean-room scratch model). output [1, 13, N] channels-first =
// [obj(1), box_ltrb(4), kpt_xy(8)]; obj is sigmoid, kpt are offsets in stride
// units. corner = anchor center + offset*stride, in training order tl,tr,br,bl.
// all anchors above CONF are kept (multi-plate), then NMS drops duplicates.
const FLOOR = 0.1;   // keep low-confidence dets so a UI slider can re-threshold live
let lastRaw = [];    // decoded dets of the last image, above FLOOR (for refilter)
async function detectPose(session, src){
  const tp=performance.now();
  const { tensor, scale, dx, dy }=preprocess(src);
  globalThis.__bbLog?.("preprocess", performance.now()-tp);
  const ti=performance.now();
  const out=await session.run({ [session.inputNames[0]]: tensor });
  globalThis.__bbLog?.("inference", performance.now()-ti);
  const o=out[Object.keys(out)[0]], d=o.data, n=o.dims[2];
  ANCHORS ||= buildAnchors();
  const toX=v=>(v-dx)/scale, toY=v=>(v-dy)/scale;
  const dets=[];
  for(let i=0;i<n;i++){
    const s=d[i];   // channel 0 = obj score
    if(s<FLOOR) continue;
    const a=ANCHORS[i];
    const quad=[];
    for(let j=0;j<4;j++){
      const ox=d[(5+j*2)*n+i], oy=d[(5+j*2+1)*n+i];
      quad.push({ x:toX(a.cx+ox*a.s), y:toY(a.cy+oy*a.s) });
    }
    dets.push({ quad, score:s });
  }
  lastRaw = dets;
  return nms(dets.filter(x => x.score >= POSE_CONF));
}

// re-apply a confidence threshold to the last image's detections (no re-inference)
// -> used by the annotate confidence slider to explore operating points live
export function refilter(conf){ return nms(lastRaw.filter(x => x.score >= conf)); }
