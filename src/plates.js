// the plate list: adding, selecting, removing and restyling plates. each call that
// changes the list is one undo step; corner drags checkpoint themselves (interaction.js)
import { state, defaults } from "./state.js";
import { checkpoint, seal, foldDraft } from "./history.js";

let nextId = 1;

// corners the pointer works on: the selected plate, else the draft
export const activePoints = () => state.selected ? state.selected.quad : state.draft;
export const unselected = () => state.plates.filter(p=>p!==state.selected);
// the order the ui lists and numbers plates in. the paint order is no use for
// that, it moves with the selection
export const listed = () => [...state.plates].sort((a,b)=>a.id-b.id);
export const numberOf = plate => listed().indexOf(plate)+1;

// selecting raises the plate to the top of the paint order (so what is edited is
// never hidden under a neighbour) and makes its effect the next plate's
export function select(plate){
  seal();
  state.draft=[]; state.marking=false; state.selected=plate||null;
  if(!plate) return;
  state.plates.splice(state.plates.indexOf(plate),1); state.plates.push(plate);
  Object.assign(defaults, plate.fx);
}
export const deselect = () => select(null);
// leave the selection and take the corners of one more plate
export function startMarking(){ deselect(); state.marking=true; }

function add(quad){
  const plate={ id:nextId++, quad:quad.map(p=>({x:p.x,y:p.y})), fx:{...defaults} };
  state.plates.push(plate);
  return plate;
}
// append plates with the current effect, none of them selected
export const addPlates = quads => quads.map(add);
// swap the whole list without an undo step (new image, stored labels, tour demo).
// the first plate becomes the one being edited
export function replacePlates(quads){
  state.plates=[]; state.selected=null; state.draft=[]; state.marking=false;
  const added=addPlates(quads);
  if(added.length) select(added[0]);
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

// change effect settings: always for the next plate, and as one undo step for
// the selected plate, or for every plate when all is set
export function editFx(patch, all=false){
  Object.assign(defaults, patch);
  const keys=Object.keys(patch), differs=p=>keys.some(k=>p.fx[k]!==patch[k]);
  const targets=(all ? state.plates : [state.selected]).filter(p=>p && differs(p));
  if(!targets.length) return;
  checkpoint(`fx:${all ? "all" : targets[0].id}:${keys}`);
  for(const p of targets) Object.assign(p.fx, patch);
}
