// undo/redo over snapshots of the plate list (plates, selection, corner draft).
// the photo itself is never part of a step, so history stays small
import { state, defaults } from "./state.js";

const LIMIT = 100;
const past = [], future = [];
let openTag = null;            // checkpoints repeating this tag fold into the open step

const clonePlate = p => ({ id:p.id, quad:p.quad.map(c=>({...c})), fx:{...p.fx} });
function snapshot(){
  return { plates:state.plates.map(clonePlate), selected:state.plates.indexOf(state.selected),
           draft:state.draft.map(c=>({...c})) };
}
function restore(s){
  state.plates=s.plates; state.selected=s.plates[s.selected]||null; state.draft=s.draft;
  if(state.selected) Object.assign(defaults, state.selected.fx);
}

// call before a change. a tag merges a run of equal edits (typing, a slider) into one step
export function checkpoint(tag=null){
  if(tag && tag===openTag) return;
  past.push(snapshot()); if(past.length>LIMIT) past.shift();
  future.length=0; openTag=tag;
}
// end the open step, the next tagged checkpoint starts a new one
export function seal(){ openTag=null; }
// a finished plate is one step: forget the checkpoints taken while its corners were set
export function foldDraft(){ while(past.length && past.at(-1).draft.length) past.pop(); }

function step(from, to){
  if(!from.length) return false;
  to.push(snapshot()); restore(from.pop()); openTag=null;
  return true;
}
export const undo = () => step(past, future);
export const redo = () => step(future, past);
// back to the state the image started with; every step stays redoable
export function rewind(){ const any=past.length>0; while(undo()); return any; }

export const canUndo = () => past.length>0;
export const canRedo = () => future.length>0;
export const pristine = () => !past.length && !future.length;
export function resetHistory(){ past.length=0; future.length=0; openTag=null; }
