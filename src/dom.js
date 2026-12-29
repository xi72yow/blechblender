export const $ = s => document.querySelector(s);

export const view = $("#view"), vctx = view.getContext("2d");
export const stage = $("#stage");

// post a line to the annotate status bar (no-op outside annotate mode)
export const anStatus = m => { const s=document.getElementById("anStatus"); if(s) s.textContent=m; };

// write only on change: a live region announces every write, even of the same text
export const setText = (sel, text) => { const el=$(sel); if(el.textContent!==text) el.textContent=text; };
// light up the button of a choice group whose data-[key] carries value
export const markChoice = (sel, key, value) => [...$(sel).children].forEach(b=>{
  const on=b.dataset[key]===value; b.classList.toggle("on",on); b.setAttribute("aria-pressed",on); });
export const icon = name => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// true while keystrokes belong to a form field and must not reach the canvas shortcuts
const KEYLESS_INPUTS = ["range","checkbox","radio","button","file"];
export const typingIn = el => !!el && (el.isContentEditable || el.tagName==="TEXTAREA" || el.tagName==="SELECT"
  || (el.tagName==="INPUT" && !KEYLESS_INPUTS.includes(el.type)));
