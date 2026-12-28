// ---- homography (4->4) ----
export function solveHomography(src, dst){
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
export const applyH=(H,x,y)=>{ const w=H[6]*x+H[7]*y+1;
  return [(H[0]*x+H[1]*y+H[2])/w,(H[3]*x+H[4]*y+H[5])/w]; };

// draw a texture canvas warped onto quad (perspective via triangle mesh)
export function drawWarped(ctx, tex, quad){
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

export function pathQuad(ctx,q){ ctx.beginPath(); ctx.moveTo(q[0].x,q[0].y);
  for(let i=1;i<4;i++) ctx.lineTo(q[i].x,q[i].y); ctx.closePath(); }

// ray-cast point-in-polygon over a 4-point quad
export function insideQuad(pt, quad){
  if(quad.length<4) return false;
  let inside=false;
  for(let i=0,j=3;i<4;j=i++){
    const a=quad[i], b=quad[j];
    if(((a.y>pt.y)!==(b.y>pt.y)) && (pt.x<(b.x-a.x)*(pt.y-a.y)/(b.y-a.y)+a.x)) inside=!inside;
  }
  return inside;
}
