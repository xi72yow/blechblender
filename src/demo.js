// the demo photo and the exact corners of its plate (normalized 0..1), shared by
// the start page and the tour
import demoUrl from "./assets/demo.jpg";

const DEMO_PLATE=[[0.0781,0.5294],[0.1694,0.5731],[0.1662,0.6419],[0.0754,0.5919]];
// the plate's corners in a rendition of the photo that is w by h pixels
export const demoQuad = (w,h) => DEMO_PLATE.map(([u,v])=>({ x:u*w, y:v*h }));
// resolves with the decoded image, or null when it cannot be loaded
export const loadDemo = () => new Promise(res=>{
  const img=new Image();
  img.onload=()=>res(img); img.onerror=()=>res(null); img.src=demoUrl;
});
