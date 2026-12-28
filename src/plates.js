// the plate list: adding, selecting, removing and restyling plates. each call that
// changes the list is one undo step; corner drags checkpoint themselves (interaction.js)
import { state, defaults } from "./state.js";
import { checkpoint, seal, foldDraft } from "./history.js";

let nextId = 1;

// corners the pointer works on: the selected plate, else the draft
export const activePoints = () => state.selected ? state.selected.quad : state.draft;
export const unselected = () => state.plates.filter(p=>p!==state.selected);

// selecting raises the plate to the top of the paint order (so what is edited is
// never hidden under a neighbour) and makes its effect the panel's
export function select(plate){
  seal();
  state.draft=[]; state.selected=plate||null;
  if(!plate) return;
  state.plates.splice(state.plates.indexOf(plate),1); state.plates.push(plate);
  Object.assign(defaults, plate.fx);
}
export const deselect = () => select(null);

function add(quad){
  const plate={ id:nextId++, quad:quad.map(p=>({x:p.x,y:p.y})), fx:{...defaults} };
  state.plates.push(plate);
  return plate;
}
// append plates with the current effect; the first gets selected unless something is being edited
export function addPlates(quads){
  const added=quads.map(add);
  if(added.length && !state.selected && !state.draft.length) select(added[0]);
}
// swap the whole list without an undo step (new image, stored labels, tour demo)
export function replacePlates(quads){
  state.plates=[]; state.selected=null; state.draft=[];
  addPlates(quads);
}

// a tap on free space sets the next corner; the fourth turns the draft into a selected plate
export function placePoint(p){
  checkpoint();
  state.draft.push(p);
  if(state.draft.length<4) return;
  foldDraft();
  select(add(state.draft));
}

export function removePlate(plate){
  if(!plate) return false;
  checkpoint();
  state.plates=state.plates.filter(p=>p!==plate);
  if(state.selected===plate) state.selected=null;
  return true;
}
// drop what is being edited: the selected plate, else the draft
export function removeActive(){
  if(state.selected) return removePlate(state.selected);
  if(!state.draft.length) return false;
  checkpoint(); state.draft=[];
  return true;
}

// change effect settings: always for the next plate, and for the selected one as an undo step
export function editFx(patch){
  Object.assign(defaults, patch);
  const plate=state.selected, keys=Object.keys(patch);
  if(!plate || keys.every(k=>plate.fx[k]===patch[k])) return;
  checkpoint(`fx:${plate.id}:${keys}`);
  Object.assign(plate.fx, patch);
}
