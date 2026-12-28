export const $ = s => document.querySelector(s);

export const view = $("#view"), vctx = view.getContext("2d");
export const stage = $("#stage");

// post a line to the annotate status bar (no-op outside annotate mode)
export const anStatus = m => { const s=document.getElementById("anStatus"); if(s) s.textContent=m; };

// true while keystrokes belong to a form field and must not reach the canvas shortcuts
const KEYLESS_INPUTS = ["range","checkbox","radio","button","file"];
export const typingIn = el => !!el && (el.isContentEditable || el.tagName==="TEXTAREA" || el.tagName==="SELECT"
  || (el.tagName==="INPUT" && !KEYLESS_INPUTS.includes(el.type)));
