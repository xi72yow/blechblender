import { TEMPLATES } from "./templates.js";

// /?annotate strips the app to the corner picker + save/skip for the bb-trainer
// harness: no guided tour, no effect ui
export const ANNOTATE = new URLSearchParams(location.search).has("annotate");

// the photo's plates plus the pointer state shared by rendering, interaction and
// the ui. plates, selection and draft change through plates.js
export const state = {
  NW:0, NH:0,              // natural dimensions
  sourceName:null,         // file name of the opened photo, null for pasted or sample images
  plates:[],               // [{id, quad:[4 x {x,y}], fx}] in paint order, natural coords
  selected:null,           // plate being edited; always the last (topmost) entry
  draft:[],                // 0..3 corners of a plate that is being marked
  marking:false,           // corners for one more plate are wanted although plates exist
  previewAlpha:1,          // view-only opacity of the selected dummy plate, never exported
  peek:false,              // view-only: the untouched photo while the peek button is held
  ratingValue:null,        // annotate: optional slider rating for the current image (0..1) or null
  dragIndex:-1,            // corner being dragged
  hoverIndex:-1,           // corner under the mouse
  movingQuad:false,        // whole quad being dragged
};

// effect of the next plate. it follows the plate that was edited last and the
// choice made for all plates, so a new plate continues with what was last on screen
export const defaults = {
  mode:"plate",
  blurAmt:26,
  plateText:"AB CD 123",
  lightAdapt:0.42, wearAmt:0.02,
  holderOn:false, holderText:"www.meine-website.de",
  tpl:TEMPLATES[0],
  plateSide:"front",       // front = nur Stempelplakette · rear = HU + Stempel
  huMM:12, huYY:2027,      // HU-Plakette Monat/Jahr
  seasonOn:false, seasonFrom:"03", seasonTo:"10",
};
