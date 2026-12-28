import "./style.css";
import { initTour } from "./tour.js";
import { detectPlate, detectorReady, refilter } from "./detect.js";
import demoUrl from "./assets/demo.jpg";
import feMtlUrl from "./assets/fonts/GL-Nummernschild-Mtl.ttf";
import feEngUrl from "./assets/fonts/GL-Nummernschild-Eng.ttf";

const $ = s => document.querySelector(s);

// /?annotate strips the app to the corner picker + save/skip for the bb-trainer
// harness: no guided tour, no effect ui
const ANNOTATE = new URLSearchParams(location.search).has("annotate");
// post a line to the annotate status bar (no-op outside annotate mode)
const anStatus = m => { const s=document.getElementById("anStatus"); if(s) s.textContent=m; };

// FE-Schrift (GL-Nummernschild, free license) hosted locally; re-render once ready
Promise.all([
  new FontFace("FE-Mittelschrift",`url(${feMtlUrl})`).load(),
  new FontFace("FE-Engschrift",`url(${feEngUrl})`).load(),
]).then(fonts=>{ fonts.forEach(f=>document.fonts.add(f)); scheduleRender(); })
  .catch(()=>{});

// ---- state ----
const view = $("#view"), vctx = view.getContext("2d");
const stage = $("#stage");
const doc = document.createElement("canvas"), dctx = doc.getContext("2d");
let NW=0, NH=0;                 // natural dimensions
let points = [];               // current quad points in natural coords [{x,y}]
let stagedPlates = [];         // annotate: completed quads awaiting save (multi-plate)
let ratingValue = null;        // annotate: optional slider rating for the current image (0..1) or null
let anBadge = null, badgeTimer = null, anCountEl = null;   // annotate: found-badge + persistent count chip
let dragIndex = -1;
let hoverIndex = -1;
// view transform (css) for zoom/pan; lets you place points precisely on mobile
let zoom=1, panX=0, panY=0;
const pointers=new Map();      // active pointer id -> client {x,y}
let pinch=null;                // {dist,midX,midY} while two fingers are down
let panning=false;             // single-pointer drag on empty space pans the view
let movingQuad=false, moveFrom=null;   // annotate: drag the whole quad as one
let reselectIdx=-1;            // annotate: staged plate under the press, for tap-to-reselect
let annoTex=null;              // annotate: offscreen for the transparent plate guide
let downClient=null;           // press origin in client coords (tap vs pan/place)
const ORDER = ["oben-links","oben-rechts","unten-rechts","unten-links"];
let mode = "plate";
let blurAmt = 26;
let plateText = "AB CD 123";
let lightAdapt = 0.42, wearAmt = 0.02;
let plateAlpha = 1;            // PREVIEW opacity only; applying always draws opaque
let holderOn = false, holderText = "www.meine-website.de";
const history = [];            // snapshots (canvases) for undo
let rafPending = false;

// ---- plate templates ----
const TEMPLATES = [
  {id:"de",    name:"Deutschland – Standard (schwarz)",     country:"D",  textColor:"#111",     seal:true},
  {id:"de-red",name:"Deutschland – Händler (rot)",          country:"D",  textColor:"#c8102e",  seal:true},
  {id:"de-grn",name:"Deutschland – Grün (steuerbefreit)",   country:"D",  textColor:"#177a3a",  seal:true},
  {id:"de-kz", name:"Deutschland – Kurzzeit (gelb)",        country:"D",  textColor:"#111",     seal:true, yellowBand:true},
  {id:"at",    name:"Österreich",                           country:"A",  textColor:"#111"},
  {id:"ch",    name:"Schweiz",                              country:"CH", textColor:"#111"},
  {id:"fr",    name:"Frankreich",                           country:"F",  textColor:"#111"},
  {id:"nl",    name:"Niederlande (gelb)",                   country:"NL", textColor:"#111", plateBg:"#f4c400"},
  {id:"pl",    name:"Polen",                                country:"PL", textColor:"#111"},
  {id:"it",    name:"Italien",                              country:"I",  textColor:"#111"},
  {id:"es",    name:"Spanien",                              country:"E",  textColor:"#111"},
  {id:"be",    name:"Belgien",                              country:"B",  textColor:"#111"},
];
let tpl = TEMPLATES[0];
let plateSide = "front";      // front = nur Stempelplakette · rear = HU + Stempel
let huMM = 12, huYY = 2027;   // HU-Plakette Monat/Jahr
let seasonOn = false, seasonFrom = "03", seasonTo = "10";

// ---- geometry: homography (4->4) ----
function solveHomography(src, dst){
  // src,dst arrays of 4 {x,y}. Returns [h0..h7] with h8=1.
  const A=[], b=[];
  for(let i=0;i<4;i++){
    const {x,y}=src[i], {x:u,y:v}=dst[i];
    A.push([x,y,1,0,0,0,-x*u,-y*u]); b.push(u);
    A.push([0,0,0,x,y,1,-x*v,-y*v]); b.push(v);
  }
  return gauss(A,b);
}
function gauss(A,b){
  const n=b.length;
  for(let i=0;i<n;i++){
    let p=i;
    for(let r=i+1;r<n;r++) if(Math.abs(A[r][i])>Math.abs(A[p][i])) p=r;
    [A[i],A[p]]=[A[p],A[i]]; [b[i],b[p]]=[b[p],b[i]];
    const piv=A[i][i]||1e-9;
    for(let c=i;c<n;c++) A[i][c]/=piv; b[i]/=piv;
    for(let r=0;r<n;r++){ if(r===i)continue; const f=A[r][i];
      for(let c=i;c<n;c++) A[r][c]-=f*A[i][c]; b[r]-=f*b[i]; }
  }
  return b;
}
const applyH=(H,x,y)=>{ const w=H[6]*x+H[7]*y+1;
  return [(H[0]*x+H[1]*y+H[2])/w,(H[3]*x+H[4]*y+H[5])/w]; };

// draw a texture canvas warped onto quad (perspective via triangle mesh)
function drawWarped(ctx, tex, quad){
  const tw=tex.width, th=tex.height;
  const srcC=[{x:0,y:0},{x:tw,y:0},{x:tw,y:th},{x:0,y:th}];
  const H=solveHomography(srcC,quad);
  const NX=44, NY=10;
  const gx=(i,j)=>{ const sx=tw*i/NX, sy=th*j/NY; const [dx,dy]=applyH(H,sx,sy);
    return {sx,sy,dx,dy}; };
  for(let j=0;j<NY;j++) for(let i=0;i<NX;i++){
    const a=gx(i,j), b=gx(i+1,j), c=gx(i+1,j+1), d=gx(i,j+1);
    tri(ctx,tex,a,b,c); tri(ctx,tex,a,c,d);
  }
}
function tri(ctx,tex,p0,p1,p2){
  // expand destination triangle slightly to avoid hairline seams
  const cx=(p0.dx+p1.dx+p2.dx)/3, cy=(p0.dy+p1.dy+p2.dy)/3, k=0.6;
  const e=p=>({x:p.dx+(p.dx-cx===0?0:Math.sign(p.dx-cx))*k,
               y:p.dy+(p.dy-cy===0?0:Math.sign(p.dy-cy))*k});
  const q0=e(p0),q1=e(p1),q2=e(p2);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(q0.x,q0.y); ctx.lineTo(q1.x,q1.y); ctx.lineTo(q2.x,q2.y); ctx.closePath();
  ctx.clip();
  // affine mapping src(p*.sx,sy) -> dst(p*.dx,dy)
  const x0=p0.sx,y0=p0.sy,x1=p1.sx,y1=p1.sy,x2=p2.sx,y2=p2.sy;
  const u0=p0.dx,v0=p0.dy,u1=p1.dx,v1=p1.dy,u2=p2.dx,v2=p2.dy;
  const den=x0*(y1-y2)-x1*(y0-y2)+x2*(y0-y1);
  if(Math.abs(den)<1e-6){ ctx.restore(); return; }
  const a=(u0*(y1-y2)-u1*(y0-y2)+u2*(y0-y1))/den;
  const c=(x0*(u1-u2)-x1*(u0-u2)+x2*(u0-u1))/den;
  const e2=(x0*(y1*u2-y2*u1)-x1*(y0*u2-y2*u0)+x2*(y0*u1-y1*u0))/den;
  const b2=(v0*(y1-y2)-v1*(y0-y2)+v2*(y0-y1))/den;
  const d2=(x0*(v1-v2)-x1*(v0-v2)+x2*(v0-v1))/den;
  const f2=(x0*(y1*v2-y2*v1)-x1*(y0*v2-y2*v0)+x2*(y0*v1-y1*v0))/den;
  ctx.setTransform(a,b2,c,d2,e2,f2);
  ctx.drawImage(tex,0,0);
  ctx.setTransform(1,0,0,1,0,0);
  ctx.restore();
}

// ---- effects (target ctx, quad in natural coords) ----
function pathQuad(ctx,q){ ctx.beginPath(); ctx.moveTo(q[0].x,q[0].y);
  for(let i=1;i<4;i++) ctx.lineTo(q[i].x,q[i].y); ctx.closePath(); }

function fxBar(ctx,q){ ctx.save(); pathQuad(ctx,q); ctx.fillStyle="#080808"; ctx.fill(); ctx.restore(); }

function fxBlur(ctx,q,src){
  const tmp=document.createElement("canvas"); tmp.width=NW; tmp.height=NH;
  const t=tmp.getContext("2d"); t.filter=`blur(${blurAmt}px)`; t.drawImage(src,0,0);
  ctx.save(); pathQuad(ctx,q); ctx.clip(); ctx.drawImage(tmp,0,0); ctx.restore();
}

function fxPlate(ctx,q){
  // adopt the white tone of the covered region as the plate base color
  let bg=null;
  if(lightAdapt>0 && !tpl.plateBg){
    const L=regionLight(q,6,2);
    if(L){ const base=[244,245,243];
      bg=`rgb(${base.map((b,i)=>Math.round(b+(L.ref[i]-b)*lightAdapt)).join(",")})`; }
  }
  let tex=buildPlate(plateText, q, tpl, bg), quad=q, rad=tex.height*0.09;
  if(holderOn){ const h=buildHolder(tex,q); tex=h.tex; quad=h.quad; rad=h.rad; }
  if(wearAmt>0) applyWear(tex);
  if(lightAdapt>0) applyLighting(tex,quad);
  if(wearAmt>0||lightAdapt>0){
    // effects composite over the transparent corners; re-mask to shape
    const g=tex.getContext("2d");
    g.save(); g.globalCompositeOperation="destination-in";
    roundRect(g,0,0,tex.width,tex.height,rad); g.fill(); g.restore();
  }
  drawWarped(ctx, soften(tex), quad);   // always opaque; see-through is preview only
}

// plastic holder frame around the plate with dealer/website print on the
// bottom bar; the expanded quad is extrapolated through the plate homography
// so the frame stays perspective-correct around the user's quad
function buildHolder(plate,q){
  const W=plate.width, Hh=plate.height;
  const ms=Math.round(Hh*0.055), mt=ms, mb=Math.round(Hh*0.26);
  const w2=W+2*ms, h2=Hh+mt+mb;
  const c=document.createElement("canvas"); c.width=w2; c.height=h2;
  const g=c.getContext("2d"), rad=Hh*0.10;
  const body=g.createLinearGradient(0,0,0,h2);
  body.addColorStop(0,"#2b2e31"); body.addColorStop(0.5,"#1b1d1f"); body.addColorStop(1,"#232527");
  g.fillStyle=body; roundRect(g,0,0,w2,h2,rad); g.fill();
  // subtle plastic sheen on the upper edge
  g.strokeStyle="rgba(255,255,255,0.10)"; g.lineWidth=Math.max(1.5,Hh*0.012);
  roundRect(g,g.lineWidth,g.lineWidth,w2-2*g.lineWidth,h2-2*g.lineWidth,rad*0.9); g.stroke();
  // recess shadow behind the plate
  g.save(); g.shadowColor="rgba(0,0,0,0.55)"; g.shadowBlur=Hh*0.05;
  g.fillStyle="#0c0d0e"; roundRect(g,ms-Hh*0.015,mt-Hh*0.015,W+Hh*0.03,Hh+Hh*0.03,Hh*0.09); g.fill();
  g.restore();
  g.drawImage(plate,ms,mt);
  const txt=(holderText||"").trim();
  if(txt){
    g.textAlign="center"; g.textBaseline="alphabetic";
    const setF=px=>{ g.font=`600 ${px}px system-ui,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif`;
      try{ g.letterSpacing=`${px*0.04}px`; }catch(e){} };
    // caps fill the bar with just a thin margin; measured cap height, not em
    let capTarget=mb*0.66;
    setF(100);
    const cap100=g.measureText("MH").actualBoundingBoxAscent||72;
    let fs=capTarget*100/cap100;
    setF(fs);
    const maxw=w2*0.92, tw=g.measureText(txt).width;
    if(tw>maxw){ const k=maxw/tw; fs*=k; capTarget*=k; setF(fs); }
    g.fillStyle="#fafcff";
    g.fillText(txt, w2/2, mt+Hh+mb*0.5+capTarget*0.5);
    try{ g.letterSpacing="0px"; }catch(e){}
  }
  const Hm=solveHomography([{x:0,y:0},{x:W,y:0},{x:W,y:Hh},{x:0,y:Hh}],q);
  const quad=[[-ms,-mt],[W+ms,-mt],[W+ms,Hh+mb],[-ms,Hh+mb]]
    .map(([x,y])=>{ const [dx,dy]=applyH(Hm,x,y); return {x:dx,y:dy}; });
  return {tex:c, quad, rad};
}

// sample the covered photo region on a texture-space grid; bright-percentile
// blocks pick the plate background and ignore the dark original glyphs
function regionLight(q,GX,GY){
  const xs=q.map(p=>p.x), ys=q.map(p=>p.y);
  const bx=Math.max(0,Math.floor(Math.min(...xs))), by=Math.max(0,Math.floor(Math.min(...ys)));
  const bw=Math.min(NW,Math.ceil(Math.max(...xs)))-bx, bh=Math.min(NH,Math.ceil(Math.max(...ys)))-by;
  if(bw<4||bh<4) return null;
  const SW=144, SH=Math.max(12,Math.min(144,Math.round(SW*bh/bw)));
  const sc=document.createElement("canvas"); sc.width=SW; sc.height=SH;
  const sg=sc.getContext("2d");
  sg.drawImage(doc,bx,by,bw,bh,0,0,SW,SH);
  const px=sg.getImageData(0,0,SW,SH).data;
  const Hm=solveHomography([{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],q);
  const cells=[];
  for(let j=0;j<=GY;j++) for(let i=0;i<=GX;i++){
    const [ix,iy]=applyH(Hm,i/GX,j/GY);
    const cx=(ix-bx)/bw*SW, cy=(iy-by)/bh*SH;
    const R=2, block=[];
    for(let dy=-R;dy<=R;dy++) for(let dx=-R;dx<=R;dx++){
      const sx=Math.max(0,Math.min(SW-1,Math.round(cx+dx))), sy=Math.max(0,Math.min(SH-1,Math.round(cy+dy)));
      const o=(sy*SW+sx)*4; block.push([px[o],px[o+1],px[o+2],px[o]+2*px[o+1]+px[o+2]]);
    }
    block.sort((a,b)=>a[3]-b[3]);
    cells.push(block[Math.floor(block.length*0.8)]);
  }
  const ref=[0,1,2].map(c=>{ const v=cells.map(s=>s[c]).sort((a,b)=>a-b);
    return Math.max(40, v[Math.floor(v.length*0.92)]); });
  return {cells, ref, GX, GY};
}

// match plate lighting to the photo: normalize the sampled grid to its white
// point and multiply the gradient back onto the texture. coarse grid on
// purpose so only the light falloff carries over, not the old surface detail
function applyLighting(tex,q){
  const L=regionLight(q,18,5);
  if(!L) return;
  const {cells,ref,GX,GY}=L;
  const lm=document.createElement("canvas"); lm.width=GX+1; lm.height=GY+1;
  const lg=lm.getContext("2d"), li=lg.createImageData(GX+1,GY+1);
  cells.forEach((s,k)=>{
    for(let c=0;c<3;c++){
      let f=Math.min(1,Math.max(0.35,s[c]/ref[c]));
      f=1+(f-1)*lightAdapt;
      li.data[k*4+c]=Math.round(f*255);
    }
    li.data[k*4+3]=255;
  });
  lg.putImageData(li,0,0);
  const g=tex.getContext("2d");
  g.save(); g.globalCompositeOperation="multiply"; g.imageSmoothingQuality="high";
  g.drawImage(lm,0,0,tex.width,tex.height); g.restore();
}

// subtle grime, grain and a contrast lift so the plate doesn't read as a sticker
function applyWear(tex){
  const W=tex.width, Hh=tex.height, g=tex.getContext("2d");
  const rnd=mulberry32(7);
  g.save();
  // mute the fresh white a little
  g.fillStyle=`rgba(148,146,142,${0.10*wearAmt})`; g.fillRect(0,0,W,Hh);
  // dirt patches, heavier towards edges and bottom
  g.globalCompositeOperation="multiply";
  const n=3+Math.round(7*wearAmt);
  for(let i=0;i<n;i++){
    const dx=rnd()*W, dy=Hh*(rnd()<0.7?0.5+rnd()*0.5:rnd()*0.5), dr=Hh*(0.25+rnd()*0.6);
    const a=(0.04+rnd()*0.09)*wearAmt;
    const rg=g.createRadialGradient(dx,dy,0,dx,dy,dr);
    rg.addColorStop(0,`rgba(96,88,74,${a})`); rg.addColorStop(1,"rgba(96,88,74,0)");
    g.fillStyle=rg; g.fillRect(dx-dr,dy-dr,dr*2,dr*2);
  }
  // grime along the frame
  g.strokeStyle=`rgba(70,64,55,${0.22*wearAmt})`;
  g.lineWidth=Hh*0.07; g.filter=`blur(${Hh*0.035}px)`;
  roundRect(g,Hh*0.05,Hh*0.05,W-Hh*0.10,Hh-Hh*0.10,Hh*0.09); g.stroke();
  g.filter="none";
  // grain
  g.globalCompositeOperation="overlay"; g.globalAlpha=0.35*wearAmt;
  g.imageSmoothingEnabled=false;
  g.drawImage(grainTile(rnd),0,0,W,Hh);
  g.restore();
}
let grainC=null;
function grainTile(rnd){
  if(grainC) return grainC;
  const c=document.createElement("canvas"); c.width=512; c.height=128;
  const cg=c.getContext("2d"), id=cg.createImageData(512,128);
  for(let i=0;i<id.data.length;i+=4){
    const v=128+(rnd()-0.5)*56|0;
    id.data[i]=id.data[i+1]=id.data[i+2]=v; id.data[i+3]=255;
  }
  cg.putImageData(id,0,0); grainC=c; return c;
}
// tiny defocus so the render matches photo sharpness and edges lose the cut-out look
function soften(tex){
  const r=tex.width*(0.0010+0.0016*wearAmt);
  const c=document.createElement("canvas"); c.width=tex.width; c.height=tex.height;
  const g=c.getContext("2d"); g.filter=`blur(${r}px)`; g.drawImage(tex,0,0);
  return c;
}
// deterministic prng so grime doesn't flicker between renders
function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0;
  let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t;
  return ((t^t>>>14)>>>0)/4294967296; }; }

// build a plate texture sized from the quad, styled by template
function buildPlate(text, q, t, bgOverride){
  const wpx=Math.hypot(q[1].x-q[0].x,q[1].y-q[0].y);
  const W=Math.max(600,Math.min(2600,Math.round(wpx*2)));
  const H=Math.round(W*110/520);
  const c=document.createElement("canvas"); c.width=W; c.height=H;
  const g=c.getContext("2d");
  const r=H*0.09;
  // body
  g.fillStyle=bgOverride||t.plateBg||"#f4f5f3"; roundRect(g,0,0,W,H,r); g.fill();
  g.lineWidth=Math.max(2,H*0.035); g.strokeStyle="#111";
  roundRect(g,g.lineWidth/2,g.lineWidth/2,W-g.lineWidth,H-g.lineWidth,r); g.stroke();
  // embossed rim: soft highlight just inside the border
  const bl=g.lineWidth;
  g.lineWidth=Math.max(1,H*0.014); g.strokeStyle="rgba(255,255,255,0.30)";
  roundRect(g,bl*1.55,bl*1.55,W-3.1*bl,H-3.1*bl,r*0.75); g.stroke();

  // EU band (blue) with country code; real width is 45mm on a 110mm plate
  const band=H*0.41;
  g.save(); roundRect(g,0,0,band,H,r); g.clip();
  g.fillStyle="#003399"; g.fillRect(0,0,band,H); g.restore();
  g.fillStyle="#ffcc00";
  const scx=band/2, scy=H*0.30, sr=band*0.32;
  g.beginPath();
  for(let i=0;i<12;i++){ const a=-Math.PI/2+i*Math.PI/6;
    star(g,scx+Math.cos(a)*sr,scy+Math.sin(a)*sr,band*0.085,band*0.038,5); }
  g.fill();
  // country letters, auto-fit
  g.fillStyle="#fff"; g.textAlign="center"; g.textBaseline="middle";
  let cfs=H*0.22;
  g.font=`700 ${cfs}px "Arial Narrow",Arial,sans-serif`;
  const cw=g.measureText(t.country).width, maxw=band*0.74;
  if(cw>maxw){ cfs*=maxw/cw; g.font=`700 ${cfs}px "Arial Narrow",Arial,sans-serif`; }
  g.fillText(t.country, scx, H*0.78);

  // optional yellow expiry band on the right (Kurzzeitkennzeichen)
  let rightEdge = W - H*0.10;
  const isDE = t.country==="D";
  if(t.yellowBand){
    const sw=H*0.42, sx=W-sw;
    g.save(); roundRect(g,0,0,W,H,r); g.clip();
    g.fillStyle="#f4c400"; g.fillRect(sx,0,sw,H);
    g.strokeStyle="#111"; g.lineWidth=H*0.02;
    g.beginPath(); g.moveTo(sx,0); g.lineTo(sx,H); g.stroke(); g.restore();
    g.fillStyle="#111"; g.textAlign="center"; g.textBaseline="middle";
    g.font=`800 ${H*0.26}px "Arial Narrow",Arial,sans-serif`;
    ["12","04","26"].forEach((d,i)=> g.fillText(d, sx+sw/2, H*(0.24+i*0.26)));
    rightEdge = sx - H*0.06;
  } else if(isDE && seasonOn){
    // Saison: two stacked months on the right, black on white
    const sw=H*0.42, sx=rightEdge-sw;
    g.fillStyle="#111"; g.textAlign="center"; g.textBaseline="middle";
    g.font=`800 ${H*0.30}px "Arial Narrow",Arial,sans-serif`;
    g.fillText(pad2(seasonFrom), sx+sw/2, H*0.29);
    g.fillText(pad2(seasonTo),   sx+sw/2, H*0.71);
    g.lineWidth=H*0.028; g.strokeStyle="#111";
    g.beginPath(); g.moveTo(sx+sw*0.18,H*0.5); g.lineTo(sx+sw*0.82,H*0.5); g.stroke();
    rightEdge = sx - H*0.04;
  }

  // registration text + seals
  const parts=(text||"").trim().split(/\s+/).filter(Boolean);
  const x0=band+H*0.10, areaW=rightEdge-x0;
  let feFam="FE-Mittelschrift";
  const setFont=px=>{
    g.font = isDE ? `${px}px "${feFam}","Arial Narrow",Arial,sans-serif`
                  : `800 ${px}px "Arial Narrow","Helvetica Neue",Arial,sans-serif`;
    try{ g.letterSpacing = isDE ? "0px" : `${px*0.05}px`; }catch(e){}
  };
  g.fillStyle=t.textColor||"#111"; g.textBaseline="alphabetic";
  // size by visible cap height (real glyphs are 75mm on a 110mm plate), not
  // by em size; fonts leave very different headroom in the em box
  const capTarget=H*(isDE?0.68:0.60);
  setFont(100);
  const cap100=g.measureText("H").actualBoundingBoxAscent||72;
  const fs=capTarget*100/cap100;
  setFont(fs);

  // stempelplakette 45mm; slot is one seal diameter
  let sealR = isDE ? H*0.205 : 0;
  let sealSlot = sealR*2;
  const gap = fs*0.14;
  const first=parts[0]||"", rest=parts.slice(1).join(" ");
  let wFirst=first?g.measureText(first).width:0;
  let wRest=rest?g.measureText(rest).width:0;
  let sSpace=(sealSlot&&first)?(gap+sealSlot):0;
  let total=wFirst+sSpace+(rest?gap+wRest:0);
  // real plates switch to the narrow Engschrift before shrinking
  if(isDE && total>areaW){
    feFam="FE-Engschrift"; setFont(fs);
    wFirst=first?g.measureText(first).width:0; wRest=rest?g.measureText(rest).width:0;
    total=wFirst+sSpace+(rest?gap+wRest:0);
  }
  let sc=1; if(total>areaW) sc=areaW/total;
  if(sc<1){ setFont(fs*sc); wFirst=first?g.measureText(first).width:0; wRest=rest?g.measureText(rest).width:0; }
  // seals never shrink, only the type does
  const sR=sealR, sSlot=sealSlot, sGap=gap*sc;
  sSpace=(sSlot&&first)?(sGap+sSlot):0;
  total=wFirst+sSpace+(rest?sGap+wRest:0);
  let cx=x0+Math.max(0,(areaW-total)/2);
  // alphabetic baseline so the caps sit optically centered
  const midY=H*0.5+capTarget*sc/2;
  // embossed glyphs: highlight above, shadow below, face on top
  const emboss=(str,x,y)=>{
    const d=Math.max(1,H*0.012);
    g.fillStyle="rgba(255,255,255,0.55)"; g.fillText(str,x-d*0.6,y-d);
    g.fillStyle="rgba(0,0,0,0.35)"; g.fillText(str,x+d*0.6,y+d);
    g.fillStyle=t.textColor||"#111"; g.fillText(str,x,y);
  };
  g.textAlign="left";
  if(first){ emboss(first,cx,midY); cx+=wFirst+sGap; }
  if(sSlot&&first){
    const scx=cx+sSlot/2;
    // seals keep their fzv mounting spot: stempel in the lower half, HU
    // (35mm) above it on rear plates only; never vertically centered. on
    // rear the stempel drops further to leave a clear gap below the HU
    if(isDE && plateSide==="rear"){
      drawHU(g, scx, H*0.26, H*0.15, huMM, huYY);
      drawStempel(g, scx, H*0.67, sR);
    } else {
      drawStempel(g, scx, H*0.62, sR);
    }
    cx+=sSlot+sGap;
  }
  if(rest){ setFont(fs*sc); emboss(rest,cx,midY); }
  try{ g.letterSpacing="0px"; }catch(e){}
  return c;
}
function pad2(v){ v=String(v).trim(); return v.length<2?("0"+v).slice(-2):v.slice(0,2); }

// Stempelplakette (Zulassungssiegel): Landeswappen-Siegel, vorn + hinten
function drawStempel(g,cx,cy,r){
  g.save();
  g.beginPath(); g.arc(cx,cy,r,0,7); g.fillStyle="#eef0f2"; g.fill();
  g.lineWidth=r*0.30; g.strokeStyle="#1f7a3d";           // farbiger Siegelring
  g.beginPath(); g.arc(cx,cy,r*0.85,0,7); g.stroke();
  g.lineWidth=r*0.05; g.strokeStyle="#0c4d26";
  g.beginPath(); g.arc(cx,cy,r*0.985,0,7); g.stroke();
  g.beginPath(); g.arc(cx,cy,r*0.68,0,7); g.stroke();
  // tiny arc lettering hint (top + bottom)
  g.fillStyle="#eef0f2";
  for(let i=0;i<11;i++){ const a=-2.2+i*0.4; dot(g,cx+Math.cos(a)*r*0.85,cy+Math.sin(a)*r*0.85,r*0.05); }
  for(let i=0;i<9;i++){ const a=0.95+i*0.4; dot(g,cx+Math.cos(a)*r*0.85,cy+Math.sin(a)*r*0.85,r*0.05); }
  // Wappen-Andeutung (Schild)
  g.fillStyle="#0c4d26";
  const sw=r*0.46, sh=r*0.58, ty=cy-sh*0.42;
  g.beginPath(); g.moveTo(cx-sw/2,ty); g.lineTo(cx+sw/2,ty);
  g.lineTo(cx+sw/2,ty+sh*0.5);
  g.quadraticCurveTo(cx+sw/2,ty+sh, cx,ty+sh);
  g.quadraticCurveTo(cx-sw/2,ty+sh, cx-sw/2,ty+sh*0.5);
  g.closePath(); g.fill();
  g.restore();
}
function dot(g,x,y,rr){ g.beginPath(); g.arc(x,y,rr,0,7); g.fill(); }

// HU-Plakette (TÜV): rund, farbig nach Jahr, nur hinten, oberhalb der Stempelplakette
function drawHU(g,cx,cy,r,mm,yy){
  g.save();
  g.beginPath(); g.arc(cx,cy,r,0,7); g.fillStyle=huColor(yy); g.fill();
  g.lineWidth=r*0.07; g.strokeStyle="#111"; g.beginPath(); g.arc(cx,cy,r*0.95,0,7); g.stroke();
  // Stundenstriche
  g.strokeStyle="#111"; g.lineWidth=r*0.05;
  for(let i=0;i<12;i++){ const a=i*Math.PI/6;
    g.beginPath(); g.moveTo(cx+Math.cos(a)*r*0.88,cy+Math.sin(a)*r*0.88);
    g.lineTo(cx+Math.cos(a)*r*0.74,cy+Math.sin(a)*r*0.74); g.stroke(); }
  // schwarzer Monatsbalken am Rand
  const ma=-Math.PI/2 + ((mm%12))*Math.PI/6;
  g.lineWidth=r*0.16; g.lineCap="butt";
  g.beginPath(); g.arc(cx,cy,r*0.82, ma-0.26, ma+0.26); g.stroke();
  // Jahr (2-stellig) in der Mitte
  g.fillStyle="#111"; g.textAlign="center"; g.textBaseline="middle";
  g.font=`800 ${r*0.92}px "Arial Narrow",Arial,sans-serif`;
  g.fillText(String(yy).slice(-2), cx, cy+r*0.05);
  // Monat oben
  g.font=`800 ${r*0.44}px "Arial Narrow",Arial,sans-serif`;
  g.fillText(String(mm), cx, cy-r*0.56);
  g.restore();
}
// HU-Farbzyklus (6 Jahre): 2026 blau, dann gelb, braun, rosa, grün, orange
function huColor(yy){
  const map={0:"#7a5230",1:"#e6a0c6",2:"#3f9a43",3:"#e8842a",4:"#0f63b8",5:"#f2c400"};
  return map[((yy%6)+6)%6];
}
function star(g,cx,cy,ro,ri,pts){
  g.moveTo(cx,cy-ro);
  for(let i=0;i<pts*2;i++){ const rr=i%2?ri:ro, a=-Math.PI/2+i*Math.PI/pts;
    g.lineTo(cx+Math.cos(a)*rr,cy+Math.sin(a)*rr); }
  g.closePath();
}
function roundRect(g,x,y,w,h,r){ g.beginPath();
  g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r);
  g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); }

// ---- rendering ----
function render(){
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
    if(mode==="bar") fxBar(vctx,points);
    else if(mode==="blur") fxBlur(vctx,points,doc);
    else {
      // while a corner or the whole plate is being dragged, thin it out further
      // so the real plate underneath stays visible to aim at
      const a=(dragIndex>=0||movingQuad) ? Math.min(plateAlpha,0.55) : plateAlpha;
      if(a<1) plateLayer(vctx,points,a); else fxPlate(vctx,points);
    }
  }
  drawOverlay();
  if(ANNOTATE){ drawStagedArrows(); updateCount(); }
  updateUI();
}
// annotate: persistent chip with how many plates are currently placed
function updateCount(){
  if(!anCountEl) return;
  const n=stagedPlates.length+(points.length===4?1:0);
  anCountEl.textContent = n===1 ? "1 Kennzeichen gesetzt" : `${n} Kennzeichen gesetzt`;
  anCountEl.classList.toggle("zero", n===0);
}
// see-through plate preview as an alignment guide. goes through an offscreen
// layer so one uniform alpha covers the whole plate: fxPlate composites its own
// pieces, and a per-piece alpha would show the triangle seams
function plateLayer(ctx,q,alpha){
  const t=annoTex||(annoTex=document.createElement("canvas"));
  t.width=NW; t.height=NH;
  const tc=t.getContext("2d"); tc.clearRect(0,0,NW,NH); fxPlate(tc,q);
  ctx.save(); ctx.globalAlpha=alpha; ctx.drawImage(t,0,0); ctx.restore();
}
function annoPreview(q){ if(q.length===4) plateLayer(vctx,q,0.3); }
// annotate: thin dashed outline + number for each already-staged plate
function drawStaged(){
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
function scheduleRender(){ if(rafPending)return; rafPending=true;
  requestAnimationFrame(()=>{ rafPending=false; render(); }); }

// ---- zoom / pan ----
// getBoundingClientRect already reflects the css transform, so evtPt maps
// client coords straight back to canvas pixels regardless of zoom/pan
function applyView(){ view.style.transform=`translate(${panX}px,${panY}px) scale(${zoom})`; }
const clampZoom=z=>Math.max(1,Math.min(20,z));
function clampPan(){
  // allow panning any part of the zoomed image to the stage center; the range
  // grows with zoom so you can reach the edges at high magnification
  const s=stage.getBoundingClientRect();
  const scaledW=view.offsetWidth*zoom, scaledH=view.offsetHeight*zoom;
  const mx=Math.max(s.width*0.5, scaledW*0.5), my=Math.max(s.height*0.5, scaledH*0.5);
  panX=Math.max(-mx,Math.min(mx,panX)); panY=Math.max(-my,Math.min(my,panY));
}
function resetView(){ zoom=1; panX=0; panY=0; applyView(); }
// zoom by factor keeping the point (cx,cy) in client coords fixed
function zoomAt(factor,cx,cy){
  const r=view.getBoundingClientRect();
  const cenX=r.left+r.width/2, cenY=r.top+r.height/2;
  const nz=clampZoom(zoom*factor), f=nz/zoom;
  if(f===1) return;
  panX+=(cx-cenX)*(1-f); panY+=(cy-cenY)*(1-f);
  zoom=nz; clampPan(); applyView();
}
function zoomAtCenter(f){ const s=stage.getBoundingClientRect(); zoomAt(f,s.left+s.width/2,s.top+s.height/2); }

// ---- pointer handling ----
function evtPt(e){
  const r=view.getBoundingClientRect();
  return { x:(e.clientX-r.left)*(view.width/r.width),
           y:(e.clientY-r.top)*(view.height/r.height) };
}
function nearIndex(p){
  const R=28*NW/(view.getBoundingClientRect().width||NW); let best=-1,bd=R*R; // grab radius constant in screen px
  points.forEach((q,i)=>{ const d=(q.x-p.x)**2+(q.y-p.y)**2; if(d<bd){bd=d;best=i;} });
  return best;
}
// ray-cast point-in-polygon over a 4-point quad (defaults to the active one)
function insideQuad(pt, quad=points){
  if(quad.length<4) return false;
  let inside=false;
  for(let i=0,j=3;i<4;j=i++){
    const a=quad[i], b=quad[j];
    if(((a.y>pt.y)!==(b.y>pt.y)) && (pt.x<(b.x-a.x)*(pt.y-a.y)/(b.y-a.y)+a.x)) inside=!inside;
  }
  return inside;
}
// annotate: activate a staged plate for editing (swap it with the active quad)
function reselect(i){
  const q=stagedPlates[i]; stagedPlates.splice(i,1);
  if(points.length===4) stagedPlates.push(points);   // stash the current active one
  points=q;
  anStatus("Kennzeichen ausgewählt, Ecken anpassen oder Entfernen");
  scheduleRender();
}
// annotate: drop the active quad (reselect a staged one first to delete that)
function removeActive(){
  points=[];
  anStatus(stagedPlates.length ? `${stagedPlates.length} Kennzeichen markiert` : "Kennzeichen entfernt");
  scheduleRender();
}
// annotate: big transient badge with the found count
function showFound(n){
  if(!anBadge) return;
  anBadge.textContent = n ? (n===1 ? "1 Kennzeichen gefunden" : `${n} Kennzeichen gefunden`)
                          : "kein Kennzeichen gefunden";
  anBadge.classList.toggle("none", n===0);
  anBadge.classList.add("show");
  clearTimeout(badgeTimer); badgeTimer=setTimeout(()=>anBadge.classList.remove("show"), 3200);
}
// annotate: bold red arrow over every staged (not currently selected) plate so the
// ones still to check stay obvious; the active quad being edited gets none
function drawStagedArrows(){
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
function startPinch(){
  const [a,b]=[...pointers.values()];
  pinch={ dist:Math.hypot(b.x-a.x,b.y-a.y)||1, midX:(a.x+b.x)/2, midY:(a.y+b.y)/2 };
}
const PAN_THRESH=8;            // client px before a drag counts as pan, not a tap
view.addEventListener("pointerdown",e=>{
  if(!NW) return; e.preventDefault(); view.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(pointers.size===2){
    dragIndex=-1; hoverIndex=-1; panning=false; downClient=null;
    startPinch(); scheduleRender(); return;
  }
  if(pointers.size>2) return;
  const p=evtPt(e), hit=nearIndex(p);
  panning=false; downClient={x:e.clientX,y:e.clientY}; reselectIdx=-1;
  if(hit>=0){ dragIndex=hit; view.style.cursor="grabbing"; }  // grab existing point
  else if(points.length===4 && insideQuad(p)){
    movingQuad=true; moveFrom=p; view.style.cursor="grabbing";   // drag the whole plate
  }
  else if(ANNOTATE && (reselectIdx=stagedPlates.findIndex(q=>insideQuad(p,q)))>=0){
    dragIndex=-1; view.style.cursor="pointer";   // tap on a staged plate -> reselect on up
  }
  else { dragIndex=-1; }        // empty space: tap places a point, drag pans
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
    const nz=clampZoom(zoom*(dist/pinch.dist)), f=nz/zoom;
    // zoom around the finger midpoint plus pan following its movement
    panX+=(midX-cenX)*(1-f)+(midX-pinch.midX);
    panY+=(midY-cenY)*(1-f)+(midY-pinch.midY);
    zoom=nz; pinch={dist,midX,midY}; clampPan(); applyView(); return;
  }
  if(dragIndex>=0){ const p=evtPt(e);
    points[dragIndex].x=Math.max(0,Math.min(NW,p.x));
    points[dragIndex].y=Math.max(0,Math.min(NH,p.y));
    scheduleRender(); return; }
  if(movingQuad){ const p=evtPt(e);
    // shift all four points together, clamped so none leaves the image
    const xs=points.map(q=>q.x), ys=points.map(q=>q.y);
    let dx=Math.max(-Math.min(...xs),Math.min(NW-Math.max(...xs),p.x-moveFrom.x));
    let dy=Math.max(-Math.min(...ys),Math.min(NH-Math.max(...ys),p.y-moveFrom.y));
    points.forEach(q=>{ q.x+=dx; q.y+=dy; });
    moveFrom=p; scheduleRender(); return; }
  // single pointer on empty space: pan once past the tap threshold
  if(prev && pointers.size===1 && downClient){
    if(!panning && zoom>1 && Math.hypot(e.clientX-downClient.x,e.clientY-downClient.y)>PAN_THRESH){
      panning=true; view.style.cursor="grabbing";
    }
    if(panning){ panX+=e.clientX-prev.x; panY+=e.clientY-prev.y; clampPan(); applyView(); }
    return;
  }
  // hover feedback (mouse, no button held)
  if(!NW) return;
  const hp=evtPt(e), hi=nearIndex(hp);
  if(hi!==hoverIndex){ hoverIndex=hi; scheduleRender(); }
  view.style.cursor = hi>=0 ? "grab"
    : (points.length===4 && insideQuad(hp)) ? "move"
    : (ANNOTATE && stagedPlates.some(q=>insideQuad(hp,q))) ? "pointer"
    : (points.length<4 ? "crosshair" : (zoom>1?"grab":"default"));
});
view.addEventListener("pointerleave",()=>{
  if(pointers.size===0 && hoverIndex!==-1){ hoverIndex=-1; scheduleRender(); }
});
const endDrag=e=>{
  pointers.delete(e.pointerId);
  if(pointers.size<2) pinch=null;
  if(pointers.size===0){
    // a tap (no pan, no grab): reselect a staged plate, else place a corner
    if(dragIndex<0 && !panning && !movingQuad && downClient && NW){
      const p=evtPt(e);
      if(reselectIdx>=0) reselect(reselectIdx);
      else if(nearIndex(p)<0 && points.length<4) points.push(p);
    }
    dragIndex=-1; panning=false; movingQuad=false; moveFrom=null; downClient=null; reselectIdx=-1;
    hoverIndex = NW ? nearIndex(evtPt(e)) : -1;
    view.style.cursor = hoverIndex>=0 ? "grab" : (points.length<4?"crosshair":(zoom>1?"grab":"default"));
    scheduleRender();
  }
};
view.addEventListener("pointerup",endDrag);
view.addEventListener("pointercancel",endDrag);
// suppress the long-press "save image" callout; downloading is via the button
view.addEventListener("contextmenu",e=>e.preventDefault());
view.addEventListener("wheel",e=>{
  if(!NW) return; e.preventDefault();
  zoomAt(e.deltaY<0?1.15:1/1.15, e.clientX, e.clientY);
},{passive:false});
$("#zoomIn").addEventListener("click",()=>zoomAtCenter(1.4));
$("#zoomOut").addEventListener("click",()=>zoomAtCenter(1/1.4));
$("#zoomFit").addEventListener("click",resetView);

// ---- bake / history ----
function snapshot(){ const c=document.createElement("canvas"); c.width=NW; c.height=NH;
  c.getContext("2d").drawImage(doc,0,0); history.push(c); if(history.length>15) history.shift(); }
function apply(){
  if(points.length!==4) return;
  snapshot();
  if(mode==="bar") fxBar(dctx,points);
  else if(mode==="blur") fxBlur(dctx,points,doc);
  else fxPlate(dctx,points);
  points=[]; scheduleRender();
}
function undo(){ if(!history.length) return; const c=history.pop();
  dctx.clearRect(0,0,NW,NH); dctx.drawImage(c,0,0); scheduleRender(); }

// ---- UI wiring ----
const modesEl=$("#modes"), plateField=$("#plateField"), blurField=$("#blurField");
modesEl.addEventListener("click",e=>{ const b=e.target.closest("button"); if(!b)return;
  mode=b.dataset.mode;
  [...modesEl.children].forEach(x=>x.classList.toggle("on",x===b));
  plateField.style.display = mode==="plate"?"flex":"none";
  blurField.style.display = mode==="blur"?"flex":"none";
  if(mode==="plate") updatePlateControls();
  scheduleRender();
});
// populate template dropdown
const tplSel=$("#tpl");
TEMPLATES.forEach(t=>{ const o=document.createElement("option"); o.value=t.id; o.textContent=t.name; tplSel.appendChild(o); });
tplSel.addEventListener("change",e=>{ tpl=TEMPLATES.find(t=>t.id===e.target.value)||TEMPLATES[0];
  updatePlateControls(); if(mode==="plate")scheduleRender(); });

function updatePlateControls(){
  const isDE = tpl.country==="D";
  $("#deExtras").style.display = isDE ? "block":"none";
  $("#huRow").style.display   = (isDE && plateSide==="rear") ? "flex":"none";
  $("#seasonRow").style.display = seasonOn ? "flex":"none";
}

// Schild-Seite (vorne/hinten)
$("#sideSeg").addEventListener("click",e=>{ const b=e.target.closest("button"); if(!b)return;
  plateSide=b.dataset.side;
  [...$("#sideSeg").children].forEach(x=>x.classList.toggle("on",x===b));
  updatePlateControls(); if(mode==="plate")scheduleRender();
});
// HU Monat/Jahr
$("#huText").addEventListener("input",e=>{
  const m=e.target.value.split(/[^0-9]+/).filter(Boolean);
  huMM=Math.min(12,Math.max(1,parseInt(m[0])||12));
  let y=parseInt(m[1]); if(isNaN(y))y=27; huYY=y<100?2000+y:y;
  if(mode==="plate")scheduleRender();
});
// Saison
$("#seasonOn").addEventListener("change",e=>{ seasonOn=e.target.checked; updatePlateControls(); if(mode==="plate")scheduleRender(); });
$("#seasonFrom").addEventListener("input",e=>{ seasonFrom=e.target.value; if(mode==="plate")scheduleRender(); });
$("#seasonTo").addEventListener("input",e=>{ seasonTo=e.target.value; if(mode==="plate")scheduleRender(); });

$("#plateText").addEventListener("input",e=>{ plateText=e.target.value; if(mode==="plate")scheduleRender(); });
$("#holderOn").addEventListener("change",e=>{ holderOn=e.target.checked;
  $("#holderRow").style.display=holderOn?"flex":"none"; if(mode==="plate")scheduleRender(); });
$("#holderText").addEventListener("input",e=>{ holderText=e.target.value; if(mode==="plate")scheduleRender(); });
$("#light").addEventListener("input",e=>{ lightAdapt=e.target.value/100; $("#lightVal").textContent=e.target.value; if(mode==="plate")scheduleRender(); });
$("#wear").addEventListener("input",e=>{ wearAmt=e.target.value/100; $("#wearVal").textContent=e.target.value; if(mode==="plate")scheduleRender(); });
$("#alpha").addEventListener("input",e=>{ plateAlpha=e.target.value/100;
  $("#alphaVal").textContent=e.target.value; if(mode==="plate")scheduleRender(); });
$("#blur").addEventListener("input",e=>{ blurAmt=+e.target.value; $("#blurVal").textContent=blurAmt; if(mode==="blur")scheduleRender(); });

// detection feature rollout. flip DETECT_PHASE as the product launches; the
// button text + enabled state follow. NOTE: only "soon" (off) and "free" (open)
// are enforced today. "limited" (N free uses, account/IP based) and "paid"
// (premium: presets, saved plate, purchase) are placeholder labels - the usage
// metering / billing / preset storage behind them is not built yet.
const DETECT_PHASE = "free";   // soon | free | limited | paid
const PHASES = {
  soon:    { on:false, label:"Erkennung – bald verfügbar",     title:"Automatische Kennzeichen-Erkennung kommt bald" },
  free:    { on:true,  label:"Kennzeichen automatisch finden", title:"" },
  limited: { on:true,  label:"Kennzeichen automatisch finden", title:"kostenlos begrenzt nutzbar" },
  paid:    { on:false, label:"Erkennung – Premium",            title:"Premium-Feature, bitte freischalten" },
};
const phaseOn = () => PHASES[DETECT_PHASE].on;
// detection is always live in the labelling harness (?annotate), independent of the
// public rollout phase; gate the detect button + preload on this, not phaseOn alone,
// else #autodetect stays disabled in annotate and the harness waitDetect() polls 20s
const detectOn = () => phaseOn() || ANNOTATE;

// auto-detect the plate and drop a 4-corner suggestion the user can fine-tune
let detecting=false, detectorOK=false;   // detectorOK: a pose model has loaded
// reflect model + phase on the detect button (called on state change, not per-frame,
// so it never clobbers the transient "Suche…" / result messages autoDetect sets)
function applyDetectState(){
  const ad=$("#autodetect");
  if(detectorOK && detectOn()){ ad.textContent="Kennzeichen automatisch finden"; ad.removeAttribute("title"); }
  else { const ph = phaseOn() ? PHASES.soon : PHASES[DETECT_PHASE];   // model missing -> show "soon"
    ad.textContent=ph.label; ph.title ? ad.title=ph.title : ad.removeAttribute("title"); }
  updateUI();
}
// set the active + staged quads from a detection array (shared by autoDetect and
// the annotate confidence slider). returns how many plates were applied.
function applyDetections(r){
  points = (r && r.length) ? r[0].quad.map(p=>({x:p.x,y:p.y})) : [];
  stagedPlates = (ANNOTATE && r && r.length) ? r.slice(1).map(d=>d.quad.map(p=>({x:p.x,y:p.y}))) : [];
  scheduleRender();
  return (r && r.length) || 0;
}
async function autoDetect(){
  if(!NW||detecting) return;
  // the public app respects the rollout phase; the labelling harness (?annotate)
  // always detects, it's the internal tool and the model is present locally
  if(!ANNOTATE && !phaseOn()) return;
  if(!(await detectorReady())){ detectorOK=false; applyDetectState(); return; }
  detectorOK=true;
  const btn=$("#autodetect");
  detecting=true; btn.disabled=true; btn.textContent="Suche Kennzeichen…";
  anStatus("Suche Kennzeichen …");
  const t0=performance.now();
  const done=msg=>{ detecting=false; btn.textContent=msg; window.__bbLog?.("detect total", performance.now()-t0);
    anStatus(msg==="Kennzeichen automatisch finden" ? "Vorschlag gesetzt, Ecken prüfen" : msg);
    if(msg!=="Kennzeichen automatisch finden") setTimeout(()=>{ btn.textContent="Kennzeichen automatisch finden"; updateUI(); },2000);
    else updateUI(); };
  try{
    const r=await detectPlate(doc);
    if(!r||!r.length){ done("Kein Kennzeichen gefunden"); if(ANNOTATE) showFound(0); return; }
    const n=applyDetections(r);   // first = active quad, rest staged (annotate)
    if(ANNOTATE){ showFound(n); anStatus(`${n} Kennzeichen gefunden, Ecken prüfen`); }
    done("Kennzeichen automatisch finden");
  }catch(e){ console.error(e); done("Erkennung fehlgeschlagen"); }
}
$("#autodetect").addEventListener("click",autoDetect);
// set the initial button state; only load a model when the feature is active
if(detectOn()) detectorReady().then(ok=>{ detectorOK=ok; applyDetectState(); });
else applyDetectState();
$("#apply").addEventListener("click",apply);
$("#discard").addEventListener("click",()=>{ points=[]; scheduleRender(); });
$("#undo").addEventListener("click",undo);
$("#reset").addEventListener("click",()=>{ while(history.length) undo(); });
$("#download").addEventListener("click",()=>{
  // a pending quad is only a preview on the view canvas; commit it so the
  // export matches what is shown
  if(!ANNOTATE) apply();
  doc.toBlob(b=>{ const a=$("#dl"); a.href=URL.createObjectURL(b);
    a.download="kennzeichen-anonym.jpg"; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000); },"image/jpeg",0.95);
});

document.addEventListener("keydown",e=>{
  if(!ANNOTATE&&e.key==="Enter"&&points.length===4){ apply(); }
  else if(e.key==="Escape"){ points=[]; scheduleRender(); }
  else if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="z"){ e.preventDefault(); undo(); }
});

function updateUI(){
  const has4=points.length===4;
  if(ANNOTATE){
    const sv=$("#anSave"); if(sv) sv.disabled = stagedPlates.length+(has4?1:0)===0;
    const ad=$("#anAdd"); if(ad) ad.disabled=!has4;
    const rm=$("#anRemove"); if(rm) rm.disabled = points.length===0;
    document.querySelectorAll(".answap").forEach(b=>b.disabled=!has4);   // reorder needs a full quad
  }
  $("#apply").disabled=!has4;
  $("#discard").disabled=points.length===0;
  $("#undo").disabled=history.length===0;
  $("#reset").disabled=history.length===0;
  $("#download").disabled=!NW;
  $("#autodetect").disabled = !(detectorOK && detectOn()) || !NW || detecting;
  const hint=$("#hint");
  if(!NW){ hint.style.display="none"; }
  else if(points.length<4){
    hint.style.display="block";
    hint.innerHTML=`Punkt <b>${points.length+1}/4</b> setzen · <b>${ORDER[points.length]}</b> des Schilds` +
      (points.length?` · gesetzte Punkte frei ziehbar`:``);
  } else {
    hint.style.display="block";
    hint.innerHTML=`Ecken ziehen · Fläche ziehen = ganzes Schild verschieben · <b>Enter</b> = anwenden`;
  }
  const st=$("#status");
  st.innerHTML = `<span class="dot">●</span> ${NW?`${NW}×${NH}px`:"kein Bild"} · `
    + `${history.length} Bereich${history.length===1?"":"e"} gesetzt`
    + (points.length&&points.length<4?` · ${points.length}/4 Punkte`:"");
}

// ---- loading ----
function loadImage(img){
  NW=img.naturalWidth; NH=img.naturalHeight;
  doc.width=NW; doc.height=NH; view.width=NW; view.height=NH;
  dctx.drawImage(img,0,0);
  points=[]; stagedPlates=[]; history.length=0;
  if(ANNOTATE){ ratingValue=null; const sl=$("#anRating");
    if(sl){ sl.value=0; const l=$("#anRateLbl"); if(l) l.textContent="Bewertung (optional)"; } }
  view.style.display="block"; $("#drop").style.display="none";
  $("#zoomctl").style.display="flex";
  resetView();
  $("#dims").textContent=`${NW}×${NH}px`;
  scheduleRender();
}
function handleFile(f){ if(!f||!f.type.startsWith("image/"))return;
  window.__bbLog?.("- image -");
  const t0=performance.now();
  const img=new Image();
  img.onload=()=>{ window.__bbLog?.("decode", performance.now()-t0); loadImage(img); autoDetect(); };
  img.src=URL.createObjectURL(f); }
$("#file").addEventListener("change",e=>handleFile(e.target.files[0]));

const drop=$("#drop");
["dragenter","dragover"].forEach(ev=>stage.addEventListener(ev,e=>{e.preventDefault();drop.classList.add("hot");}));
["dragleave","drop"].forEach(ev=>stage.addEventListener(ev,e=>{e.preventDefault();
  if(ev==="dragleave"&&e.relatedTarget&&stage.contains(e.relatedTarget))return;
  drop.classList.remove("hot");}));
stage.addEventListener("drop",e=>{ if(e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
window.addEventListener("paste",e=>{ const it=[...(e.clipboardData?.items||[])].find(i=>i.type.startsWith("image/"));
  if(it) handleFile(it.getAsFile()); });

// ---- guided tour bridge ----
// the tour drives a demo image + point animation through this small api so it
// can teach the core interaction without touching a user's own image
// --- tunable demo values (normalized 0..1) ---
const DEMO_QUAD=[[0.074,0.552],[0.194,0.549],[0.196,0.598],[0.075,0.602]];
const DEMO_FOCUS={zoom:5, cx:0.135, cy:0.575};   // zoom + center the demo homes in on
// ---------------------------------------------
let demoTimers=[], demoCycle=0;
const clearDemoAnim=()=>{ demoTimers.forEach(clearTimeout); demoTimers=[]; };
const demoPts=()=>DEMO_QUAD.map(([u,v])=>({x:u*NW,y:v*NH}));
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
  zoom=z; panX=-(cx-0.5)*view.offsetWidth*z; panY=-(cy-0.5)*view.offsetHeight*z;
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
  if(!NW) return;
  if(kind==="none"){ points=[]; tourReset(); scheduleRender(); return; }
  tourFocus();                       // zoom onto the plate so it's readable on mobile
  if(kind==="all"){ points=demoPts(); scheduleRender(); return; }
  loopCorners();                     // repeat while the step stays active
}
// ease a corner from its current spot to a target over dur ms (start captured
// on the first frame so it works within the scheduled timeline)
function tweenTo(i,target,startMs,dur){
  const n=Math.max(1,Math.round(dur/40)); let from=null;
  for(let f=0;f<=n;f++) demoTimers.push(setTimeout(()=>{
    if(points.length<4) return;
    if(f===0) from={x:points[i].x,y:points[i].y};
    if(!from) return;
    const t=f/n, e=t<0.5?2*t*t:1-Math.pow(-2*t+2,2)/2;   // easeInOut
    points[i]={x:from.x+(target.x-from.x)*e, y:from.y+(target.y-from.y)*e};
    scheduleRender();
  },startMs+f*40));
}
// a point pushed radially outward from the quad center
function outward(i,k){
  const q=demoPts(), cx=(q[0].x+q[1].x+q[2].x+q[3].x)/4, cy=(q[0].y+q[1].y+q[2].y+q[3].y)/4;
  const dx=q[i].x-cx, dy=q[i].y-cy, dl=Math.hypot(dx,dy)||1;
  return {x:q[i].x+dx/dl*NW*k, y:q[i].y+dy/dl*NW*k};
}
// one cycle: place corners, drag one corner out and leave it, drag another out,
// then move both back onto the plate. rotating which corners move each cycle
// keeps it varied and shows every corner is freely draggable
function loopCorners(){
  const q=demoPts();
  const A=demoCycle%4, B=(demoCycle+2)%4; demoCycle++;   // two opposite corners, rotating
  points=[]; scheduleRender();
  let t=350;
  q.forEach((p,i)=>demoTimers.push(setTimeout(()=>{ points.push({x:p.x,y:p.y}); scheduleRender(); },t+i*440)));
  t+=4*440+550;
  tweenTo(A, outward(A,0.028), t, 550); t+=550+750;      // drag A out, leave it
  tweenTo(B, outward(B,0.028), t, 550); t+=550+900;      // then drag B out, leave it
  tweenTo(A, q[A], t, 500); tweenTo(B, q[B], t, 500); t+=500+950;   // both snap back
  demoTimers.push(setTimeout(loopCorners, t));           // loop
}
function tourClearDemo(){
  clearDemoAnim();
  NW=0; NH=0; points=[]; history.length=0;
  view.style.display="none"; $("#drop").style.display="";
  $("#zoomctl").style.display="none";
  $("#dims").textContent="kein Bild geladen";
  resetView(); scheduleRender();
}
if(!ANNOTATE) initTour({
  hasImage:()=>NW>0,
  loadDemo:tourLoadDemo,
  showPoints:tourShowPoints,
  clearDemo:tourClearDemo,
  detects:()=>detectOn(),   // tour wording follows the rollout phase
});

// annotation hook for the bb-trainer puppeteer harness: the four corners in
// normalized image coords (0..1), or null until all four are placed
window.__bb = {
  hasImage: () => NW>0,
  points: () => points.length===4
    ? points.map(p=>({ x:+(p.x/NW).toFixed(6), y:+(p.y/NH).toFixed(6) }))
    : null,
  // every plate as an array of 4 normalized corners (staged + active if complete)
  quads: () => {
    const all = points.length===4 ? [...stagedPlates, points] : [...stagedPlates];
    return all.length
      ? all.map(q=>q.map(p=>({ x:+(p.x/NW).toFixed(6), y:+(p.y/NH).toFixed(6) })))
      : null;
  },
  // optional per-image slider rating (0..1) or null if you left it untouched
  rating: () => ratingValue,
};

// ---- annotation mode ui (bb-trainer) ----
// a slim action bar over the stage; the harness exposes window.__bbAction and
// waits, the app owns the buttons + S/D/Q keys (no tour to intercept them)
if(ANNOTATE){
  document.body.classList.add("annotate");
  const bar=document.createElement("div"); bar.className="annobar";
  bar.innerHTML=
    `<div class="annorow">`+
      `<button class="btn" id="anSuggest">Vorschlag</button>`+
      `<button class="btn" id="anAdd" disabled>+ Kennzeichen <span class="kbd">A</span></button>`+
      `<button class="btn ghost" id="anRemove" disabled>Entfernen <span class="kbd">Entf</span></button>`+
      `<button class="btn primary" id="anSave" disabled>Speichern <span class="kbd">S</span></button>`+
      `<button class="btn ghost" id="anSkip">Überspringen <span class="kbd">D</span></button>`+
    `</div>`+
    // reorder the active quad's corners (fix mislabels: 2<->4 / 1<->3 diagonals, or rotate)
    `<div class="annorow">`+
      `<span class="anrate-lbl">Ecken:</span>`+
      `<button class="btn ghost answap" id="anSwap24" disabled title="Ecken 2 und 4 tauschen">2 ↔ 4</button>`+
      `<button class="btn ghost answap" id="anSwap13" disabled title="Ecken 1 und 3 tauschen">1 ↔ 3</button>`+
      `<button class="btn ghost answap" id="anRotate" disabled title="alle Ecken durchdrehen">↻ drehen</button>`+
    `</div>`+
    // live detection threshold (POSE_CONF) to explore operating points on the current image
    `<div class="annorate">`+
      `<span class="anrate-lbl" id="anConfLbl">Schwelle 0.50</span>`+
      `<input type="range" id="anConf" min="0.2" max="0.9" step="0.05" value="0.5" title="Erkennungs-Schwelle live testen (POSE_CONF)">`+
    `</div>`+
    `<div class="annorate">`+
      `<span class="anrate-lbl" id="anRateLbl">Bewertung (optional)</span>`+
      `<input type="range" id="anRating" min="-100" max="100" value="0" step="10" title="nur wenn richtig gut oder richtig schlecht">`+
    `</div>`+
    `<div class="annostatus" id="anStatus">warte auf Bild</div>`;
  document.body.appendChild(bar);
  const anHud=document.createElement("div"); anHud.className="anhud"; document.body.appendChild(anHud);
  anBadge=document.createElement("div"); anBadge.className="anbadge"; anHud.appendChild(anBadge);
  anCountEl=document.createElement("div"); anCountEl.className="ancount zero";
  anCountEl.textContent="0 Kennzeichen gesetzt"; anHud.appendChild(anCountEl);
  // timing log so the per-image gap is visible (model load vs inference vs decode);
  // detect.js posts into globalThis.__bbLog, the annotate loop marks image boundaries
  const anLogEl=document.createElement("div");
  anLogEl.style.cssText="position:absolute;left:16px;top:104px;"+   // under the count chip, with the stats
    "font:11px/1.45 ui-monospace,Menlo,monospace;color:#9feaff;"+
    "background:rgba(20,23,28,.92);border:1px solid var(--line);padding:6px 8px;"+
    "border-radius:8px;width:230px;max-height:240px;overflow:auto;pointer-events:auto;white-space:pre";
  anHud.appendChild(anLogEl);
  window.__bbLog=(tag,ms)=>{
    const l=document.createElement("div");
    l.textContent = ms==null ? tag : `${String(tag).padEnd(12)} ${Math.round(ms)}ms`;
    if(ms!=null && ms>=800) l.style.color="#ff8a4c";   // flag the slow step in orange
    anLogEl.prepend(l);
    while(anLogEl.childNodes.length>16) anLogEl.lastChild.remove();
  };
  // optional slider: only counts when you move it (untouched => no rating)
  const slider=$("#anRating"), rlbl=$("#anRateLbl");
  const rateText=v=> v<=-60?"richtig schlecht" : v<=-20?"eher schlecht" : v<20?"neutral" : v<60?"eher gut" : "richtig gut";
  slider.addEventListener("input",()=>{ const v=+slider.value; ratingValue=(v+100)/200;
    rlbl.textContent="Bewertung: "+rateText(v); });
  // confidence slider: re-threshold the current image's detections live (no re-inference)
  const conf=$("#anConf"), conflbl=$("#anConfLbl");
  conf.addEventListener("input",()=>{ const c=+conf.value; conflbl.textContent="Schwelle "+c.toFixed(2);
    const n=applyDetections(refilter(c)); anStatus(`Schwelle ${c.toFixed(2)}: ${n} Kennzeichen`); });
  window.__bbStatus=anStatus;   // let the harness post status too (loading, saved, …)
  // review mode: preload the stored corners of an already-labelled image so they
  // can be corrected (first quad active, rest staged). annotate-only mutation hook
  window.__bbLoad=quads=>{
    if(!NW||!Array.isArray(quads)||!quads.length) return;
    const toPx=q=>q.map(p=>({x:p.x*NW,y:p.y*NH}));
    points=toPx(quads[0]); stagedPlates=quads.slice(1).map(toPx);
    anStatus(`${quads.length} gespeicherte Ecke(n) geladen, korrigieren`);
    scheduleRender();
  };

  // live query ranking: the harness pushes rows [{q,kept,shown,w}] after each
  // save/skip; better queries bubble up, the bar shows the learned keep-rate
  const rp=document.createElement("div"); rp.className="anratings";
  rp.innerHTML=`<div class="anratings-h">Query-Ranking</div><div class="anratings-b">noch keine Daten</div>`;
  anHud.appendChild(rp);
  window.__bbRatings=rows=>{
    const b=rp.querySelector(".anratings-b");
    if(!rows||!rows.length){ b.textContent="noch keine Daten"; return; }
    b.innerHTML=rows.map(r=>`<div class="anr-row${r.junk?" junk":""}"><span class="anr-bar" style="width:${Math.round(r.w*100)}%"></span>`+
      `<span class="anr-q">${r.q}</span><span class="anr-n">${r.n||""}</span></div>`).join("");
  };
  // stage the active quad so another plate can be marked on the same image
  const addPlate=()=>{ if(points.length!==4) return;
    stagedPlates.push(points.map(p=>({...p}))); points=[];
    anStatus(`${stagedPlates.length} Kennzeichen markiert, weiteres setzen oder Speichern`);
    scheduleRender(); };
  let anoBusy=false;   // true from an action until the next image finishes detecting
  const fire=a=>{
    if(anoBusy) return;   // swallow the extra presses during the image-load gap
    if(a==="save"){ const qs=window.__bb.quads();
      if(!qs){ anStatus("keine Ecken gesetzt, erst 4 Ecken markieren"); return; }
      window.__bbAction?.("save",qs); }
    else window.__bbAction?.(a,null);
    // the next image load + detect takes ~1-2s; without feedback that gap felt like a
    // dead key (presses land while resolveAction is null and do nothing). grey the bar
    // and say what happened; the next image's autoDetect -> updateUI restores states.
    anoBusy=true;
    anStatus(a==="save" ? "gespeichert, nächstes Bild lädt …" : "übersprungen, nächstes Bild lädt …");
    ["anSave","anSkip","anAdd","anRemove","anSuggest","anSwap24","anSwap13","anRotate"]
      .forEach(id=>{ const el=$("#"+id); if(el) el.disabled=true; });
  };
  window.__bbReady=()=>{ anoBusy=false; };   // harness clears busy once the next image is armed
  // reorder the active quad's corners in place (mislabel fixes)
  const swap=(i,j)=>{ if(points.length!==4) return;
    [points[i],points[j]]=[points[j],points[i]]; anStatus("Ecken getauscht"); scheduleRender(); };
  const rotate=()=>{ if(points.length!==4) return;
    points.push(points.shift()); anStatus("Ecken gedreht"); scheduleRender(); };
  $("#anSuggest").addEventListener("click",autoDetect);
  $("#anAdd").addEventListener("click",addPlate);
  $("#anRemove").addEventListener("click",removeActive);
  $("#anSave").addEventListener("click",()=>fire("save"));
  $("#anSkip").addEventListener("click",()=>fire("skip"));
  $("#anSwap24").addEventListener("click",()=>swap(1,3));
  $("#anSwap13").addEventListener("click",()=>swap(0,2));
  $("#anRotate").addEventListener("click",rotate);
  document.addEventListener("keydown",e=>{
    const k=e.key.toLowerCase();
    if(k==="a") addPlate();
    else if(k==="s") fire("save"); else if(k==="d") fire("skip");
    else if(k==="q") window.__bbAction?.("quit",null);
    else if(k==="x") swap(1,3);          // quick 2<->4 (the common mislabel)
    else if(k==="y") swap(0,2);          // 1<->3
    else if(k==="r") rotate();           // cycle corners
    else if(k==="backspace"||k==="delete"){ e.preventDefault();   // drop active quad, else last staged
      if(points.length) removeActive(); else { stagedPlates.pop(); scheduleRender(); } }
  });
}
