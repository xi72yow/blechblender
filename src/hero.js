// the start page: wording that follows whether detection is on, the sample photo to try, and the proof,
// the demo photo's plate before and after, the latter painted by the real renderer
import { ANNOTATE, defaults } from "./state.js";
import { $ } from "./dom.js";
import { onUiRefresh } from "./render.js";
import { detectionOff } from "./detection.js";
import { renderEffect } from "./effects.js";
import { loadDemo, demoQuad } from "./demo.js";
import { openPhoto } from "./image.js";

const COPY = {
  auto:{ title:"Kennzeichen verdecken.<br><em>Automatisch, in Sekunden.</em>",
    lead:"Foto laden, die Erkennung findet und verdeckt jedes Kennzeichen. Du schaust kurz drauf und lädst herunter.",
    step:"wird automatisch verdeckt" },
  manual:{ title:"Kennzeichen verdecken.<br><em>Direkt im Browser.</em>",
    lead:"Foto laden, die vier Ecken des Kennzeichens antippen, herunterladen. Mehr braucht es nicht.",
    step:"vier Ecken antippen" },
};
let shown="auto";
function showCopy(){
  const kind=detectionOff() ? "manual" : "auto";
  if(kind===shown) return;
  shown=kind;
  $("#heroTitle").innerHTML=COPY[kind].title; $("#heroLead").textContent=COPY[kind].lead; $("#heroStep").textContent=COPY[kind].step;
}

const CLOSE_UP = { zoom:3.9, x:0.135, y:0.595 };   // the part of the demo photo the proof shows

function cutOut(target, source){
  const w=source.width/CLOSE_UP.zoom, h=w*target.height/target.width;
  target.getContext("2d").drawImage(source, CLOSE_UP.x*source.width-w/2, CLOSE_UP.y*source.height-h/2, w, h, 0, 0, target.width, target.height);
}
// call once the plate fonts are in: the dummy plate is drawn with them
export async function paintProof(){
  const img=ANNOTATE ? null : await loadDemo();
  if(!img) return;
  const canvasOf=()=>Object.assign(document.createElement("canvas"),{ width:img.naturalWidth, height:img.naturalHeight });
  const before=canvasOf(), after=canvasOf(), quad=demoQuad(before.width,before.height);
  before.getContext("2d").drawImage(img,0,0);
  after.getContext("2d").drawImage(img,0,0);
  renderEffect(after.getContext("2d"), quad, before, {...defaults});
  cutOut($("#proofBefore"), before); cutOut($("#proofAfter"), after);
}

export function initHero(){
  onUiRefresh(showCopy);
  $("#sample").addEventListener("click",async()=>{ const img=await loadDemo(); if(img) openPhoto(img); });
}
