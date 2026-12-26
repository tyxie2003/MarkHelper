const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'checkmark-native.js'), 'utf8');
function setup(opts = {}) {
  const rect = (left, top, width, height) => ({left, top, width, height, right:left+width, bottom:top+height});
  const state = {activated:0, clicks:[], current:true, marks:[]};
  const mark = () => ({isConnected:true, closest:()=>null, getAttribute:k=>k==='data-stamp-type'?'checkmark':null, getBoundingClientRect:()=>rect(443, 241, 14, 14)});
  if (opts.existing) state.marks.push(mark());
  const image = {isConnected:true, getBoundingClientRect:()=>rect(200, 100, 600, 700), closest:()=>null,
    dispatchEvent:event=> {state.clicks.push(event); if (opts.showMark !== false && event.type !== "pointerup") state.marks.push(mark()); if (opts.cancelAfterClick) state.current=false;}};
  const parent = {querySelectorAll:s=>s==='img'?[image]:state.marks, contains:e=>e===image}; image.parentElement=parent;
  let active = opts.active || false;
  const tool = {isConnected:true, disabled:false, textContent:'', closest:()=>null, getBoundingClientRect:()=>rect(200, 5, 30, 30),
    getAttribute:k=>k==='aria-label'?(opts.nested ? '' : (opts.label || 'Checkmark')):k==='aria-pressed'?(opts.cssActive ? null : (active?'true':'false')):k==='class'&&opts.cssActive&&active?'is-active':null,
    querySelectorAll:()=>opts.nested?[{getAttribute:k=>k==='title'?'Check mark (C)':null}]:[],
    click:()=>{state.activated++; if (!opts.refuse && !opts.delayed) active=true; if (opts.cancelOnTool) state.current=false;}};
  const view = {innerWidth:1000, innerHeight:900, setTimeout:fn=>{if(opts.delayed && state.activated) active=true; fn();}, MouseEvent:class {constructor(type, props) {Object.assign(this,{type},props);}}};
  if (opts.pointer) view.PointerEvent = view.MouseEvent;
  const doc = {defaultView:view, querySelectorAll:()=>opts.ambiguous?[tool,tool]:[tool], elementFromPoint:()=>opts.badHit?{closest:()=>null}:image}; image.ownerDocument=doc;
  const context=vm.createContext({}); vm.runInContext(source, context);
  const box={x:.1,y:.15,width:.3,height:.1}; // proposed right point: (458,240)
  return {state, run:()=>context.__CMPlaceCheckmark(image,box,{isCurrent:()=>state.current,panel:opts.panel})};
}
test('activates only exact native checkmark tool and sends one click beside formula', async()=>{
  const h=setup(); assert.equal((await h.run()).status,'visible'); assert.equal(h.state.activated,1); assert.equal(h.state.clicks.length,1);
  assert.equal(h.state.clicks[0].type,'click'); assert.equal(h.state.clicks[0].clientX,458); assert.equal(h.state.clicks[0].clientY,240);
});
test('unknown tool, ambiguous toolbar, unsafe hit, or refused selection fail closed',async()=>{
  for(const opts of [{label:'Checkmark +'},{ambiguous:true},{badHit:true},{refuse:true},{cancelOnTool:true}]) {
    const h=setup(opts); assert.ok(['manual','tool_required'].includes((await h.run()).status)); assert.equal(h.state.clicks.length,0);
  }
});
test('existing nearby stamp does not trigger another click',async()=>{
  const h=setup({existing:true,active:true}); assert.equal((await h.run()).status,'existing'); assert.equal(h.state.clicks.length,0); assert.equal(h.state.activated,0);
});
test('completed but unlabeled native gesture advances as sent, interrupted placement stays unverified',async()=>{
  const sent=setup({showMark:false}); assert.equal((await sent.run()).status,'sent'); assert.equal(sent.state.clicks.length,1);
  const interrupted=setup({cancelAfterClick:true}); assert.equal((await interrupted.run()).status,'unverified'); assert.equal(interrupted.state.clicks.length,1);
});
test('one approval activates nested toolbar label with CSS selection after rerender delay',async()=>{
  const h=setup({nested:true,cssActive:true,delayed:true,pointer:true}); assert.equal((await h.run()).status,'visible'); assert.equal(h.state.activated,1); assert.deepEqual(h.state.clicks.map(e=>e.type),['pointerdown','pointerup']);
});
test('off-target panel obstruction and stale starting context do not click',async()=>{
  const h=setup({panel:{getBoundingClientRect:()=>({left:0,top:0,right:1000,bottom:900})}}); assert.equal((await h.run()).status,'manual'); assert.equal(h.state.activated,0);
  const stale=setup(); stale.state.current=false; assert.equal((await stale.run()).status,'manual'); assert.equal(stale.state.clicks.length,0);
});


test('Safari pointer events use a single native press/release gesture, without a second click', async()=>{
  const h=setup({pointer:true}); assert.equal((await h.run()).status,'visible'); assert.deepEqual(h.state.clicks.map(e=>e.type),['pointerdown','pointerup']); assert.equal(h.state.marks.length,1);
});
