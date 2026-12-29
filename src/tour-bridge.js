// guided tour bridge: the tour stages a demo photo through this small api, so it
// can show the way through the app without touching a user's own photo
import { ANNOTATE, state } from "./state.js";
import { scheduleRender, refreshUi } from "./render.js";
import { detectionOff } from "./detection.js";
import { loadImage, unloadImage } from "./image.js";
import { addPlates } from "./plates.js";
import { finishAdjust } from "./screen.js";
import { initTour } from "./tour.js";
import { loadDemo, demoQuad } from "./demo.js";

let photo=null, staged=null;   // the demo photo, and its plate while the demo is up
const demoUp = () => !!staged && state.plates.includes(staged);

// "empty": the start page. "result": the demo photo with its plate covered, as the
// detection leaves it. staged, not edited: no detection runs, no undo step piles
// up. a photo the user dropped onto the page meanwhile is left alone
function showDemo(kind){
  if(kind==="empty"){ if(demoUp()) unloadImage(); }
  else if(!state.NW && photo){
    loadImage(photo);
    [staged]=addPlates([demoQuad(state.NW,state.NH)]);
  }
  scheduleRender(); refreshUi();
}
function leaveAdjust(){
  if(!state.selected) return;
  finishAdjust(); refreshUi();
}

export function initTourBridge(){
  if(!ANNOTATE) initTour({
    hasImage:()=>state.NW>0,
    loadDemo:async()=>{ photo=await loadDemo(); },
    showDemo,
    leaveAdjust,
    detects:()=>!detectionOff(),   // tour wording follows whether detection is on
  });
}
