// build a plate texture sized from the quad, styled by template
export function buildPlate(q, s, bgOverride){
  const text=s.plateText, t=s.tpl;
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
  } else if(isDE && s.seasonOn){
    // Saison: two stacked months on the right, black on white
    const sw=H*0.42, sx=rightEdge-sw;
    g.fillStyle="#111"; g.textAlign="center"; g.textBaseline="middle";
    g.font=`800 ${H*0.30}px "Arial Narrow",Arial,sans-serif`;
    g.fillText(pad2(s.seasonFrom), sx+sw/2, H*0.29);
    g.fillText(pad2(s.seasonTo),   sx+sw/2, H*0.71);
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
    if(isDE && s.plateSide==="rear"){
      drawHU(g, scx, H*0.26, H*0.15, s.huMM, s.huYY);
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
export function roundRect(g,x,y,w,h,r){ g.beginPath();
  g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r);
  g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); }
