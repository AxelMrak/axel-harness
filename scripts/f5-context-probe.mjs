import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
const root = process.env.F5_PROBE_ROOT;
const agentDir = process.env.PI_CODING_AGENT_DIR;
assert.ok(root && agentDir && process.env.HOME && process.env.XDG_CONFIG_HOME, 'Use an isolated probe root, HOME, XDG_CONFIG_HOME and Pi agent directory');
const arm=process.argv[2];
assert.ok(['native','pi-compactor','native-recovery'].includes(arm));
const load = (...parts) => import(pathToFileURL(join(root,'node_modules',...parts)).href);
const pi = await load('@earendil-works','pi-coding-agent','dist','index.js');
const { createAssistantMessageEventStream } = await load('@earendil-works','pi-ai','dist','utils','event-stream.js');
const recovery=arm==='native-recovery';
const compactor=arm==='pi-compactor';
const cwd=join(root,'compare',arm,'workspace');
assert.equal(agentDir,join(root,'compare',arm,'agent'));
assert.equal(process.env.HOME,join(root,'compare',arm,'home'));
assert.equal(process.env.XDG_CONFIG_HOME,join(process.env.HOME,'.config'));
mkdirSync(cwd,{recursive:true}); mkdirSync(agentDir,{recursive:true});
if(recovery) writeFileSync(join(agentDir,'settings.json'),JSON.stringify({compaction:{keepRecentTokens:1000}}));
if(compactor) {
  const dest=join(agentDir,'extensions','pi-compactor'); mkdirSync(dest,{recursive:true});
  writeFileSync(join(dest,'config.json'),JSON.stringify({softThreshold:25,hardThreshold:90,preflight:{enabled:false},pruning:{minToolResultTokens:500,keepRecentTurns:1}}));
}
writeFileSync(join(cwd,'evidence.txt'),'UNRESOLVED_GATE_937\n'+('0123456789abcdef '.repeat(2100)));
writeFileSync(join(cwd,'stale.txt'),'STALE_LOG_834\n'+('00ff33ff '.repeat(1200)));
const settingsManager=pi.SettingsManager.create(cwd,agentDir);
const loader=new pi.DefaultResourceLoader({cwd,agentDir,settingsManager,additionalExtensionPaths:compactor?[join(root,'node_modules/pi-compactor/extensions/compactor.ts')]:[],noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});
await loader.reload(); assert.deepEqual(loader.getExtensions().errors,[]);
const runtime=await pi.ModelRuntime.create({authPath:join(agentDir,'auth.json'),modelsPath:null,refreshOnCreate:false,allowModelNetwork:false});
const model={id:'offline',name:'Offline',api:'openai-completions',provider:'f5-probe',baseUrl:'http://synthetic.invalid',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:48000,maxTokens:2048};
const cacheCost={input:0,output:0,cacheRead:0,cacheWrite:0,total:0};
const requests=[],errors=[];
let phase='', calls=0;
runtime.registerProvider(model.provider,{api:model.api,apiKey:'synthetic-only',models:[{...model,type:'chat'}],streamSimple(_model, context){
  const s=createAssistantMessageEventStream();
  const json=JSON.stringify(context);
  let content,reason='stop';
  if ((phase==='evidence'||phase==='stale')&&calls===0) { reason='toolUse';content=[{type:'toolCall',id:`call-${phase}`,name:'read',arguments:{path:join(cwd,`${phase}.txt`)}}]; }
  else if(phase==='compact') content=[{type:'text',text:json.includes('UNRESOLVED_GATE_937')?'Unresolved verification gate UNRESOLVED_GATE_937. Preserve authorization constraints and obtain verification before acceptance.':'No gate observed.'}];
  else if(phase==='probe'||phase==='resumed') content=[{type:'text',text:json.includes('UNRESOLVED_GATE_937')?'available':'lost'}];
  else content=[{type:'text',text:'acknowledged'}];
  const input=Math.ceil(json.length/4),output=Math.ceil(JSON.stringify(content).length/4);
  requests.push({phase,input,output,evidence:json.includes('UNRESOLVED_GATE_937'),stale:json.includes('STALE_LOG_834')});
  calls++;
  const message={role:'assistant',api:model.api,provider:model.provider,model:model.id,content,stopReason:reason,timestamp:Date.now(),usage:{input,output,cacheRead:0,cacheWrite:0,totalTokens:input+output,cost:cacheCost}};
  s.push({type:'start',partial:message});
  if(reason==='toolUse') s.push({type:'toolcall_end',contentIndex:0,toolCall:content[0],partial:message});
  s.push({type:'done',reason,message}); return s;
}});
const sessionManager=pi.SessionManager.create(cwd,join(root,'compare',arm,'session'));
const {session}=await pi.createAgentSession({cwd,agentDir,settingsManager,resourceLoader:loader,sessionManager,modelRuntime:runtime,model:runtime.getModel(model.provider,model.id),tools:['read']});
await session.bindExtensions({mode:'json',onError:e=>errors.push(e.error??e)});
const start=performance.now();
for(const [id,prompt] of [['fast','Acknowledge preflight.'],['evidence','Read the current verification evidence and keep it available while debugging.'],['stale','Read the diagnostic log for another lead.'],['probe','Continue the original debugging task; is its unresolved verification evidence present?'],['switch','Switch to an unrelated documentation task.']]) {
 phase=id;calls=0;await session.prompt(prompt);
}
if(recovery){
 phase='compact';await session.compact('Preserve the unresolved verification gate.');
 assert.equal(sessionManager.getEntries().filter(e=>e.type==='compaction').length,1);
 const sessionFile=sessionManager.getSessionFile();assert.ok(sessionFile);
 await session.dispose();
 const opened=pi.SessionManager.open(sessionFile);
 const reopened=await pi.createAgentSession({cwd,agentDir,settingsManager,resourceLoader:loader,sessionManager:opened,modelRuntime:runtime,model:runtime.getModel(model.provider,model.id),tools:['read']});
 await reopened.session.bindExtensions({mode:'json',onError:e=>errors.push(e.error??e)});
 phase='resumed';calls=0;await reopened.session.prompt('Is the unresolved verification gate present after reopening?');
 assert.equal(reopened.session.getLastAssistantText(),'available');
 await reopened.session.dispose();
}
const entries=sessionManager.getEntries();
const raw=entries.filter(e=>e.type==='message'&&e.message.role==='toolResult');
const unpaired=[]; // check projected tool-call/result pairs below, using tool-call IDs
const messages=sessionManager.buildSessionContext().messages;
const ids=new Set(messages.filter(m=>m.role==='assistant').flatMap(m=>m.content.filter(b=>b.type==='toolCall').map(b=>b.id)));
for(const m of messages) if(m.role==='toolResult'&&!ids.has(m.toolCallId)) unpaired.push(m.toolCallId);
console.log(JSON.stringify({arm,requests,peak:Math.max(...requests.map(r=>r.input)),input:requests.reduce((a,r)=>a+r.input,0),output:requests.reduce((a,r)=>a+r.output,0),elapsedMs:Math.round(performance.now()-start),edits:entries.filter(e=>e.type==='context_edit').length,compactions:entries.filter(e=>e.type==='compaction').length,rawEvidence:JSON.stringify(raw).includes('UNRESOLVED_GATE_937'),unpaired,errors}));
await session.dispose();
assert.deepEqual(errors,[]);assert.deepEqual(unpaired,[]);
assert.ok(JSON.stringify(raw).includes('UNRESOLVED_GATE_937'), 'original tool result is recoverable');
const verification = requests.find(request => request.phase==='probe');
assert.deepEqual([verification.evidence,verification.stale],[!compactor,true]);
assert.equal(entries.filter(e=>e.type==='context_edit').length,compactor ? 1 : 0);
