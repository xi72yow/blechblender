// the marking sheet: leads through the four corners of a plate set by hand
import { state } from "./state.js";
import { $, setText } from "./dom.js";
import { scheduleRender, onUiRefresh } from "./render.js";
import { canDetect, detectionOutcome } from "./detection.js";
import { removeActive } from "./plates.js";
import { screen, leaveMarking, CORNERS } from "./screen.js";

const HOW = "Tippe nacheinander die vier Ecken an, den Rest erledigt die App.";
// said plainly, the sheet is the way on and not an error
const WHY = {
  none:"Hier hat die Erkennung kein Kennzeichen gefunden. ",
  "nothing-new":"Die Erkennung hat kein weiteres Kennzeichen gefunden. ",
  failed:"Die Erkennung hat diesmal nicht geklappt. ",
};

function update(){
  if(screen()!=="mark") return;
  const {plates,draft}=state, n=draft.length;
  $("#markBack").hidden=!plates.length;
  setText("#markTitle",plates.length ? "Weiteres Kennzeichen markieren" : "Kennzeichen markieren");
  setText("#markSub",(WHY[detectionOutcome()]||"")+HOW);
  [...$("#cornerSteps").children].forEach((li,i)=>{
    li.classList.toggle("done",i<n); li.classList.toggle("next",i===n);
    i===n ? li.setAttribute("aria-current","step") : li.removeAttribute("aria-current");
  });
  $("#dropDraft").hidden=!n;
  $("#autodetect").hidden=!canDetect();
}

export function initMarking(){
  $("#cornerSteps").replaceChildren(...CORNERS.map(name=>Object.assign(document.createElement("li"),{ textContent:name })));
  $("#markBack").addEventListener("click",leaveMarking);
  $("#dropDraft").addEventListener("click",()=>{ removeActive(); scheduleRender(); });
  onUiRefresh(update);
}
