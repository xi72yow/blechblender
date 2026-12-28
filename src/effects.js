import { solveHomography, applyH, drawWarped, pathQuad } from "./geometry.js";
import { buildPlate, roundRect } from "./plate.js";

// effects draw onto any target ctx; quads are in natural coords of the source image `src`

// the selected effect, always opaque (the see-through preview is plateLayer)
export function renderEffect(ctx,q,src,s){
  if(s.mode==="bar") fxBar(ctx,q);
  else if(s.mode==="blur") fxBlur(ctx,q,src,s.blurAmt);
  else fxPlate(ctx,q,src,s);
}

function fxBar(ctx,q){ ctx.save(); pathQuad(ctx,q); ctx.fillStyle="#080808"; ctx.fill(); ctx.restore(); }

function fxBlur(ctx,q,src,blurAmt){
  const tmp=document.createElement("canvas"); tmp.width=src.width; tmp.height=src.height;
  const t=tmp.getContext("2d"); t.filter=`blur(${blurAmt}px)`; t.drawImage(src,0,0);
  ctx.save(); pathQuad(ctx,q); ctx.clip(); ctx.drawImage(tmp,0,0); ctx.restore();
}

function fxPlate(ctx,q,src,s){
  const {lightAdapt,wearAmt}=s;
  // adopt the white tone of the covered region as the plate base color
  let bg=null;
  if(lightAdapt>0 && !s.tpl.plateBg){
    const L=regionLight(src,q,6,2);
    if(L){ const base=[244,245,243];
      bg=`rgb(${base.map((b,i)=>Math.round(b+(L.ref[i]-b)*lightAdapt)).join(",")})`; }
  }
  let tex=buildPlate(q, s, bg), quad=q, rad=tex.height*0.09;
  if(s.holderOn){ const h=buildHolder(tex,q,s.holderText); tex=h.tex; quad=h.quad; rad=h.rad; }
  if(wearAmt>0) applyWear(tex,wearAmt);
  if(lightAdapt>0) applyLighting(tex,quad,src,lightAdapt);
  if(wearAmt>0||lightAdapt>0){
    // effects composite over the transparent corners; re-mask to shape
    const g=tex.getContext("2d");
    g.save(); g.globalCompositeOperation="destination-in";
    roundRect(g,0,0,tex.width,tex.height,rad); g.fill(); g.restore();
  }
  drawWarped(ctx, soften(tex,wearAmt), quad);   // always opaque; see-through is preview only
}

// plastic holder frame around the plate with dealer/website print on the
// bottom bar; the expanded quad is extrapolated through the plate homography
// so the frame stays perspective-correct around the user's quad
function buildHolder(plate,q,holderText){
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
function regionLight(src,q,GX,GY){
  const xs=q.map(p=>p.x), ys=q.map(p=>p.y);
  const bx=Math.max(0,Math.floor(Math.min(...xs))), by=Math.max(0,Math.floor(Math.min(...ys)));
  const bw=Math.min(src.width,Math.ceil(Math.max(...xs)))-bx, bh=Math.min(src.height,Math.ceil(Math.max(...ys)))-by;
  if(bw<4||bh<4) return null;
  const SW=144, SH=Math.max(12,Math.min(144,Math.round(SW*bh/bw)));
  const sc=document.createElement("canvas"); sc.width=SW; sc.height=SH;
  const sg=sc.getContext("2d");
  sg.drawImage(src,bx,by,bw,bh,0,0,SW,SH);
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
function applyLighting(tex,q,src,lightAdapt){
  const L=regionLight(src,q,18,5);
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
function applyWear(tex,wearAmt){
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
function soften(tex,wearAmt){
  const r=tex.width*(0.0010+0.0016*wearAmt);
  const c=document.createElement("canvas"); c.width=tex.width; c.height=tex.height;
  const g=c.getContext("2d"); g.filter=`blur(${r}px)`; g.drawImage(tex,0,0);
  return c;
}
// deterministic prng so grime doesn't flicker between renders
function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0;
  let t=Math.imul(a^a>>>15,1|a); t=t+Math.imul(t^t>>>7,61|t)^t;
  return ((t^t>>>14)>>>0)/4294967296; }; }

// see-through plate preview as an alignment guide. goes through an offscreen
// layer so one uniform alpha covers the whole plate: fxPlate composites its own
// pieces, and a per-piece alpha would show the triangle seams
let layer=null;
export function plateLayer(ctx,q,src,s,alpha){
  const t=layer||(layer=document.createElement("canvas"));
  t.width=src.width; t.height=src.height;
  const tc=t.getContext("2d"); tc.clearRect(0,0,t.width,t.height); fxPlate(tc,q,src,s);
  ctx.save(); ctx.globalAlpha=alpha; ctx.drawImage(t,0,0); ctx.restore();
}
