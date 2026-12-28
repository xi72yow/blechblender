export const $ = s => document.querySelector(s);

export const view = $("#view"), vctx = view.getContext("2d");
export const stage = $("#stage");

// post a line to the annotate status bar (no-op outside annotate mode)
export const anStatus = m => { const s=document.getElementById("anStatus"); if(s) s.textContent=m; };
