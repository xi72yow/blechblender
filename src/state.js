import { TEMPLATES } from "./templates.js";

// /?annotate strips the app to the corner picker + save/skip for the bb-trainer
// harness: no guided tour, no effect ui
export const ANNOTATE = new URLSearchParams(location.search).has("annotate");

// image + selection shared by rendering, pointer interaction and the ui
export const state = {
  NW:0, NH:0,              // natural dimensions
  points:[],               // current quad points in natural coords [{x,y}]
  stagedPlates:[],         // annotate: completed quads awaiting save (multi-plate)
  ratingValue:null,        // annotate: optional slider rating for the current image (0..1) or null
  dragIndex:-1,            // corner being dragged
  hoverIndex:-1,           // corner under the mouse
  movingQuad:false,        // whole quad being dragged
};

// effect configuration, read by every render of the active quad
export const settings = {
  mode:"plate",
  blurAmt:26,
  plateText:"AB CD 123",
  lightAdapt:0.42, wearAmt:0.02,
  plateAlpha:1,            // PREVIEW opacity only; applying always draws opaque
  holderOn:false, holderText:"www.meine-website.de",
  tpl:TEMPLATES[0],
  plateSide:"front",       // front = nur Stempelplakette · rear = HU + Stempel
  huMM:12, huYY:2027,      // HU-Plakette Monat/Jahr
  seasonOn:false, seasonFrom:"03", seasonTo:"10",
};
