const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../public/js/codex-model.js');
test('Codex approvals name their scope and grant only requested permissions', async()=>{
 const {approvalChoices}=await load();
 assert.deepEqual(approvalChoices({method:'item/commandExecution/requestApproval',params:{}}).map(c=>c.result.decision),['accept','acceptForSession','decline','cancel']);
 const permissions={network:{enabled:true},fileSystem:{write:['/tmp/example']}};
 const choices=approvalChoices({method:'item/permissions/requestApproval',params:{permissions}});
 assert.deepEqual(choices[0].result,{permissions,scope:'turn'});
 assert.deepEqual(choices[1].result,{permissions,scope:'session'});
 assert.deepEqual(choices.at(-1).result,{permissions:{},scope:'turn'});
 assert.deepEqual(approvalChoices({method:'unknown',params:{}}),[]);
});
test('Codex status reflects requests and active turns',async()=>{
 const {statusText}=await load();
 assert.equal(statusText({status:{type:'active',activeFlags:[]}},[]),'● Работает…');
 assert.equal(statusText({status:{type:'idle'}},[{id:1}]),'◐ Ждёт вашего ответа');
 assert.equal(statusText({status:{type:'notLoaded'}},[]),'○ Разговор сохранён');
});

test('thread search filters by folder, prioritizes pins and sorts by activity', async () => {
 const { filterThreads, latestThread } = await load();
 const threads = [
  {id:'a',cwd:'/app',name:'Old',updatedAt:1,status:{type:'idle'}},
  {id:'b',cwd:'/app',preview:'Fix login',updatedAt:3,status:{type:'active'}},
  {id:'c',cwd:'/other',name:'Question',updatedAt:2,status:{type:'active',activeFlags:['waitingOnApproval']}},
 ];
 assert.deepEqual(filterThreads(threads,{query:'APP',pins:['a']}).map(t=>t.id),['a','b']);
 assert.deepEqual(filterThreads(threads,{filter:'working'}).map(t=>t.id),['b']);
 assert.deepEqual(filterThreads(threads,{filter:'waiting'}).map(t=>t.id),['c']);
 assert.equal(latestThread(threads,'/app/').id,'b');
 assert.equal(latestThread(threads,'/missing'),null);
});
test('active operation explains work but never overrides waiting or idle', async () => {
 const { activityText } = await load();
 const items=[{kind:'tool',name:'Bash',status:'inProgress',input:{command:'npm test'}}];
 assert.match(activityText({status:{type:'active'}},[],items),/npm test/);
 assert.equal(activityText({status:{type:'idle'}},[],items),'○ Свободен');
 assert.equal(activityText({status:{type:'active'}},[{id:1}],items),'◐ Ждёт вашего ответа');
});
test('conversation changes deduplicate paths and keep the last deletion or recreation', async () => {
 const { changedFiles } = await load();
 const items=[
  {kind:'tool',input:{changes:[{path:'/app/a.js',kind:{type:'add'}},{path:'/app/b.js',kind:'update'}]}},
  {kind:'tool',input:{changes:[{path:'/app/a.js',kind:{type:'delete'}}]}},
 ];
 assert.deepEqual(changedFiles(items).map(f=>[f.path,f.deleted]),[['/app/a.js',true],['/app/b.js',false]]);
 items.push({kind:'tool',input:{changes:[{path:'/app/a.js',kind:'add'}]}});
 assert.equal(changedFiles(items)[0].deleted,false);
});
test('conversation files ignore failed changes and follow renames', async () => {
 const {changedFiles}=await load();
 const items=[
  {status:'failed',input:{changes:[{path:'present.js',kind:'delete'}]},result:{isError:true}},
  {status:'inProgress',input:{changes:[{path:'pending.js',kind:'add'}]}},
  {status:'completed',input:{changes:[{path:'old.js',kind:{type:'update',move_path:'new.js'}}]}},
 ];
 assert.deepEqual(changedFiles(items),[{path:'new.js',deleted:false}]);
});

test('approval buttons only offer decisions allowed by the daemon, including exact amendments', async () => {
 const {approvalChoices}=await load();
 const method='item/commandExecution/requestApproval';
 assert.deepEqual(approvalChoices({method,params:{availableDecisions:['decline','cancel']}}).map(c=>c.result.decision),['decline','cancel']);
 const decision={acceptWithExecpolicyAmendment:{execpolicy_amendment:['npm','test']}};
 assert.deepEqual(approvalChoices({method,params:{proposedExecpolicyAmendment:['npm','test'],availableDecisions:[decision,'decline']}}).map(c=>c.result.decision),['decline',decision]);
});

test('optional MCP fields remain absent until selected, while false and zero are preserved', async () => {
 const {formContent}=await load();
 const fields=new Map([
  ['empty',{field:{type:'boolean'},input:{value:''}}],
  ['disabled',{field:{type:'boolean'},input:{value:'false'}}],
  ['count',{field:{type:'integer'},input:{value:'0'}}],
 ]);
 assert.deepEqual(formContent(fields),{disabled:false,count:0});
});
