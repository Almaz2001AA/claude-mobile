const test=require('node:test');
const assert=require('node:assert/strict');

test('expired login preserves the requested conversation and consumes it once after login',async t=>{
 const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
 t.after(()=>{globalThis.fetch=oldFetch;globalThis.location=oldLocation;});
 globalThis.location={hash:'#/codex/a-conversation/files'};
 globalThis.fetch=async()=>({status:401,ok:false,json:async()=>({error:'Нужен вход'})});
 const {api,takeLoginDestination}=await import('../public/js/api.js');
 await assert.rejects(api('GET','/api/me'),error=>error.status===401);
 assert.equal(location.hash,'#/login');
 await assert.rejects(api('GET','/api/sessions'),error=>error.status===401);
 assert.equal(takeLoginDestination(),'#/codex/a-conversation/files');
 assert.equal(takeLoginDestination(),'#/');
});
