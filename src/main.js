// entry: loads the plate fonts and wires the modules together. the order of the
// init calls is the order the listeners and ui refresh hooks are registered in
import "./style.css";
import "./tour.css";
import "./annotate.css";
import feMtlUrl from "./assets/fonts/GL-Nummernschild-Mtl.ttf";
import feEngUrl from "./assets/fonts/GL-Nummernschild-Eng.ttf";
import { scheduleRender } from "./render.js";
import { initInteraction } from "./interaction.js";
import { initZoomControls } from "./viewport.js";
import { initScreen } from "./screen.js";
import { initOverview } from "./overview.js";
import { initAdjust } from "./adjust.js";
import { initMarking } from "./marking.js";
import { initHero, paintProof } from "./hero.js";
import { initDetection } from "./detection.js";
import { initImageInput } from "./image.js";
import { initTourBridge } from "./tour-bridge.js";
import { initAnnotateHook, initAnnotate } from "./annotate.js";

// FE-Schrift (GL-Nummernschild, free license) hosted locally; re-render once ready
Promise.all([
  new FontFace("FE-Mittelschrift",`url(${feMtlUrl})`).load(),
  new FontFace("FE-Engschrift",`url(${feEngUrl})`).load(),
]).then(fonts=>{ fonts.forEach(f=>document.fonts.add(f)); scheduleRender(); paintProof(); })
  .catch(()=>{});

initInteraction();
initZoomControls();
initScreen();
initOverview();
initAdjust();
initMarking();
initHero();
initDetection();
initImageInput();
initTourBridge();
initAnnotateHook();
initAnnotate();
