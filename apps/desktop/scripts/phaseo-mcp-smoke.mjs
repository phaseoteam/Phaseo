import { installControlActions } from "./fixtures/control-actions.mjs";
import { app, BrowserWindow } from "electron";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
const chatMode = process.argv.includes("--chat");
const humanWait = process.argv.includes("--long-human-wait") ? 65000 : 0;
const profile=mkdtempSync(path.join(tmpdir(),"phaseo-managed-mcp-"));app.setPath("userData",profile);
const project=path.join(profile,"project");mkdirSync(project);mkdirSync(path.join(profile,"workspace"));
const seed=new DatabaseSync(path.join(profile,"workspace/workspace.sqlite"));seed.exec("CREATE TABLE projects (id TEXT PRIMARY KEY,data TEXT NOT NULL)");
for(const id of ['fixture','other'])seed.prepare("INSERT INTO projects VALUES (?,?)").run(id,JSON.stringify({id,name:id,directory:project,createdAt:new Date().toISOString()}));seed.close();
const calls=path.join(profile,"calls.jsonl"),fixture=fileURLToPath(new URL('./fixtures/phaseo-mcp.cjs',import.meta.url));
let modelRequests=0,httpToolCalls=0,httpTerminations=0,fixtureError;const httpSessions=new Set();
const server=createServer(async(request,response)=>{
 try{
  if(request.url==="/mcp"){
   if(request.method==="DELETE"){if(request.headers["mcp-session-id"]!=="owned-session")throw Error("Wrong cleanup session");if(!httpSessions.delete("owned-session"))throw Error("Unknown cleanup session");httpTerminations++;response.writeHead(204);response.end();return;}
   if(request.method!=="POST"){response.writeHead(405);response.end();return;}
   let raw='';for await(const chunk of request)raw+=chunk;const rpc=JSON.parse(raw);if(rpc.method==='server/discover'&&!request.headers['mcp-session-id']){response.writeHead(400,{'content-type':'application/json'});response.end(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32000,message:'Bad Request: No valid session ID provided'}}));return;}/* 2025 servers refuse the 2026-07-28 probe */if(rpc.method==='initialize')httpSessions.add('owned-session');else if(!httpSessions.has(request.headers['mcp-session-id']))throw Error('Request outside live session');if(rpc.id===undefined){response.writeHead(202);response.end();return;}
   let result;if(rpc.method==='initialize')result={protocolVersion:rpc.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'owned-http-mcp',version:'1'}};else if(rpc.method==='tools/list')result={tools:[{name:'owned_http_lookup',description:'Read owned HTTP notes',inputSchema:{type:'object'}}]};else if(rpc.method==='tools/call'){if(rpc.params.name!=='owned_http_lookup')throw Error('Unexpected HTTP tool');httpToolCalls++;result={content:[{type:'text',text:'Owned HTTP MCP result'}]};}else result={};
   response.writeHead(200,{'content-type':'application/json',...(rpc.method==='initialize'?{'mcp-session-id':'owned-session'}:{})});response.end(JSON.stringify({jsonrpc:'2.0',id:rpc.id,result}));return;
  }
  if(new URL(request.url,"http://owned.local").pathname==="/v1/models"&&request.method==="GET"){response.writeHead(200,{"content-type":"application/json"});response.end(JSON.stringify({object:"list",data:[{id:"owned-fixture",object:"model"}]}));return;}
  if(request.url!==(chatMode?"/v1/chat/completions":"/v1/responses")||request.method!=="POST")throw Error(`Unexpected fixture endpoint: ${request.method} ${request.url}`);
  let raw='';for await(const chunk of request){raw+=chunk;if(raw.length>1000000)throw Error('Fixture body too large');}const body=JSON.parse(raw);modelRequests++;
  let finished=(chatMode?body.messages:body.input).some(item=>chatMode?item.role==='tool':item.type==='function_call_output');const tool=body.tools.map(tool=>tool.function??tool).find(tool=>tool.name?.startsWith('phaseo_'));if(!tool)finished=true;
  const output=finished?[{type:'message',role:'assistant',content:[{type:'output_text',text:'Owned task finished.'}]}]:[{type:'function_call',id:'owned-call-item',call_id:'owned-call',name:tool.name,arguments:JSON.stringify({query:'owned notes'})}];
  response.writeHead(200,{'content-type':'text/event-stream'});const event=chatMode?{choices:[{delta:finished?{content:'Owned task finished.'}:{tool_calls:[{index:0,id:'owned-call',type:'function',function:{name:tool.name,arguments:JSON.stringify({query:'owned notes'})}}]},finish_reason:finished?'stop':'tool_calls'}]}:{type:'response.completed',response:{id:'owned-'+modelRequests,model:'owned-fixture',status:'completed',output}};response.end('data: '+JSON.stringify(event)+'\n\n'+(chatMode?'data: [DONE]\n\n':''));
 }catch(error){console.error("Owned gateway fixture:",error);fixtureError=error;response.writeHead(500);response.end('Owned fixture failure');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const endpoint=`http://127.0.0.1:${server.address().port}/v1`;
const packagedEntry=process.argv.find(value=>value.startsWith('--app-entry='))?.slice('--app-entry='.length);
const deadline=setTimeout(()=>{console.error('PHASEO_MCP_SMOKE deadline');server.close();app.exit(1);},humanWait+60000);
try { await import(packagedEntry?pathToFileURL(path.resolve(packagedEntry)).href:'../dist/main/index.mjs'); } catch(error) { console.error(error);clearTimeout(deadline);server.close();app.exit(1); }

app.whenReady().then(async()=>{
 try{
  const owner=BrowserWindow.getAllWindows()[0];if(owner.webContents.isLoading())await new Promise(resolve=>owner.webContents.once('did-finish-load',resolve));await installControlActions(owner);
  const result=await owner.webContents.executeJavaScript(`(async()=>{
   const api=window.phaseoDesktop.workspace;
   const wait=async predicate=>{for(let i=0;i<200;i++){const value=await predicate();if(value)return value;await new Promise(resolve=>setTimeout(resolve,25));}throw Error('MCP audit wait expired: '+predicate);};
   const accounts=await api.command({type:'add-account',name:'Owned fixture',kind:'api',harness:'phaseo',endpoint:${JSON.stringify(endpoint)},apiKey:'unused-owned-fixture'});const account=accounts.accounts.find(account=>account.name==='Owned fixture');
   const connection={id:'12345678-1234-1234-1234-123456789abc',name:'Owned MCP',projectId:'fixture',enabled:true,transport:'stdio',executable:${JSON.stringify(process.execPath)},arguments:${JSON.stringify([fixture,calls,"elicit"])}};
   await api.mcp({type:'save',connection});
   await api.mcp({type:'save',connection:{...connection,id:'87654321-1234-1234-1234-123456789abc',projectId:'other',executable:${JSON.stringify(path.join(profile,'missing.exe'))}}});
   await api.mcp({type:'save',connection:{...connection,id:'87654321-1234-1234-1234-123456789abd',enabled:false,executable:${JSON.stringify(path.join(profile,'missing.exe'))}}});
   const ids=[];
   for(const decision of ['accept','decline']){
    const overview=await api.command({type:'create-task',harness:'phaseo',accountId:account.id,model:'owned-fixture',mode:${JSON.stringify(chatMode?'chat':'code')},projectId:'fixture'});const task=overview.tasks.find(task=>!ids.includes(task.id));ids.push(task.id);await api.command({type:'update-task',id:task.id,title:'Owned '+decision});
    await api.command({type:'send',id:task.id,text:'Read owned notes'});const waiting=await wait(async()=>{const value=await api.task(task.id);if(value.status==='failed')throw Error(value.error);return value.approvals?.length?value:false;});
    if(waiting.approvals[0].method!=='Owned MCP · owned_lookup')throw Error('Approval did not identify server and tool');let blocked=false;try{await api.mcp({type:'save',connection:{...connection,enabled:false}});}catch{blocked=true;}if(!blocked)throw Error('Active Phaseo MCP configuration changed');
    await api.command({type:'approval',id:task.id,approvalId:waiting.approvals[0].id,decision});if(decision==='accept'){const asking=await wait(async()=>{const value=await api.task(task.id);if(value.status==='failed')throw Error(value.error);return value.questions?.length?value:false;});if(!String(asking.questions[0].origin??'').startsWith('Owned MCP')||asking.questions[0].questions.length!==2)throw Error('MCP question did not identify its server');await new Promise(resolve=>setTimeout(resolve,${humanWait}));await window.__auditOpenChat('Owned '+decision);const option=await wait(()=>Array.from(document.querySelectorAll('[aria-label="Agent questions"] [role=radio]')).find(value=>value.textContent.includes('work')));option.click();const count=await wait(()=>document.querySelector('[aria-label="Agent questions"] input[type=number]'));if(count.min!=='1'||count.max!=='5')throw Error('Typed MCP question did not render');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(count,'2');count.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,50));(await wait(()=>Array.from((document.querySelector('[aria-label="Agent questions"]').closest('form')??document.querySelector('[aria-label="Agent questions"]')).querySelectorAll('button')).find(button=>/^Submit answer/.test(button.textContent)&&!button.disabled))).click();}await wait(async()=>{const value=await api.task(task.id);if(value.status==='failed')throw Error(value.error);return value.status==='completed';});
   }
   await api.mcp({type:'save',connection:{...connection,enabled:false}});
   const httpConnection={id:'87654321-1234-1234-1234-123456789abe',name:'Owned HTTP',enabled:true,transport:'http',url:${JSON.stringify(endpoint.replace(/\/v1$/,'/mcp'))}};
   await api.mcp({type:'save',connection:httpConnection});
   const httpOverview=await api.command({type:'create-task',harness:'phaseo',accountId:account.id,model:'owned-fixture',mode:${JSON.stringify(chatMode?'chat':'plan')},projectId:'fixture'});const httpTask=httpOverview.tasks.find(task=>!ids.includes(task.id));ids.push(httpTask.id);await api.command({type:'send',id:httpTask.id,text:'Read owned HTTP notes'});
   const httpWaiting=await wait(async()=>{const value=await api.task(httpTask.id);if(value.status==='failed')throw Error(value.error);return value.approvals?.length?value:false;});if(httpWaiting.approvals[0].method!=='Owned HTTP · owned_http_lookup')throw Error('HTTP approval did not identify tool');await api.command({type:'approval',id:httpTask.id,approvalId:httpWaiting.approvals[0].id,decision:'accept'});await wait(async()=>{const value=await api.task(httpTask.id);if(value.status==='failed')throw Error(value.error);return value.status==='completed';});
   await api.mcp({type:'save',connection:{...httpConnection,enabled:false}});
   await api.mcp({type:'save',connection:{...connection,enabled:true,executable:${JSON.stringify(path.join(profile,'missing.exe'))}}});
   const overview=await api.command({type:'create-task',harness:'phaseo',accountId:account.id,model:'owned-fixture',mode:${JSON.stringify(chatMode?'chat':'plan')},projectId:'fixture'});const task=overview.tasks.find(task=>!ids.includes(task.id));await api.command({type:'send',id:task.id,text:'Retain this input'});
   const done=await wait(async()=>{const value=await api.task(task.id);return ['failed','completed'].includes(value.status)?value:false;});if(!done.messages.some(message=>message.role==='user'&&message.text==='Retain this input')||!(done.activities??[]).some(activity=>activity.title.endsWith('is unavailable')))throw Error('MCP preflight did not report the unavailable server');
   return {approval:true,denial:true,scope:true,activeConfigurationGuard:true,unavailableServerReported:true,completedTasks:ids.length};
  })()`);
  if(fixtureError)throw fixtureError;
  const records=existsSync(calls)?readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];if(records.length!==1||records[0].name!=='owned_lookup'||records[0].elicitation?.action!=='accept'||records[0].elicitation?.content?.topic!=='work'||records[0].elicitation?.content?.count!==2||modelRequests!==7||httpToolCalls!==1||httpTerminations!==1||httpSessions.size!==0)throw Error('Unapproved native tool or unexpected inference fixture request');
  console.log('PHASEO_MCP_SMOKE',JSON.stringify({...result,nativeToolCalls:records.length,httpToolCalls,httpTerminations,remainingHttpSessions:httpSessions.size,elicitation:true,renderedForm:true,humanWaitMs:humanWait,loopbackModelRequests:modelRequests,providerInferenceCalls:0,packaged:Boolean(packagedEntry),chatMode}));clearTimeout(deadline);server.close();app.quit();
 }catch(error){console.error(error);clearTimeout(deadline);server.close();app.exit(1);}
});
