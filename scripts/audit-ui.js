async (page) => {
 const target = new URL(page.url());
 if (target.hostname !== '127.0.0.1' || target.pathname !== '/audit') throw Error('Run only on the isolated local audit page');
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(async()=>{
  localStorage.clear(); sessionStorage.clear();
  const root=document.getElementById('app');
  window.audit={root,calls:[],uploads:[],cleanup:null,socket:null,snapshot:null};
  class TestSocket {
   static OPEN=1; static CONNECTING=0;
   constructor(){this.readyState=1;audit.socket=this;queueMicrotask(()=>this.onopen?.());}
   close(){this.readyState=3;} send(){}
  }
  window.WebSocket=TestSocket;
  const response=(data={},status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
  audit.response=response;
  audit.fetch=async(url,options={})=>{
   if(url==='/api/codex/threads')return response({data:[]});
   if(url==='/api/favorites'||url==='/api/sessions'||url==='/api/quick'||url==='/api/recent-cwds'||url.endsWith('/files/recent'))return response([]);
   if(url.endsWith('/others'))return response({others:[]});
   return response({});
  };
  window.fetch=async(url,options={})=>{audit.calls.push({url,method:options.method,body:typeof options.body==='string'?JSON.parse(options.body):options.body});return audit.fetch(String(url),options);};
  audit.reset=()=>{audit.cleanup?.();audit.cleanup=null;root.replaceChildren();audit.calls=[];};
  audit.mountCodex=async(id,requests=[],items=[])=>{
   audit.reset();
   const {renderCodex}=await import('/js/views/codex.js');
   audit.cleanup=renderCodex(root,{id});
   audit.snapshot={type:'snapshot',thread:{id,cwd:'/tmp/test-project',name:'Тест',status:{type:'idle'}},items,requests,controllable:true};
   audit.emit=()=>audit.socket.onmessage({data:JSON.stringify(audit.snapshot)});
   audit.emit();
  };
 });
 const results=[];
 results.push(await page.evaluate(async()=>{
  await audit.mountCodex('focus',[{id:1,method:'item/tool/requestUserInput',params:{threadId:'focus',questions:[{id:'q',question:'Что сделать?'}]}}]);
  const input=audit.root.querySelector('.codex-requests input');input.value='Не потерять';input.focus();audit.emit();
  if(document.activeElement!==input)throw Error('question focus lost');
  return 'question focus retained';
 }));
 results.push(await page.evaluate(async()=>{
  await audit.mountCodex('decision',[{id:2,method:'item/commandExecution/requestApproval',params:{threadId:'decision',availableDecisions:['decline','cancel']}}]);
  const labels=[...audit.root.querySelectorAll('.permission-options button')].map(b=>b.textContent);
  if(labels.length!==2||labels.some(t=>t.startsWith('Разрешить')))throw Error('invalid approvals shown');
  audit.snapshot.requests=[{id:3,method:'item/fileChange/requestApproval',params:{threadId:'decision',itemId:'change'}}];audit.emit();
  audit.snapshot.items=[{id:'change',kind:'tool',name:'Edit',input:{changes:[{path:'/tmp/a',diff:'new text'}]},result:{text:''}}];audit.emit();
  if(!audit.root.querySelector('.codex-requests .diff-card'))throw Error('late diff missing');
  return 'available decisions and late file diff';
 }));
 results.push(await page.evaluate(async()=>{
  await audit.mountCodex('form',[{id:4,method:'mcpServer/elicitation/request',params:{threadId:'form',mode:'form',requestedSchema:{type:'object',properties:{enabled:{type:'boolean'}}}}}]);
  audit.root.querySelector('.codex-requests form').requestSubmit();
  await new Promise(resolve=>setTimeout(resolve,0));
  const call=audit.calls.find(c=>c.url.endsWith('/answer'));
  if(!call||Object.hasOwn(call.body.result.content,'enabled'))throw Error('empty boolean was submitted');
  return 'optional boolean omitted';
 }));
 results.push(await page.evaluate(async()=>{
  audit.reset();
  let release;
  audit.fetch=async(url)=>url.endsWith('/input')?new Promise(resolve=>release=()=>resolve(audit.response())):audit.response(url.endsWith('/others')?{others:[]}:[]);
  const {renderChat}=await import('/js/views/chat.js');audit.cleanup=renderChat(audit.root,{name:'claude'});
  audit.root.querySelector('textarea').value='one message';
  const button=audit.root.querySelector('[aria-label="Отправить"]');
  button.dispatchEvent(new MouseEvent('click'));button.dispatchEvent(new MouseEvent('click'));
  const calls=audit.calls.filter(c=>c.url.endsWith('/input'));
  if(calls.length!==1)throw Error('duplicate Claude send: '+calls.length);
  release(); await new Promise(resolve=>setTimeout(resolve,0));
  return 'Claude duplicate send prevented';
 }));
 results.push(await page.evaluate(async()=>{
  audit.reset();let release;
  audit.fetch=async(url,options)=>url==='/api/codex/threads'&&options.method==='POST'?new Promise(resolve=>release=()=>resolve(audit.response({thread:{id:'created'}}))):audit.response(url==='/api/codex/threads'?{data:[]}:[]);
  const {renderSessions}=await import('/js/views/sessions.js');audit.cleanup=renderSessions(audit.root);
  [...audit.root.querySelectorAll('button')].find(b=>b.textContent==='+ Новая сессия').click();
  const form=document.querySelector('dialog form'),provider=form.querySelector('select');provider.value='codex';provider.dispatchEvent(new Event('change'));
  form.querySelector('[placeholder="/home/user/projects/…"]').value='/tmp/test';
  form.requestSubmit();form.requestSubmit();
  const calls=audit.calls.filter(c=>c.url==='/api/codex/threads'&&c.method==='POST');
  if(calls.length!==1)throw Error('duplicate Codex creation: '+calls.length);
  release();await new Promise(resolve=>setTimeout(resolve,0));
  return 'duplicate conversation creation prevented';
 }));
 results.push(await page.evaluate(async()=>{
  audit.fetch=async(url)=>url.includes('/upload?')?new Promise(resolve=>audit.uploads.push({url,resolve})):audit.response([]);
  await audit.mountCodex('batch');
  const transfer=new DataTransfer();transfer.items.add(new File(['one'],'one.txt'));transfer.items.add(new File(['two'],'two.txt'));
  const input=audit.root.querySelector('input[type=file]');input.files=transfer.files;input.dispatchEvent(new Event('change'));
  audit.reset();const {renderFiles}=await import('/js/views/files.js');audit.cleanup=renderFiles(audit.root,{codexId:'batch'});
  audit.uploads[0].resolve(audit.response({path:'/tmp/one.txt'}));
  return 'first upload completed after leaving chat';
 }));
 await page.waitForFunction(()=>audit.uploads.length===2,{},{timeout:5000});
 results.push(await page.evaluate(async()=>{
  audit.uploads[1].resolve(audit.response({path:'/tmp/two.txt'}));
  await new Promise(resolve=>setTimeout(resolve,0));
  await audit.mountCodex('batch');
  const names=[...audit.root.querySelectorAll('.attachment')].map(e=>e.textContent);
  if(names.length!==2||!names.some(n=>n.includes('two.txt')))throw Error('upload batch lost on navigation');
  if(document.documentElement.scrollWidth>innerWidth)throw Error('mobile horizontal overflow');
  return 'complete upload batch survives navigation';
 }));
 results.push(await page.evaluate(async()=>{
  audit.reset();audit.fetch=async()=>audit.response({error:'Нужен вход'},401);
  location.hash='#/codex/target/files';
  const {api}=await import('/js/api.js');
  try{await api('GET','/api/me');}catch{}
  const {renderLogin}=await import('/js/views/login.js');audit.fetch=async()=>audit.response({});
  renderLogin(audit.root);audit.root.querySelector('input').value='123456';audit.root.querySelector('form').requestSubmit();
  await new Promise(resolve=>setTimeout(resolve,0));
  if(location.hash!=='#/codex/target/files') await Promise.race([new Promise(resolve=>addEventListener('hashchange',resolve,{once:true})),new Promise((_,reject)=>setTimeout(()=>reject(Error('login timeout')),5000))]);
  if(location.hash!=='#/codex/target/files')throw Error('login destination lost');
  return 'login restores conversation destination';
 }));
 await page.screenshot({path:'/tmp/cm-ui-audit-final.png'});
 return results;
}
