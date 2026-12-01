// Static-only test page. audit-ui.js mocks fetch/WebSocket; no live sessions are opened.
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../public');
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/__shutdown'){res.end('bye');server.close(()=>process.exit(0));return;}
 if(url.pathname==='/'||url.pathname==='/audit'){
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="app"></div><div id="toast" hidden></div>');return;
 }
 const file=path.resolve(root,'.'+url.pathname);
 if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}
 fs.readFile(file,(error,data)=>{
  if(error){res.writeHead(404);res.end();return;}
  res.setHeader('content-type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/octet-stream');res.end(data);
 });
});
server.listen(18881,'127.0.0.1',()=>console.log('UI_AUDIT_READY 18881'));
