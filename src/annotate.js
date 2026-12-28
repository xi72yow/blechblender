// annotate mode (/?annotate) for the bb-trainer harness: the window.__bb hook,
// multi-plate staging, corner fixes and the slim action bar. "staged" plates are
// the ones not selected; the selected plate (always last in the list) is the active one
import { ANNOTATE, state } from "./state.js";
import { $, anStatus } from "./dom.js";
import { scheduleRender, onUiRefresh } from "./render.js";
import { autoDetect, applyDetections, setFoundHandler } from "./detection.js";
import { refilter } from "./detect.js";
import { checkpoint, resetHistory } from "./history.js";
import { deselect, removeActive, removePlate, replacePlates } from "./plates.js";

let anBadge = null, badgeTimer = null, anCountEl = null;   // found-badge + persistent count chip

// drop the active quad or the corners set so far (select a staged one first to delete that)
function dropActive(){
  removeActive();
  anStatus(state.plates.length ? `${state.plates.length} Kennzeichen markiert` : "Kennzeichen entfernt");
  scheduleRender();
}
// big transient badge with the found count
function showFound(n){
  if(!anBadge) return;
  anBadge.textContent = n ? (n===1 ? "1 Kennzeichen gefunden" : `${n} Kennzeichen gefunden`)
                          : "kein Kennzeichen gefunden";
  anBadge.classList.toggle("none", n===0);
  anBadge.classList.add("show");
  clearTimeout(badgeTimer); badgeTimer=setTimeout(()=>anBadge.classList.remove("show"), 3200);
}
// persistent chip with how many plates are currently placed
function updateCount(){
  if(!anCountEl) return;
  const n=state.plates.length;
  anCountEl.textContent = n===1 ? "1 Kennzeichen gesetzt" : `${n} Kennzeichen gesetzt`;
  anCountEl.classList.toggle("zero", n===0);
}
// action bar buttons follow the current selection
function updateButtons(){
  const has4=!!state.selected;
  const sv=$("#anSave"); if(sv) sv.disabled = state.plates.length===0;
  const ad=$("#anAdd"); if(ad) ad.disabled=!has4;
  const rm=$("#anRemove"); if(rm) rm.disabled = !has4 && !state.draft.length;
  document.querySelectorAll(".answap").forEach(b=>b.disabled=!has4);   // reorder needs a full quad
}

// corners in normalized image coords (0..1)
const norm = quad => quad.map(p=>({ x:+(p.x/state.NW).toFixed(6), y:+(p.y/state.NH).toFixed(6) }));

export function initAnnotateHook(){
  // read-only hook for the bb-trainer puppeteer harness and the export checks
  window.__bb = {
    hasImage: () => state.NW>0,
    // the four corners of the plate being edited, or null while none is complete
    points: () => state.selected ? norm(state.selected.quad) : null,
    // every plate as an array of 4 corners (staged first, the active one last), or null
    quads: () => state.plates.length ? state.plates.map(p=>norm(p.quad)) : null,
    // optional per-image slider rating (0..1) or null if you left it untouched
    rating: () => state.ratingValue,
    // the whole list as plain data: corners, effect settings, which plate is selected
    plates: () => state.plates.map(p=>({ id:p.id, selected:p===state.selected, quad:norm(p.quad),
      fx:{ ...p.fx, tpl:p.fx.tpl.id } })),
  };
}

export function initAnnotate(){
  if(!ANNOTATE) return;
  onUiRefresh(()=>{ updateButtons(); updateCount(); });
  setFoundHandler(showFound);
  document.body.classList.add("annotate");
  const bar=document.createElement("div"); bar.className="annobar";
  bar.innerHTML=
    `<div class="annorow">`+
      `<button class="btn" id="anSuggest">Vorschlag</button>`+
      `<button class="btn" id="anAdd" disabled>+ Kennzeichen <span class="kbd">A</span></button>`+
      `<button class="btn ghost" id="anRemove" disabled>Entfernen <span class="kbd">Entf</span></button>`+
      `<button class="btn primary" id="anSave" disabled>Speichern <span class="kbd">S</span></button>`+
      `<button class="btn ghost" id="anSkip">Überspringen <span class="kbd">D</span></button>`+
    `</div>`+
    // reorder the active quad's corners (fix mislabels: 2<->4 / 1<->3 diagonals, or rotate)
    `<div class="annorow">`+
      `<span class="anrate-lbl">Ecken:</span>`+
      `<button class="btn ghost answap" id="anSwap24" disabled title="Ecken 2 und 4 tauschen">2 ↔ 4</button>`+
      `<button class="btn ghost answap" id="anSwap13" disabled title="Ecken 1 und 3 tauschen">1 ↔ 3</button>`+
      `<button class="btn ghost answap" id="anRotate" disabled title="alle Ecken durchdrehen">↻ drehen</button>`+
    `</div>`+
    // live detection threshold (POSE_CONF) to explore operating points on the current image
    `<div class="annorate">`+
      `<span class="anrate-lbl" id="anConfLbl">Schwelle 0.50</span>`+
      `<input type="range" id="anConf" min="0.2" max="0.9" step="0.05" value="0.5" title="Erkennungs-Schwelle live testen (POSE_CONF)">`+
    `</div>`+
    `<div class="annorate">`+
      `<span class="anrate-lbl" id="anRateLbl">Bewertung (optional)</span>`+
      `<input type="range" id="anRating" min="-100" max="100" value="0" step="10" title="nur wenn richtig gut oder richtig schlecht">`+
    `</div>`+
    `<div class="annostatus" id="anStatus">warte auf Bild</div>`;
  document.body.appendChild(bar);
  const anHud=document.createElement("div"); anHud.className="anhud"; document.body.appendChild(anHud);
  anBadge=document.createElement("div"); anBadge.className="anbadge"; anHud.appendChild(anBadge);
  anCountEl=document.createElement("div"); anCountEl.className="ancount zero";
  anCountEl.textContent="0 Kennzeichen gesetzt"; anHud.appendChild(anCountEl);
  // timing log so the per-image gap is visible (model load vs inference vs decode);
  // detect.js posts into globalThis.__bbLog, the annotate loop marks image boundaries
  const anLogEl=document.createElement("div");
  anLogEl.style.cssText="position:absolute;left:16px;top:104px;"+   // under the count chip, with the stats
    "font:11px/1.45 ui-monospace,Menlo,monospace;color:#9feaff;"+
    "background:rgba(20,23,28,.92);border:1px solid var(--line);padding:6px 8px;"+
    "border-radius:8px;width:230px;max-height:240px;overflow:auto;pointer-events:auto;white-space:pre";
  anHud.appendChild(anLogEl);
  window.__bbLog=(tag,ms)=>{
    const l=document.createElement("div");
    l.textContent = ms==null ? tag : `${String(tag).padEnd(12)} ${Math.round(ms)}ms`;
    if(ms!=null && ms>=800) l.style.color="#ff8a4c";   // flag the slow step in orange
    anLogEl.prepend(l);
    while(anLogEl.childNodes.length>16) anLogEl.lastChild.remove();
  };
  // optional slider: only counts when you move it (untouched => no rating)
  const slider=$("#anRating"), rlbl=$("#anRateLbl");
  const rateText=v=> v<=-60?"richtig schlecht" : v<=-20?"eher schlecht" : v<20?"neutral" : v<60?"eher gut" : "richtig gut";
  slider.addEventListener("input",()=>{ const v=+slider.value; state.ratingValue=(v+100)/200;
    rlbl.textContent="Bewertung: "+rateText(v); });
  // confidence slider: re-threshold the current image's detections live (no re-inference)
  const conf=$("#anConf"), conflbl=$("#anConfLbl");
  conf.addEventListener("input",()=>{ const c=+conf.value; conflbl.textContent="Schwelle "+c.toFixed(2);
    const n=applyDetections(refilter(c)); anStatus(`Schwelle ${c.toFixed(2)}: ${n} Kennzeichen`); });
  window.__bbStatus=anStatus;   // let the harness post status too (loading, saved, …)
  // review mode: preload the stored corners of an already-labelled image so they
  // can be corrected (first quad active, rest staged). annotate-only mutation hook
  window.__bbLoad=quads=>{
    if(!state.NW||!Array.isArray(quads)||!quads.length) return;
    const toPx=q=>q.map(p=>({x:p.x*state.NW,y:p.y*state.NH}));
    replacePlates(quads.map(toPx)); resetHistory();   // stored labels are the baseline undo returns to
    anStatus(`${quads.length} gespeicherte Ecke(n) geladen, korrigieren`);
    scheduleRender();
  };

  // live query ranking: the harness pushes rows [{q,kept,shown,w}] after each
  // save/skip; better queries bubble up, the bar shows the learned keep-rate
  const rp=document.createElement("div"); rp.className="anratings";
  rp.innerHTML=`<div class="anratings-h">Query-Ranking</div><div class="anratings-b">noch keine Daten</div>`;
  anHud.appendChild(rp);
  window.__bbRatings=rows=>{
    const b=rp.querySelector(".anratings-b");
    if(!rows||!rows.length){ b.textContent="noch keine Daten"; return; }
    b.innerHTML=rows.map(r=>`<div class="anr-row${r.junk?" junk":""}"><span class="anr-bar" style="width:${Math.round(r.w*100)}%"></span>`+
      `<span class="anr-q">${r.q}</span><span class="anr-n">${r.n||""}</span></div>`).join("");
  };
  // stage the active quad so another plate can be marked on the same image
  const addPlate=()=>{ if(!state.selected) return;
    deselect();
    anStatus(`${state.plates.length} Kennzeichen markiert, weiteres setzen oder Speichern`);
    scheduleRender(); };
  let anoBusy=false;   // true from an action until the next image finishes detecting
  const fire=a=>{
    if(anoBusy) return;   // swallow the extra presses during the image-load gap
    if(a==="save"){ const qs=window.__bb.quads();
      if(!qs){ anStatus("keine Ecken gesetzt, erst 4 Ecken markieren"); return; }
      window.__bbAction?.("save",qs); }
    else window.__bbAction?.(a,null);
    // the next image load + detect takes ~1-2s; without feedback that gap felt like a
    // dead key (presses land while resolveAction is null and do nothing). grey the bar
    // and say what happened; the next image's autoDetect -> ui refresh restores states.
    anoBusy=true;
    anStatus(a==="save" ? "gespeichert, nächstes Bild lädt …" : "übersprungen, nächstes Bild lädt …");
    ["anSave","anSkip","anAdd","anRemove","anSuggest","anSwap24","anSwap13","anRotate"]
      .forEach(id=>{ const el=$("#"+id); if(el) el.disabled=true; });
  };
  window.__bbReady=()=>{ anoBusy=false; };   // harness clears busy once the next image is armed
  // reorder the active quad's corners in place (mislabel fixes)
  const reorder=(msg,fn)=>{ const q=state.selected?.quad; if(!q) return;
    checkpoint(); fn(q); anStatus(msg); scheduleRender(); };
  const swap=(i,j)=>reorder("Ecken getauscht", q=>{ [q[i],q[j]]=[q[j],q[i]]; });
  const rotate=()=>reorder("Ecken gedreht", q=>{ q.push(q.shift()); });
  $("#anSuggest").addEventListener("click",autoDetect);
  $("#anAdd").addEventListener("click",addPlate);
  $("#anRemove").addEventListener("click",dropActive);
  $("#anSave").addEventListener("click",()=>fire("save"));
  $("#anSkip").addEventListener("click",()=>fire("skip"));
  $("#anSwap24").addEventListener("click",()=>swap(1,3));
  $("#anSwap13").addEventListener("click",()=>swap(0,2));
  $("#anRotate").addEventListener("click",rotate);
  document.addEventListener("keydown",e=>{
    const k=e.key.toLowerCase();
    if(k==="a") addPlate();
    else if(k==="s") fire("save"); else if(k==="d") fire("skip");
    else if(k==="q") window.__bbAction?.("quit",null);
    else if(k==="x") swap(1,3);          // quick 2<->4 (the common mislabel)
    else if(k==="y") swap(0,2);          // 1<->3
    else if(k==="r") rotate();           // cycle corners
    else if(k==="backspace"||k==="delete"){ e.preventDefault();   // drop active quad, else last staged
      if(state.selected||state.draft.length) dropActive(); else { removePlate(state.plates.at(-1)); scheduleRender(); } }
  });
}
