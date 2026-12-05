const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const CHROME='C:/Program Files/Google/Chrome/Application/chrome.exe';
const positional=process.argv.slice(2).filter(x=>!x.startsWith('--'));
const URL_=positional[0]||'http://127.0.0.1:8326/#/course-resources';
const cookieArg=process.argv.slice(2).find(x=>x.startsWith('--cookie='));
const TOKEN=cookieArg?cookieArg.replace('--cookie=','').split('=').slice(1).join('='):'';
if(!TOKEN){console.error('FATAL: 缺少 --cookie=pbl_session=xxx（不带会停在登录页）');process.exit(1);}
const OUT='D:/Program/Ai-Test/frontend-src/_shots-live/export-full.png';
const PORT=9488; const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'shf-'));
  const proc=spawn(CHROME,['--headless=new','--disable-gpu','--no-first-run','--force-device-scale-factor=1','--remote-debugging-port='+PORT,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  for(let i=0;i<80;i++){try{const r=await fetch('http://127.0.0.1:'+PORT+'/json/version');if(r.ok)break;}catch{}await sleep(250);}
  const t=await(await fetch('http://127.0.0.1:'+PORT+'/json/new?about:blank',{method:'PUT'})).json();
  const ws=new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.addEventListener('open',res,{once:true});ws.addEventListener('error',rej,{once:true});});
  let id=0;const pend=new Map();
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){const{resolve,reject}=pend.get(m.id);pend.delete(m.id);m.error?reject(new Error(JSON.stringify(m.error))):resolve(m.result);}});
  const send=(method,params)=>new Promise((resolve,reject)=>{const i=++id;pend.set(i,{resolve,reject});ws.send(JSON.stringify({id:i,method,params:params||{}}));});
  const evalJs=async(expr)=>{const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||'eval');return r.result.value;};
  await Promise.all([send('Page.enable'),send('Runtime.enable')]);
  const [name,...rest]=('pbl_session='+TOKEN).split('=');
  await send('Network.setCookie',{name,value:rest.join('='),domain:'127.0.0.1',path:'/'});
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1100,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:URL_});
  await sleep(9000);
  // 先截一张「未开弹窗」的全页，让用户看到按钮在哪
  let d=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  fs.writeFileSync('D:/Program/Ai-Test/frontend-src/_shots-live/export-page.png',Buffer.from(d.data,'base64'));
  // 再开弹窗截一张
  await evalJs(`document.querySelector('#exportDataBtn').click()`);
  await sleep(1200);
  d=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  fs.writeFileSync(OUT,Buffer.from(d.data,'base64'));
  console.log('saved both');
  ws.close();proc.kill();process.exit(0);
})().catch(e=>{console.error('FATAL',e.message);process.exit(1);});
