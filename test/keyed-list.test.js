const test = require('node:test');
const assert = require('node:assert/strict');

// Only tree ordering is needed here; the browser test covers actual DOM rendering.
class Parent {
 constructor() { this.childNodes=[]; this.mutations=0; }
 insertBefore(node, before) {
  const old=this.childNodes.indexOf(node); if(old>=0)this.childNodes.splice(old,1);
  const index=before?this.childNodes.indexOf(before):this.childNodes.length;
  this.childNodes.splice(index,0,node); node.parent=this; this.mutations++;
 }
}
test('streaming keeps unchanged message nodes and performs no mutations for identical snapshots',async()=>{
 const { keyedList }=await import('../public/js/keyed-list.js');
 const parent=new Parent();
 const render=keyedList(parent,item=>({text:item.text,remove(){this.parent.childNodes.splice(this.parent.childNodes.indexOf(this),1);}}));
 render([{id:'a',text:'first'},{id:'b',text:'stream'}]);
 const first=parent.childNodes[0],stream=parent.childNodes[1]; const mutations=parent.mutations;
 assert.equal(render([{id:'a',text:'first'},{id:'b',text:'stream'}]),false);
 assert.equal(parent.mutations,mutations);
 render([{id:'a',text:'first'},{id:'b',text:'stream more'},{id:'c',text:'new'}]);
 assert.equal(parent.childNodes[0],first); assert.notEqual(parent.childNodes[1],stream);
 assert.deepEqual(parent.childNodes.map(n=>n.text),['first','stream more','new']);
 render([{id:'c',text:'new'},{id:'a',text:'first'}]);
 assert.deepEqual(parent.childNodes.map(n=>n.text),['new','first']); assert.equal(parent.childNodes[1],first);
});
