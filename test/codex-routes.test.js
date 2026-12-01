const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const WebSocket = require('ws');
const {createApp} = require('../src/server');
const {Viewers} = require('../src/viewers');
const {tmpDir, waitFor} = require('./helpers');
const ID = '01a106a2-233f-7f80-bb31-3bf05facea69';
function setup({dir = tmpDir()} = {}) {
  const codex = new EventEmitter();
  const calls=[];
  const snapshot = {thread:{id:ID,cwd:dir,status:{type:'idle'},name:'Codex'},items:[],requests:[],controllable:true};
  Object.assign(codex, {list:async()=>({data:[snapshot.thread]}),read:async()=>snapshot,open:async()=>snapshot,snapshot:()=>snapshot,create:async(cwd)=>{calls.push(['create',cwd]);return snapshot;},send:async(...args)=>calls.push(['send',...args]),stop:async(...args)=>calls.push(['stop',...args]),answer:async(...args)=>calls.push(['answer',...args]),close:()=>{}});
  const app = createApp({codex,sessions:{},status:{},input:{},auth:{verify:t=>t==='ok'},viewers:new Viewers(),publicDir:dir,paths:{codexUploads:path.join(dir,'codex-uploads.json')},push:{notify:async()=>{}},heartbeatIntervalMs:0});
  return {app,codex,calls,snapshot,dir};
}
async function running(t,options) {const ctx=setup(options);await new Promise(r=>ctx.app.server.listen(0,'127.0.0.1',r));ctx.base=`http://127.0.0.1:${ctx.app.server.address().port}`;t.after(()=>{ctx.app.close();fs.rmSync(ctx.dir,{recursive:true,force:true});});ctx.call=(method,url,body,headers={})=>fetch(ctx.base+url,{method,headers:{cookie:'cm_auth=ok','content-type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});return ctx;}
test('Codex routes require authentication and reject foreign writes',async t=>{
 const c=await running(t);
 assert.equal((await fetch(c.base+'/api/codex/threads')).status,401);
 assert.equal((await c.call('POST','/api/codex/threads',{cwd:c.dir},{origin:'https://evil.example'})).status,403);
 assert.deepEqual(await (await c.call('GET','/api/codex/threads')).json(),{data:[c.snapshot.thread]});
});
test('Codex creation, open, send, stop and answer reach the same thread',async t=>{
 const c=await running(t);const base='/api/codex/threads/'+ID;
 assert.equal((await c.call('POST','/api/codex/threads',{cwd:c.dir})).status,201);
 assert.equal((await c.call('POST',base+'/open',{})).status,200);
 assert.equal((await c.call('POST',base+'/input',{text:'привет'})).status,200);
 assert.equal((await c.call('POST',base+'/stop',{})).status,200);
 assert.equal((await c.call('POST',base+'/answer',{requestId:7,result:{decision:'decline'}})).status,200);
 assert.deepEqual(c.calls,[['create',c.dir],['send',ID,'привет',[]],['stop',ID],['answer',ID,7,{decision:'decline'}]]);
 assert.equal((await c.call('POST',base+'/input',{text:'',attachments:['/etc/passwd']})).status,400);
 assert.equal((await c.call('POST','/api/codex/threads',{cwd:'relative'})).status,400);
});
test('Codex uploads attach only files uploaded for this thread',async t=>{
 const c=await running(t);const base='/api/codex/threads/'+ID;
 const res=await fetch(c.base+base+'/upload?filename=photo.png',{method:'POST',headers:{cookie:'cm_auth=ok'},body:Buffer.from('image')});
 assert.equal(res.status,201);const upload=await res.json();assert.equal(path.dirname(upload.path),path.join(c.dir,'uploads'));
 assert.equal((await c.call('POST',base+'/input',{text:'look',attachments:[upload.path]})).status,200);
 assert.deepEqual(c.calls.at(-1),['send',ID,'look',[upload.path]]);
 assert.equal((await c.call('POST',base+'/input',{text:'look',attachments:[path.join(c.dir,'uploads','missing.png')]})).status,400);
});
test('restored attachment remains authorized after app restart, but not in another thread',async t=>{
 const first=await running(t);const base='/api/codex/threads/'+ID;
 const response=await fetch(first.base+base+'/upload?filename=note.txt',{method:'POST',headers:{cookie:'cm_auth=ok'},body:'saved file'});
 const {path:file}=await response.json();
 const restarted=await running(t,{dir:first.dir});
 assert.equal((await restarted.call('POST',base+'/input',{text:'restored',attachments:[file]})).status,200);
 assert.equal((await restarted.call('POST','/api/codex/threads/another/input',{text:'foreign',attachments:[file]})).status,400);
});
test('Codex thread pagination forwards the opaque cursor',async t=>{
 const c=await running(t); let received;
 c.codex.list=async options=>{received=options;return {data:[]};};
 assert.equal((await c.call('GET','/api/codex/threads?cursor=next%2Bpage')).status,200);
 assert.deepEqual(received,{limit:100,cursor:'next+page'});
});
test('Codex websocket authenticates, streams updates, and clears listeners on close',async t=>{
 const c=await running(t);const url=c.base.replace('http:','ws:')+'/ws/codex/'+ID;const baseline=c.codex.listenerCount('update');
 const denied=new WebSocket(url,{headers:{origin:c.base}});await new Promise(r=>denied.once('error',r));
 const ws=new WebSocket(url,{headers:{origin:c.base,cookie:'cm_auth=ok'}});t.after(()=>ws.terminate());const messages=[];ws.on('message',raw=>messages.push(JSON.parse(raw)));await new Promise(r=>ws.once('open',r));await waitFor(()=>messages.length);
 assert.equal(messages[0].type,'snapshot');assert.equal(messages[0].thread.id,ID);
 c.snapshot.items.push({id:'u',kind:'user',text:'one'});c.codex.emit('update',ID);
 await waitFor(()=>messages.some(m=>m.items?.length===1));
 ws.close();await waitFor(()=>c.codex.listenerCount('update')===baseline);
});

test('Codex notices carry their route and resolved prompts cancel Telegram reminders', () => {
 const {wireCodexNotifications}=require('../src/codex-routes');const codex=new EventEmitter();const reminders=[],notices=[];
 let pending=[{id:1}];let active=true;
 codex.snapshot=()=>({requests:pending,thread:{status:{type:active?'active':'idle'}}});
 const stop=wireCodexNotifications({codex,viewers:new Viewers(),push:{notify:async(kind,notice)=>notices.push(notice)},telegram:{onEvent:(name,notice)=>reminders.push([name,notice])}});
 codex.emit('request',ID);assert.equal(reminders[0][1].url,`/#/codex/${ID}`);
 pending=[];codex.emit('update',ID);assert.equal(reminders.at(-1)[1],null);
 active=false;codex.emit('completed',ID);const count=reminders.length;codex.emit('update',ID);assert.equal(reminders.length,count,'idle delta does not cancel completion reminder');
 stop();assert.equal(codex.listenerCount('update'),0);
});
test('Codex Files tab lists and downloads only inside the thread folder',async t=>{
 const c=await running(t);const base='/api/codex/threads/'+ID;
 fs.writeFileSync(path.join(c.dir,'report.txt'),'REPORT');
 assert.equal((await fetch(c.base+base+'/download?path=report.txt')).status,401);
 assert.ok((await (await c.call('GET',base+'/files')).json()).entries.some(e=>e.name==='report.txt'));
 assert.ok((await (await c.call('GET',base+'/files/recent')).json()).some(f=>f.path==='report.txt'));
 const dl=await c.call('GET',base+'/download?path='+encodeURIComponent(path.join(c.dir,'report.txt')));
 assert.equal(dl.status,200);assert.equal(await dl.text(),'REPORT');
 assert.equal((await c.call('GET',base+'/download?path=%2Fetc%2Fpasswd')).status,403);
});
