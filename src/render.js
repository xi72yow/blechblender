// draws the view canvas (the composed photo) and has the markers and the dom
// follow: the dom through the ui refresh hooks
import { ANNOTATE, state } from "./state.js";
import { vctx } from "./dom.js";
import { compose, composeView } from "./document.js";
import { drawMarkers } from "./overlay.js";
import { drawAnnotations } from "./annotate-overlay.js";

const uiHooks = [];
export const onUiRefresh = fn => { uiHooks.push(fn); };
export function refreshUi(){ uiHooks.forEach(fn=>fn()); }

// while a corner or the whole plate is being dragged, thin the preview out
// further so the real plate underneath stays visible to aim at
const previewAlpha = () => (state.dragIndex>=0||state.movingQuad) ? Math.min(state.previewAlpha,0.55) : state.previewAlpha;

function render(){
  if(ANNOTATE){
    // transparent dummy-plate guide for every plate instead of the effect; with
    // the corners right it lines up with the real plate
    compose(vctx, state.plates, ()=>0.3);
    drawAnnotations();
  }
  else if(state.peek) compose(vctx, []);
  else composeView(vctx, state.plates, state.selected ? previewAlpha() : 1);
  refreshUi();
  drawMarkers();   // last: they sit where the layout puts the photo once the ui has settled
}
let rafPending = false;
export function scheduleRender(){ if(rafPending)return; rafPending=true;
  requestAnimationFrame(()=>{ rafPending=false; render(); }); }
