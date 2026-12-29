// the adjust sheet: effect and dummy plate settings of the plate being edited
import { state, defaults } from "./state.js";
import { TEMPLATES } from "./templates.js";
import { $, setText, markChoice } from "./dom.js";
import { scheduleRender, onUiRefresh } from "./render.js";
import { seal } from "./history.js";
import { editFx, numberOf } from "./plates.js";
import { finishAdjust, removeCurrent } from "./screen.js";

const pad2 = n => String(n).padStart(2,"0");
const show = (sel, visible) => { $(sel).hidden=!visible; };

// which fields are visible follows the effect, the template and the toggles
function showLayout(fx){
  const isDE = fx.tpl.country==="D";
  markChoice("#modes","mode",fx.mode); markChoice("#sideSeg","side",fx.plateSide);
  show("#plateField", fx.mode==="plate"); show("#blurField", fx.mode==="blur");
  show("#deExtras", isDE); show("#huRow", fx.plateSide==="rear");
  show("#seasonToggle", isDE); show("#seasonRow", isDE && fx.seasonOn); show("#holderText", fx.holderOn);
}
// write every control from fx. only when another effect comes into the sheet
// (selection, undo/redo), never while typing: huText would be reformatted under the caret
function showValues(fx){
  $("#tpl").value=fx.tpl.id;
  $("#huText").value=`${pad2(fx.huMM)}/${pad2(fx.huYY%100)}`;
  $("#seasonOn").checked=fx.seasonOn; $("#seasonFrom").value=fx.seasonFrom; $("#seasonTo").value=fx.seasonTo;
  $("#plateText").value=fx.plateText;
  $("#holderOn").checked=fx.holderOn; $("#holderText").value=fx.holderText;
  for(const [id,v] of [["light",fx.lightAdapt*100],["wear",fx.wearAmt*100],["blur",fx.blurAmt]]){
    $("#"+id).value=Math.round(v); $(`#${id}Val`).textContent=Math.round(v);
  }
  // what is switched on must not hide behind the fold
  if(fx.holderOn || fx.seasonOn) $("#more").open=true;
}

let shownFx = null;            // effect object whose values the controls currently hold
function update(){
  const {selected}=state, fx=selected ? selected.fx : defaults;
  if(fx!==shownFx){ shownFx=fx; showValues(fx); }
  showLayout(fx);
  if(selected) setText("#adjustTitle",`Kennzeichen ${numberOf(selected)} anpassen`);
}

export function initAdjust(){
  const edit = patch => { editFx(patch); scheduleRender(); };
  const segment = (sel, key, prop) => $(sel).addEventListener("click",e=>{
    const b=e.target.closest("button"); if(b) edit({[prop]:b.dataset[key]}); });
  const field = (id, event, read) => $("#"+id).addEventListener(event,e=>edit(read(e.target)));
  const slider = (id, apply) => $("#"+id).addEventListener("input",e=>{
    $(`#${id}Val`).textContent=e.target.value; apply(+e.target.value); scheduleRender(); });

  segment("#modes","mode","mode");
  segment("#sideSeg","side","plateSide");   // Schild-Seite (vorne/hinten)
  TEMPLATES.forEach(t=>{ const o=document.createElement("option"); o.value=t.id; o.textContent=t.name; $("#tpl").appendChild(o); });
  field("tpl","change",el=>({ tpl:TEMPLATES.find(t=>t.id===el.value)||TEMPLATES[0] }));
  // HU Monat/Jahr
  field("huText","input",el=>{
    const m=el.value.split(/[^0-9]+/).filter(Boolean);
    let y=parseInt(m[1]); if(isNaN(y)) y=27;
    return { huMM:Math.min(12,Math.max(1,parseInt(m[0])||12)), huYY:y<100?2000+y:y };
  });
  field("seasonOn","change",el=>({ seasonOn:el.checked }));
  field("seasonFrom","input",el=>({ seasonFrom:el.value }));
  field("seasonTo","input",el=>({ seasonTo:el.value }));
  field("plateText","input",el=>({ plateText:el.value }));
  field("holderOn","change",el=>({ holderOn:el.checked }));
  field("holderText","input",el=>({ holderText:el.value }));
  slider("light", v=>editFx({ lightAdapt:v/100 }));
  slider("wear", v=>editFx({ wearAmt:v/100 }));
  slider("blur", v=>editFx({ blurAmt:v }));
  slider("alpha", v=>{ state.previewAlpha=v/100; });
  // a committed field (blur, slider release) closes its undo step
  $(".panel").addEventListener("change",seal);

  $("#adjustBack").addEventListener("click",finishAdjust);
  $("#done").addEventListener("click",finishAdjust);
  $("#remove").addEventListener("click",removeCurrent);
  onUiRefresh(update);
}
