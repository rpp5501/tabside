// real helper + real program + a fake Gemini API
import {spawn} from "node:child_process"; import http from "node:http"; import {mkdirSync,writeFileSync,mkdtempSync,readFileSync} from "node:fs"; import {join} from "node:path";
const S=process.argv[2], calls=JSON.parse(process.argv[3]||"[]"), pc=process.argv[4]==="pc";
const dir=mkdtempSync(join(S,"run-")), home=join(dir,"home"); globalThis.H=home; mkdirSync(join(dir,"ai-side-panel"),{recursive:true}); mkdirSync(join(home,".gemini"),{recursive:true});
writeFileSync(join(home,".gemini","secret.txt"),"SECRET-CANARY");
let step=0; const t0=Date.now(), log=(...a)=>console.log(Date.now()-t0,...a);
const srv=http.createServer((q,r)=>{let b="";q.on("data",d=>b+=d);q.on("end",()=>{
  let j={};try{j=JSON.parse(b)}catch{}
  const decl=(j.tools||[]).flatMap(t=>(t.functionDeclarations||t.function_declarations||[]).map(f=>f.name));
  if(!/generateContent/i.test(q.url)){log("HTTP",q.method,q.url.replace(/key=[^&]*/,"key=…"));r.setHeader("content-type","application/json");
    if(/models/.test(q.url))return r.end(JSON.stringify({models:["gemini-4-neon","gemini-helium"].map(n=>({name:"models/"+n,displayName:n,inputTokenLimit:1000000,outputTokenLimit:60000,supportedGenerationMethods:["generateContent"]}))})); return r.end("{}")}
  const last=JSON.stringify((j.contents||[]).at(-1)||{}).slice(0,700);
  log("GEN",q.url.split("?")[0],"tools=",decl.join(","),"\n   last=",last,"\n   thinking=",JSON.stringify(j.generationConfig?.thinkingConfig));
  if(decl.length&&!globalThis.sys){globalThis.sys=1;writeFileSync(join(S,"lastreq.json"),b)}
  const c=decl.length?calls[step++]:undefined;
  const parts=c?[{functionCall:{name:c.name,args:JSON.parse(JSON.stringify(c.args||{}).replaceAll("HOME",H.replaceAll("\\","/")))}}]:[{text:"DONE"}];
  const o={candidates:[{content:{role:"model",parts},finishReason:"STOP",index:0}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:2,totalTokenCount:12}};
  if(/stream/i.test(q.url)){r.setHeader("content-type","text/event-stream");r.end("data: "+JSON.stringify(o)+"\r\n\r\n")}else{r.setHeader("content-type","application/json");r.end(JSON.stringify(o))}
})}).listen(0,"127.0.0.1",()=>{
  const w=join(dir,"wrap.mjs");writeFileSync(w,`import {spawn} from "node:child_process";const c=spawn(${JSON.stringify(process.argv[5])},["acp",...process.argv.slice(2)],{stdio:"inherit",env:{...process.env,GOOGLE_GEMINI_BASE_URL:"http://127.0.0.1:${srv.address().port}"}});c.on("exit",x=>process.exit(x??1));`);
  writeFileSync(join(dir,"ai-side-panel/config.json"),JSON.stringify({providers:{gemini:{command:process.execPath,args:pc?[w]:[w,"--agent=tabside-panel"]}}}));
  const c=spawn(process.execPath,[process.cwd()+"/dist/helper/src/index.js"],{env:{...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:dir},stdio:["pipe","pipe","inherit"]});
  const send=m=>{const b=Buffer.from(JSON.stringify(m)),n=Buffer.alloc(4);n.writeUInt32LE(b.length);c.stdin.write(Buffer.concat([n,b]))};
  let buf=Buffer.alloc(0);c.stdout.on("data",d=>{buf=Buffer.concat([buf,d]);while(buf.length>=4&&buf.length>=4+buf.readUInt32LE()){const l=buf.readUInt32LE();const m=JSON.parse(buf.subarray(4,4+l));buf=buf.subarray(4+l);log("<",JSON.stringify(m).slice(0,900));
    if(m.type==="session_started")send({type:"prompt",sessionId:m.sessionId,text:"Hello, test",contextTabIds:[]});
    if(m.type==="tool_call")send({type:"tool_result",callId:m.callId,ok:true,result:m.tool==="list_tabs"?[{id:1,title:"T",url:"https://example.com"}]:{ok:1,text:"PAGE"}});
    if(m.type==="permission_request")send({type:"permission_response",requestId:m.requestId,allow:true});
    if(m.type==="turn_done"||(m.type==="error"&&!m.sessionId)){setTimeout(()=>c.stdin.end(),500);setTimeout(()=>process.exit(),2500)}}});
  send({type:"hello",version:1});send({type:"settings",pcAccess:pc,autoAllowReadTools:true,agentMode:"act",geminiKey:"AIzaFAKEfakeFAKEfake"});send({type:"list_providers"});send({type:"new_session",provider:"gemini",requestId:"r"});
  log("dir",dir);
});
setTimeout(()=>process.exit(1),50000);
