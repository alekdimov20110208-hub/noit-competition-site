// SPDX-License-Identifier: GPL-3.0-only
// Node + the pinned local Chromium installation. No tracing, request dumps or remote navigation.
import {Buffer} from "node:buffer";
import {createRequire} from "node:module";
import {createHash,randomUUID} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync,realpathSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";

const root=resolve(process.env.NOIT04C_ROOT??"");
const stage=process.env.NOIT04C_STAGE;
const report=process.env.NOIT04C_REPORT;
const sha=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const event=id(1);
const utc=(hour,minute=0)=>new Date(Date.UTC(2027,1,13,hour,minute)).toISOString();
const day=utc(6);
const session=(i)=>({
 id:id(60+i),title:["Jo basics","Movement","Balance"][Math.floor(i/2)],
 practiceType:i<2?"jo":"tai-jutsu",room:i%2?"Dojo B":"Dojo A",instructor:"Demo "+(1+i%2),
 startAt:utc(7+Math.floor(i/2)*2),endAt:utc(8+Math.floor(i/2)*2),
});
const rows=Array.from({length:6},(_,i)=>session(i));
const own={state:"ACTIVE",revision:1,change:"FIRST_PUBLICATION",publishedAt:day,checkedAt:utc(7,15),
 timeZone:"Europe/Sofia",currentId:id(60),nextId:id(62),sessions:[rows[0],rows[2],rows[4]]};
const none={state:"NONE",epoch:0,revision:0};
const active={state:"ACTIVE",epoch:1,revision:1,versionId:id(80),changedAt:day};
const marker="synthetic-"+randomUUID();
const privatePattern=/Private synthetic|@example\.invalid|__Host-bg_portal=|[A-Za-z0-9_-]{80}\.[0-9a-f]{64}/i;
const assertSafe=s=>assert.ok(!s.includes(marker)&&!privatePattern.test(s));
const until=async fn=>{for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,60));}throw Error("condition");};
let step="setup";
const mark=(s,details={})=>{step=s;console.log(JSON.stringify({step:s,...details}));};
const visible=async(l)=>l.first().waitFor({state:"visible"});
const panel=p=>p.locator(".pub-panel");
const find=(p,s)=>panel(p).getByText(s,{exact:false}).first();
const button=(p,name)=>panel(p).getByRole("button",{name,exact:true});
const click=async(p,name)=>button(p,name).click();
const management=e=>"/events/"+e+"/participant-management";
const registration=e=>"/register/"+e;

function synthetic(){
 const club=id(4),block=id(5);
 const groups=[0,1].map(n=>({id:id(10+n),label:"Group "+(n?"B":"A"),clubId:club}));
 const clubs=[{id:club,label:"Dojo"}];
 const config={eventId:event,eventName:"BudoGraph Open",startDate:"2027-02-13",endDate:"2027-02-13",timeZone:"Europe/Sofia",place:null,
  disciplineLabel:"Aikido",clubs,noticeText:"Demo",availability:"OPEN",canStart:true,configVersion:1,noticeVersion:1,
  block:{id:block,label:"A + B",startAt:utc(6),endAt:utc(16)},fieldPolicy:{contactEmail:false,experienceText:false,preferredGroupId:true,personalEquipment:false},
  groups:groups.map(g=>({groupId:g.id,publicName:g.label,description:null,eligibilityText:null,clubId:club}))};
 const access={requestId:id(9),requestVersion:5,workflow:"CLOSED",latestRevision:2,acceptedRevision:2,participationVersion:3,participationStatus:"ACTIVE",pendingRevision:null,sessionVersion:1,codeVersion:1,accessState:"ACTIVE",expiresAt:new Date(Date.now()+3600000).toISOString(),absoluteExpiresAt:new Date(Date.now()+7200000).toISOString(),lastDecision:"ACCEPTED"};
 const list=Array.from({length:16},(_,i)=>({id:id(100+i),name:"Test "+i,clubId:club,groupId:groups[+(i>=8)].id,acceptedGroupId:groups[+(i>=8)].id,acceptedRevision:1,version:3,revision:1,workflow:"CLOSED",pendingKind:null,participationStatus:"ACTIVE",reasons:[],duplicateCount:0,submittedAt:null}));
 const queue={eventId:event,clubs,groups,attendanceMode:"DERIVED",rows:list,total:16,start:0,nextCursor:null,limit:25,matching:null,filter:{},overview:{pending:0,reviewed:0,declined:0,attention:0,drafts:0,expired:0,retained:16,retainedLimit:200}};
 const s={head:none,stateError:0,schedule:own,error:0,mode:"normal",access,reads:0,posts:0,lookups:0,version:1,
  status:null,conflict:false,bad:false,delay:null,previewError:0,stateReads:0,selfFailure:0};
 s.handle=async(r,path)=>{
  const req=r.request(),url=new URL(req.url());
  const reply=(json,status=200)=>r.fulfill({status,json,headers:{"cache-control":"private, no-store","retry-after":"4"}});
  const fail=status=>reply({code:status===409?"STALE_SOURCE":"UNAVAILABLE"},status);
  if(req.method()==="POST"){
   assert.equal(req.headers()["x-budograph-portal"],"1");assert.equal(req.headers()["content-type"],"application/json");
  }
  switch(path){
   case "":return reply(config);
   case "/self":{
    const value=s.access;
    if(s.lateSelf){const pending=s.lateSelf;s.lateSelf=null;await pending;return reply(value).catch(()=>{});}
    return s.selfFailure?fail(s.selfFailure):value?reply(value):fail(401);
   }
   case "/access/logout":s.access=null;return reply({loggedOut:true});
   case "/admin/requests":return s.rosterError?fail(s.rosterError):reply(queue);
   case "/admin/lifecycle-state":return reply({state:s.conflict?"CONFLICTED":"VALID",programRevision:7,attendanceEpoch:2,active:16,counts:groups.map(g=>({groupId:g.id,count:8})),blockers:[],publicationHolds:[]});
   case "/admin/publication-state":{
    s.stateReads++;
    const value={head:s.head,status:s.status??s.head.state};
    if(s.lateState){const pending=s.lateState;s.lateState=null;await pending;return reply(value);}
    return s.stateError?fail(s.stateError):reply(value);
   }
   case "/admin/publication-previews":
    assert.deepEqual(req.postDataJSON(),{});
    if(s.previewError)return fail(s.previewError);
    return reply({token:marker,expiresAt:new Date(Date.now()+300000).toISOString(),head:s.head,nextRevision:s.head.revision+1,
     nativeValidation:"VALID",actualAttendance:"NOT_EVALUATED",programRevision:7,attendanceEpoch:2,contentDigest:"a".repeat(64),sourceDigest:"b".repeat(64),
     timeZone:"Europe/Sofia",participants:16,edges:48,sessions:rows.map(x=>({...x,count:8}))});
   case "/admin/publication-commands":{
    const body=req.postDataJSON();s.posts++;
    const {operationKey,action}=body;
    assert.ok(/^[\da-f-]{36}$/.test(operationKey)&&body.confirmed===true);
    if(action==="PUBLISH")assert.ok(body.token===marker&&Object.keys(body).length===4);
    else assert.deepEqual(body,{operationKey,action:"SUSPEND",confirmed:true,reason:"SAFETY",epoch:s.head.epoch,revision:s.head.revision,versionId:s.head.versionId});
    if(s.mode==="reject")return fail(409);
    s.head=action==="PUBLISH"?{...active,revision:s.head.revision+1,epoch:s.head.epoch+1,versionId:id(80+s.head.revision)}:
     {...s.head,state:"SUSPENDED",epoch:s.head.epoch+1};
    const {state,epoch,revision,versionId}=s.head;
    s.receipt={outcome:"COMMITTED",operationKey,effect:{state,epoch,revision,versionId,action}};
    if(s.mode==="lost")return r.abort("failed");
    if(s.mode==="unknown")return reply({outcome:"UNKNOWN",operationKey},202);
    if(s.mode==="newer")s.head={...s.head,revision:revision+1,epoch:epoch+1,versionId:id(92)};
    return reply(s.receipt);
   }
   case "/self/schedule":{
    assert.ok(!url.search&&!req.postData()&&req.method()==="GET");
    s.reads++;
    if(s.delay){const delay=s.delay;s.delay=null;await delay.promise;return reply(own).catch(()=>{});}
    if(s.error)return fail(s.error);
    return reply(s.schedule);
   }
   default:
    if(s.receipt&&path==="/admin/publication-commands/"+s.receipt.operationKey){
     s.lookups++;assert.equal(req.method(),"GET");
     return s.wait?reply({outcome:"UNKNOWN",operationKey:s.receipt.operationKey},202):reply(s.receipt);
    }
    throw Error("endpoint");
  }
 };
 return s;
}

export async function browserChecks(real=null){
 assert.match(root.replaceAll("\\","/"),/^C:\/NOIT\/budograph-noit-2027\/(?:NOIT-04C\/c|NOIT-04-UX-CLOSEOUT\/x)-[a-f0-9]{12}$/i);
 assert.equal(realpathSync(root),root);assert.match(stage,/^(initial|final[1234])$/);assert.match(report,/^[a-z0-9-]+$/);
 const evidence=join(root,"review"),dir=join(evidence,"screens",report);
 mkdirSync(dir,{recursive:false});
 const read=p=>JSON.parse(readFileSync(join(evidence,p),"utf8"));
 const cap=read("tools/browser.json");
 assert.equal(cap.libraryInventory.length,106);
 for(const file of cap.libraryInventory)assert.equal(sha(join(cap.playwrightRoot,file.path)),file.sha256);
 assert.equal(sha(cap.executablePath),"2d8f2abad1a0f2998aaf861967c374d4aad6a104916b8794318760ed35db772f");
 for(const [path,h] of Object.entries(read(stage+"-surface.json")))assert.equal(sha(join(root,stage,path)),h);
 const {chromium}=createRequire(import.meta.url)(cap.playwrightRoot);
 const args=["--disable-background-networking","--disable-sync","--disable-component-update","--disable-quic","--no-proxy-server","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"];
 if(real)args.push("--ignore-certificate-errors-spki-list="+real.pin);
 const browser=await chromium.launch({executablePath:cap.executablePath,headless:true,args});
 const eventId=real?.event??event,origin=real?.origin??"https://127.0.0.1:55609";
 assert.match(origin,/^https:\/\/127\.0\.0\.1:\d+$/);
 const base="/api/events/"+eventId+"/participant-portal";
 const evidenceRows=[],failures=[],traffic={};
 let external=0;
 const screenshot=async(p,label,selector=".pub-panel")=>{
  const loc=p.locator(selector).first();await visible(loc);
  await p.evaluate(()=>document.fonts.ready);
  await p.waitForTimeout(330); // Existing shell margin transition is 160 ms.
  const metrics=await loc.evaluate(el=>({width:innerWidth,scroll:document.documentElement.scrollWidth,
   panel:el.clientWidth,content:el.scrollWidth,height:el.clientHeight,theme:document.documentElement.dataset.theme,language:document.documentElement.lang}));
  if(label.includes("200pct"))assert.equal(metrics.width,640);
  assert.ok(metrics.scroll<=metrics.width+1&&metrics.content<=metrics.panel+1);
  assert.ok(label.includes("-"+metrics.language+"-"+metrics.theme+"-")||label.startsWith(metrics.language+"-"+metrics.theme+"-"));
  assertSafe(await loc.innerText());
  assert.ok(await loc.getAttribute("aria-labelledby"));
  assert.ok(await loc.locator('[role=status]').count()>0);
  const file=label+".png";
  await loc.screenshot({path:join(dir,file),animations:"disabled",timeout:10000});
  evidenceRows.push({file,...metrics,sha256:sha(join(dir,file))});
  mark(label,metrics);
 };
 async function tab(language,theme,width,role="mock"){
  const context=await browser.newContext({locale:language==="bg"?"bg-BG":"en-GB",colorScheme:theme,timezoneId:"America/Los_Angeles",
   serviceWorkers:"block",reducedMotion:"reduce",viewport:{width,height:920}});
  if(real)await context.addCookies([real.cookie(role)]);
  await context.addInitScript(pref=>localStorage.setItem("budograph.preferences.v1",JSON.stringify(pref)),{version:1,language,theme});
  const p=await context.newPage();p.setDefaultTimeout(7500);
  const s=synthetic();
  p.on("pageerror",()=>failures.push("page-exception"));
  p.on("console",m=>{try{assertSafe(m.text());}catch{failures.push("console-privacy");}});
  await context.route("**/*",async r=>{
   const req=r.request(),url=new URL(req.url()),path=url.pathname;
   if(url.origin!==origin){external++;return r.abort();}
   try{
    assertSafe(req.url());
    if(path.startsWith(base)){
     const endpoint=path.slice(base.length);
     if(endpoint.includes("publication-")||endpoint==="/self/schedule"){
      assert.equal(url.search,"");
      assert.ok(req.method()!=="GET"||!req.postData());
      const name=req.method()+" "+endpoint.replace(/commands\/[a-f0-9-]+$/,"commands/:key");
      traffic[name]=(traffic[name]??0)+1;
     }
     if(!real)return await s.handle(r,endpoint);
    }else if(!real){
     if(req.isNavigationRequest())return await r.fulfill({path:join(root,stage,"surface-dist/surface.html"),contentType:"text/html"});
     assert.match(path,/^\/(?:assets|brand)\/[\w.-]+$/);
     return await r.fulfill({path:join(root,stage,"surface-dist",path.slice(1))});
    }
    return await r.continue();
   }catch{failures.push("route-contract");return r.abort().catch(()=>{});}
  });
  return {p,s,context};
 }
 const inspect=async p=>{
  const data=await p.evaluate(()=>({storage:[...Object.entries(sessionStorage),...Object.entries(localStorage)]}));
  const saved=JSON.stringify(data.storage);
  assertSafe(saved);
  assert.ok(!/signed|token|Dojo [AB]|Synthetic zone|Synthetic session|requestId|personId|instructor|assignments|contentDigest/i.test(saved));
  assert.equal(await p.evaluate(async()=>(await indexedDB.databases()).length),0);
  assertSafe(await panel(p).innerText());
 };
 const propose=async(p,count=16)=>{
  await click(p,"Preview publication");
  await visible(p.locator(".pub-review"));
  assert.deepEqual(await p.locator(".pub-stats dd").allTextContents(),[String(count),String(count*3),"6"]);
  assert.equal(await p.locator(".pub-list li").count(),6);
  assert.ok((await panel(p).innerText()).includes("Europe/Sofia"));
  assert.ok(await panel(p).getByRole("button",{name:/^Publish v/}).isDisabled());
  await inspect(p);
 };
 const publish=async(p,n)=>{
  await p.locator(".pub-check input").check();await click(p,"Publish v"+n);
 };
 const suspend=async(p,n)=>{
  await click(p,"Suspend schedules");
  const reason=panel(p).locator(".pub-reason .budo-select__trigger");
  const check=panel(p).locator(".pub-check input"),submit=button(p,"Suspend now v"+n);
  assert.ok(await check.isDisabled()&&await submit.isDisabled());
  await reason.click();
  const options=panel(p).getByRole("listbox",{name:"Reason for suspension"}).getByRole("option");
  assert.deepEqual(await options.allTextContents(),["Choose a reason","Safety","Schedule error","Emergency"]);
  await options.nth(1).click();await check.check();assert.ok(await submit.isEnabled());
  await reason.click();await options.nth(2).click();
  assert.ok(!await check.isChecked()&&await submit.isDisabled());
  await reason.click();await options.first().click();
  assert.ok(await check.isDisabled()&&await submit.isDisabled());
  await reason.focus();await p.keyboard.press("Enter");await visible(options);
  await p.keyboard.press("ArrowDown");await p.keyboard.press("Enter");
  await until(()=>reason.evaluate(el=>document.activeElement===el));
  assert.equal(await reason.innerText(),"Safety");await check.check();await submit.click();
 };
 const hidden=async p=>{assert.equal(await p.locator(".pub-list li").count(),0);assert.ok(!/Dojo A|Synthetic zone/.test(await panel(p).innerText()));};
 const ready=async p=>{await visible(p.locator(".pub-personal .pub-list li"));assert.equal(await p.locator(".pub-list li").count(),3);};
 try{
  mark(real?"LOCAL PG17 + HTTPS API":"MOCK HTTP ONLY",{browser:browser.version()});
  if(!real){
   for(const language of ["en","bg"])for(const theme of ["light","dark"]){
    const {p,context}=await tab(language,theme,1280);
    const bg=language==="bg",tag=language+"-"+theme+"-";
    mark(tag+"F01-F03 F13 F14");
    await p.goto(origin+management(event));
    await visible(find(p,bg?"Няма публикувана":"No schedule published"));
    assert.equal(await p.locator(".roster-row").count(),16);
    assert.ok(!/Loading requests|Зареждане на заявките/.test(await p.locator(".management").innerText()));
    const preview=button(p,bg?"Преглед преди публикуване":"Preview publication");
    await until(()=>preview.isEnabled());
    await preview.focus();await p.keyboard.press("Enter");
    await visible(p.locator(".pub-review"));
    await until(()=>p.locator(".pub-review h3").evaluate(h=>h===document.activeElement));
    await p.keyboard.press("Tab");
    assert.ok(await p.locator(".pub-check input").evaluate(i=>i===document.activeElement));
    assert.deepEqual(await p.locator(".pub-stats dd").allTextContents(),["16","48","6"]);
    assert.equal(await p.locator(".pub-list li").count(),6);
    await inspect(p);
    for(const width of [320,390,768,1280]){
     await p.setViewportSize({width,height:920});await screenshot(p,tag+width+"-preview");
    }
    await p.goto(origin+registration(event));await ready(p);
    assert.ok((await panel(p).innerText()).includes(bg?"Моята програма":"My schedule"));
    assert.ok((await panel(p).innerText()).includes("09:00"));
    assert.ok((await panel(p).innerText()).includes("11:00"));
    assert.ok((await panel(p).innerText()).includes(bg?"Първа публикувана версия":"First published version"));
    assert.ok(!(await panel(p).innerText()).includes("Dojo B"));
    await inspect(p);
    for(const width of [320,390,768,1280]){
     await p.setViewportSize({width,height:920});await screenshot(p,tag+width+"-own");
    }
    if(!bg&&theme==="light"){
     await p.setViewportSize({width:640,height:2000});
     const cdp=await context.newCDPSession(p);
     await cdp.send("Emulation.setDeviceMetricsOverride",{width:640,height:2000,deviceScaleFactor:2,mobile:false});
     await screenshot(p,tag+"1280-200pct-own");
     await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:2});
     assert.equal(await p.evaluate(()=>visualViewport.scale),2);
     mark("F13 200% visual scale, 640 CSS pixels at 2x");
     await cdp.send("Emulation.setPageScaleFactor",{pageScaleFactor:1});
     await p.goto(origin+management(event));await propose(p);
     await cdp.send("Emulation.setDeviceMetricsOverride",{width:640,height:2000,deviceScaleFactor:2,mobile:false});
     await screenshot(p,tag+"1280-200pct-preview");
    }
    await context.close();
   }
   {
    mark("F03 F04 F05 F06 reject, unknown across reload, exact receipt and dropped HTTP response");
    const {p,s,context}=await tab("en","dark",390);
    await p.goto(origin+management(event));await propose(p);
    s.mode="reject";await publish(p,1);await visible(find(p,"The source changed"));
    assert.equal(await p.locator(".pub-review").count(),0);
    await click(p,"Refresh state");await propose(p);
    s.mode="unknown";s.wait=true;
    await publish(p,1);await visible(button(p,"Check receipt"));await inspect(p);
    await screenshot(p,"en-dark-390-unknown");
    const reloadPending=async()=>{
     const before=s.stateReads,posts=s.posts;
     await p.getByRole("button",{name:"Refresh roster",exact:true}).click();
     await until(()=>s.stateReads===before+1);await visible(button(p,"Check receipt"));
     assert.equal(await button(p,"Preview publication").count(),0);
     assert.equal(s.posts,posts);
    };
    s.rosterError=503;
    await p.getByRole("button",{name:"Refresh roster",exact:true}).click();
    await visible(find(p,"temporarily unavailable"));await visible(button(p,"Check receipt"));
    assert.equal(await panel(p).locator(".pub-ok,.pub-check,.pub-review").count(),0);
    assert.equal(s.posts,2);assert.equal(s.lookups,0);s.rosterError=0;
    await reloadPending();
    await p.reload();await visible(button(p,"Check receipt"));
    assert.equal(await button(p,"Preview publication").count(),0);
    await click(p,"Check receipt");await until(()=>s.lookups===1);await visible(button(p,"Check receipt"));
    assert.equal(s.posts,2);s.wait=false;
    await click(p,"Check receipt");await visible(find(p,"Publication receipt"));await visible(button(p,"Suspend schedules"));
    assert.equal(s.posts,2);assert.equal(s.lookups,2);
    s.mode="lost";await suspend(p,1);await visible(button(p,"Check receipt"));await reloadPending();
    await click(p,"Check receipt");await visible(find(p,"Schedules suspended"));
    assert.equal(s.posts,3);assert.equal(s.lookups,3);
    assert.equal(await panel(p).getByRole("button",{name:/Resume/}).count(),0);
    await screenshot(p,"en-dark-390-stopped");
    s.mode="newer";await propose(p);await publish(p,2);await visible(find(p,"differs from the receipt"));
    await visible(find(p,"Current version v3"));await inspect(p);
    s.status="STALE";await click(p,"Refresh state");await visible(find(p,"Details have changed"));
    s.conflict=true;await p.reload();await visible(button(p,"Suspend schedules"));
    assert.ok(await button(p,"Preview publication").isDisabled());
    await screenshot(p,"en-dark-390-stale-conflicted");
    await context.close();
   }
   {
    mark("F01 F03 F06 five minutes, rights, unavailable, rate limiting");
    const {p,s,context}=await tab("en","light",768);
    await p.clock.install({time:new Date()});
    await p.goto(origin+management(event));await propose(p);
    await p.clock.fastForward(301000);await visible(find(p,"Preview expired"));assert.equal(s.posts,0);
    assert.equal(await p.locator(".pub-check").count(),0);
    for(const [code,message] of [[401,"Access denied"],[403,"Access denied"],[503,"temporarily unavailable"],[429,"Too many requests"]]){
     s.stateError=code;await p.reload();await visible(find(p,message));
     assert.equal(await p.locator(".pub-review").count(),0);
     if(code===401||code===403)assert.equal(await p.locator(".roster-row").count(),0);
    }
    await context.close();
   }
   {
    mark("U01 U02 U04 denied parent, cross-session recovery, stale self and transient errors");
    const {p,s,context}=await tab("en","light",390);
    const card=p.locator(".portal-status-card");
    const denied=async()=>{
     await hidden(p);assert.equal(await card.count(),0);
     assert.ok(!(await panel(p).innerText()).includes("30 seconds"));
     assert.equal(await p.getByRole("button",{name:/Request correction|Request withdrawal/}).count(),0);
     assert.ok(!/participation (has ended|confirmed)/i.test(await p.locator("body").innerText()));
     await visible(p.getByRole("button",{name:"I have a private code",exact:true}));
    };
    await p.goto(origin+registration(event));await ready(p);await visible(card);
    const original=s.access;
    for(const code of [401,403,503,429]){
     s.error=code;await click(p,"Refresh schedule");
     await visible(find(p,code===429?"Too many":code===503?"temporarily unavailable":"Access lost"));
     await denied();const n=s.reads;await p.waitForTimeout(950);assert.equal(s.reads,n);
    }
    await context.setOffline(true);await visible(find(p,"Offline"));await denied();
    s.error=0;s.access={...original,requestId:id(502)};
    await context.setOffline(false);await visible(find(p,"Access lost"));await denied();
    s.access={...original,sessionVersion:2};await click(p,"Refresh schedule");await visible(find(p,"Access lost"));await denied();
    s.access=original;
    let release;const delay=new Promise(done=>{release=done;});
    s.lateSelf=delay;await click(p,"Refresh schedule");await until(()=>!s.lateSelf);
    await context.setOffline(true);await visible(find(p,"Offline"));release();
    await p.waitForTimeout(350);await denied();
    s.selfFailure=503;await context.setOffline(false);await visible(find(p,"temporarily unavailable"));await denied();
    s.selfFailure=0;await click(p,"Refresh schedule");await ready(p);await visible(card);
    await p.evaluate(()=>{const ch=new BroadcastChannel("budograph:private-session");ch.postMessage("invalidate");ch.close();});
    await visible(find(p,"Access lost"));await denied();
    await p.getByRole("button",{name:"I have a private code",exact:true}).click();
    await visible(p.locator("#portal-enter-code"));assert.equal(await panel(p).count(),0);
    await context.close();
   }
   {
    mark("U07 U08 U09 U10 stale head races, explicit roster reload, invalid preview, 503 and 429");
    const {p,s,context}=await tab("en","dark",768);s.head=active;
    const reload=()=>p.getByRole("button",{name:"Refresh roster",exact:true}).click();
    const neutral=async()=>{
     assert.equal(await panel(p).locator(".pub-ok,.pub-review,.pub-check").count(),0);
     assert.equal(await button(p,"Preview publication").count(),0);
     assert.equal(await button(p,"Suspend schedules").count(),0);
    };
    await p.goto(origin+management(event));await visible(find(p,"Current version v1"));
    await propose(p);let release;
    s.lateState=new Promise(done=>{release=done;});
    await reload();await until(()=>!s.lateState);await neutral();
    const before=s.stateReads;s.status="STALE";await reload();await visible(find(p,"Details have changed"));
    release();await p.waitForTimeout(400);assert.equal(s.stateReads,before+1);
    await visible(find(p,"Details have changed"));assert.equal(await p.locator(".pub-check").count(),0);
    s.stateError=503;await reload();await visible(find(p,"temporarily unavailable"));await neutral();
    await screenshot(p,"ux03-en-dark-unverified");
    s.stateError=0;s.status=null;await reload();await visible(find(p,"Published schedule"));
    s.stateError=429;await reload();await visible(find(p,"Too many requests"));await neutral();
    const n=s.stateReads;await reload();await visible(find(p,"Too many requests"));await neutral();
    assert.equal(s.stateReads,n);assert.equal(s.posts,0);await context.close();
   }
   {
    mark("F07 F08 F09 F10 no stale detail for every unavailable state");
    const {p,s,context}=await tab("en","light",390);
    await p.goto(origin+registration(event));await ready(p);
    const refresh=async()=>{await click(p,"Refresh schedule");};
    for(const [change,message] of [["CHANGED","Your sessions have changed"],["UNCHANGED","Your sessions are unchanged"],["UNKNOWN","Changes cannot be compared"]]){
     s.schedule={...own,state:"UNAFFECTED",revision:2,change};
     await refresh();await visible(find(p,message));await ready(p);await visible(find(p,"remain valid"));
    }
    s.schedule={...own,sessions:[rows[1],rows[3],rows[5]],currentId:id(61),nextId:id(63)};
    await refresh();await visible(find(p,"Dojo B"));assert.ok(!(await panel(p).innerText()).includes("Dojo A"));
    for(const [state,label] of Object.entries({AWAITING_PUBLICATION:"Waiting for",NO_PUBLICATION:"No schedule has",STALE:"needs verification",
     SUSPENDED:"has suspended",WITHDRAWAL_PENDING:"awaits a decision",REMOVED:"has ended",REVOKED:"revoked",EXPIRED:"has expired",
     IDENTITY_MISMATCH:"could not be verified",RESPONSE_TOO_LARGE:"exceeds the size"})){
     s.schedule=own;await refresh();await ready(p);
     s.schedule={state};await refresh();await visible(find(p,label));await hidden(p);
    }
    for(const [status,label] of [[401,"Access lost"],[403,"Access lost"],[409,"needs verification"],[503,"temporarily unavailable"],[0,"temporarily unavailable"],[429,"Too many"]]){
     s.error=0;s.schedule=own;await refresh();await ready(p);
     s.error=status;s.schedule={...own,personId:"forbidden"};await refresh();await visible(find(p,label));await hidden(p);
    }
    const before=s.reads;await p.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await p.waitForTimeout(300);assert.equal(s.reads,before);
    await context.close();
   }
   {
    mark("UX-05 fallback without Popover API, reason allowlist and empty selection");
    const {p,s,context}=await tab("en","light",390);s.head=active;
    await context.addInitScript(()=>{delete HTMLElement.prototype.showPopover;});
    await p.goto(origin+management(event));await click(p,"Suspend schedules");
    const select=p.locator(".pub-reason select"),check=p.locator(".pub-check input");
    assert.deepEqual(await select.locator("option").evaluateAll(items=>items.map(o=>o.value)),["","SAFETY","SCHEDULE_ERROR","EMERGENCY"]);
    assert.ok(await check.isDisabled()&&await button(p,"Suspend now v1").isDisabled());
    await select.selectOption("SAFETY");await check.check();
    await select.selectOption("");assert.ok(await check.isDisabled()&&!await check.isChecked());
    assert.ok(await button(p,"Suspend now v1").isDisabled());assert.equal(s.posts,0);
    await context.close();
   }
   {
    mark("F14 existing entry, correction form and withdrawal confirmation");
    const {p,s,context}=await tab("en","light",390);
    const valid=s.access;s.access=null;
    await p.goto(origin+registration(event));await visible(p.locator(".portal-entry-actions"));
    assert.equal(s.reads,0);assert.equal(await panel(p).count(),0);
    await visible(p.getByRole("button",{name:"I have a private code",exact:true}));
    s.access=valid;await p.reload();await ready(p);
    for(const width of [320,360,390,768,1024,1280]){
     await p.setViewportSize({width,height:920});
     const actions=p.locator(".portal-status-card > .portal-actions button");
     await actions.first().focus();
     for(const i of [1,2]){
      await p.keyboard.press("Tab");
      assert.ok(await actions.nth(i).evaluate(el=>el===document.activeElement&&el.matches(":focus-visible")));
     }
     const [a,b,c]=await actions.evaluateAll(nodes=>nodes.slice(0,3).map(e=>e.getBoundingClientRect().toJSON()));
     assert.ok([a,b,c].every(x=>x.height>=44&&x.left>=0&&x.right<=width));
     assert.ok(c.top-Math.max(a.bottom,b.bottom)>=8&&(b.left-a.right>=8||b.top-a.bottom>=8));
    }
    await p.setViewportSize({width:390,height:920});
    await p.getByRole("button",{name:"Request correction",exact:true}).click();
    await visible(p.getByRole("heading",{name:"Correct your details",exact:true}));assert.equal(await panel(p).count(),0);
    await p.goto(origin+registration(event));await ready(p);
    await p.getByRole("button",{name:"Request withdrawal",exact:true}).click();
    await visible(p.getByRole("button",{name:"Send withdrawal",exact:true}));
    await p.locator(".portal-status-card").getByRole("button",{name:"Cancel",exact:true}).click();
    await ready(p);await context.close();
   }
   {
    mark("F11 F12 visible poll, hidden, network, timeout, late response, logout");
    const {p,s,context}=await tab("en","light",390);
    await p.clock.install({time:new Date()});
    await p.goto(origin+registration(event));await ready(p);
    const visibility=state=>p.evaluate(state=>{
     Object.defineProperty(document,"visibilityState",{configurable:true,value:state});
     document.dispatchEvent(new Event("visibilitychange"));
    },state);
    const before=s.reads;await p.clock.fastForward(31000);await until(()=>s.reads>before);await ready(p);
    await visibility("hidden");assert.equal(await panel(p).count(),0);
    const count=s.reads;await p.clock.fastForward(61000);assert.equal(s.reads,count);
    await visibility("visible");await ready(p);assert.ok(s.reads>count);
    const delay=()=>{let release;const promise=new Promise(r=>{release=r;});s.delay={promise};return release;};
    const release=delay();
    await click(p,"Refresh schedule");await p.clock.fastForward(1100);await until(()=>!s.delay);
    await context.setOffline(true);await visible(find(p,"Offline"));await hidden(p);
    s.schedule={state:"SUSPENDED",action:"CONTACT_ORGANIZER"};
    await context.setOffline(false);await p.clock.fastForward(1500);await visible(find(p,"has suspended"));
    release();await p.waitForTimeout(200);await hidden(p);
    s.schedule=own;await p.evaluate(()=>window.dispatchEvent(new Event("focus")));await p.clock.fastForward(1300);await ready(p);
    const late=delay();await click(p,"Refresh schedule");await p.clock.fastForward(1200);await until(()=>!s.delay);
    await p.clock.fastForward(13000);await visible(find(p,"Connection lost"));await hidden(p);late();
    s.access={...s.access,requestId:id(501)};await click(p,"Refresh schedule");await p.clock.fastForward(1200);await visible(find(p,"Access lost"));await hidden(p);
    await p.reload();await ready(p);
    const last=delay();await click(p,"Refresh schedule");await p.clock.fastForward(1300);await until(()=>!s.delay);
    await p.locator(".portal-status-card .portal-button--danger").click();last();
    await visible(p.locator(".portal-entry-actions"));assert.equal(await panel(p).count(),0);
    const final=s.reads;await p.clock.fastForward(65000);assert.equal(s.reads,final);
    await context.close();
   }
  }else{
   mark("PG17 F01 F02 F03 authenticated organizer review");
   const org=await tab("en","light",1280,"organizer");
   const a=await tab("bg","dark",390,"A"),b=await tab("en","light",320,"B");
   const p=org.p;
   await p.goto(origin+management(eventId));await visible(find(p,"No schedule published"));
   await propose(p);await screenshot(p,"real-en-light-1280-preview-v1");
   await real.verify(0,0,"NONE",0);
   await publish(p,1);await visible(find(p,"Current version v1"));await real.verify(1,1,"ACTIVE",16);
   mark("PG17 F07 v1 approved, separate A/B sessions");
   for(const [tab,zone] of [[a,0],[b,1]]){
    await tab.p.goto(origin+registration(eventId));await ready(tab.p);await inspect(tab.p);
    const text=await panel(tab.p).innerText();
    assert.ok(text.includes("Synthetic zone "+zone)&&!text.includes("Synthetic zone "+(1-zone)));
    await screenshot(tab.p,zone?"real-en-light-320-B-v1":"real-bg-dark-390-A-v1");
   }
   mark("PG17 F14 REMOVE B through existing authorized roster UI");
   const target=p.locator(".roster-row").filter({hasText:real.removedName});
   assert.equal(await target.count(),1);await target.click();
   await p.getByRole("button",{name:"Preview removal",exact:true}).click();
   await p.locator(".roster-dialog input[type=checkbox]").first().check();
   await p.getByRole("button",{name:"Apply decision",exact:true}).click();
   await visible(p.locator(".roster > .management-result"));
   mark("PG17 F10 C1 proof for A, B hidden");
   await click(a.p,"Обнови програмата");await visible(find(a.p,"остават в сила"));await ready(a.p);
   await screenshot(a.p,"real-bg-dark-390-unaffected");
   await click(b.p,"Refresh schedule");await visible(find(b.p,"Access lost"));await hidden(b.p);
   await screenshot(b.p,"real-en-light-320-access-lost");
   await click(p,"Refresh state");await visible(find(p,"Details have changed"));
   await propose(p,15);await publish(p,2);await visible(find(p,"Current version v2"));await real.verify(2,2,"ACTIVE",15);
   await click(a.p,"Обнови програмата");await visible(find(a.p,"v2"));await ready(a.p);
   mark("PG17 F04 SUSPEND v2");
   await suspend(p,2);await visible(find(p,"Schedules suspended"));await real.verify(2,3,"SUSPENDED",15);
   await screenshot(p,"real-en-light-1280-suspended-v2");
   await click(a.p,"Обнови програмата");await visible(find(a.p,"спря достъпа"));await hidden(a.p);
   await screenshot(a.p,"real-bg-dark-390-suspended-v2");
   mark("PG17 F03 fresh v3 approval and restored A");
   await propose(p,15);await publish(p,3);await visible(find(p,"Current version v3"));await real.verify(3,4,"ACTIVE",15);
   await click(a.p,"Обнови програмата");await visible(find(a.p,"v3"));await ready(a.p);
   await screenshot(a.p,"real-bg-dark-390-restored-v3");await inspect(a.p);await inspect(p);
   await b.p.reload();await visible(b.p.locator(".portal-entry-actions,.portal-state,.portal-status-card"));assert.equal(await b.p.locator(".pub-list li").count(),0);
   for(const x of [a,b,org])await x.context.close();
  }
  assert.equal(external,0);assert.deepEqual(failures,[]);
  mark("PASS F15",{external,screens:evidenceRows.length,traffic});
 }catch(e){
  console.log("STOP",step,e?.name,String(e?.stack).split("\n").flatMap(l=>l.match(/mjs:\d+:\d+/g)??[]).join(" "));
  for(const ctx of browser.contexts())for(const page of ctx.pages()){
   console.log("diagnostic",await page.evaluate(()=>({
    language:document.documentElement.lang,theme:document.documentElement.dataset.theme,width:innerWidth,
    publication:document.querySelectorAll(".pub-panel").length,review:document.querySelectorAll(".pub-review").length,
    rows:document.querySelectorAll(".pub-list li").length,roster:document.querySelectorAll(".roster-row").length,
    status:document.querySelectorAll(".pub-notice").length,alerts:document.querySelectorAll("[role=alert]").length,
    buttons:Array.from(document.querySelectorAll(".pub-panel button")).map(b=>b.disabled)
   })).catch(()=>null));
  }
  throw Error("Browser assertion failed");
 }finally{
  await browser.close();
  writeFileSync(join(dir,"results.json"),JSON.stringify({tier:real?"PG17":"MOCK HTTP ONLY",step,traffic,external,failures,screens:evidenceRows},null,2),{flag:"wx"});
 }
}


// Targeted closeout on the real compiled workspace shell. The launcher owns the
// three authenticated contexts, the isolated zoom profile and the DB witnesses.
export async function closeout({pages,zoom,verify,destination,mark:phase}){
 const [o,a,b]=pages;
 assert.equal(new Set(pages.map(p=>p.context())).size,3);
 const traffic=[],geometry=[],states=[],checks=[],errors=[];
 const write=(name,data)=>writeFileSync(join(destination,name+".json"),JSON.stringify(data,null,2),{flag:"wx"});
 function watch(p,role){
  p.on("pageerror",()=>errors.push("page"));
  p.on("console",m=>{try{assertSafe(m.text());}catch{errors.push("console");}});
  p.on("response",response=>{
   const path=new URL(response.url()).pathname.split("/participant-portal/")[1];
   if(!path)return;
   if(!/^(?:admin\/)?(?:publication-(?:state|commands|previews)|lifecycle-(?:state|commands|previews)|requests|self(?:\/schedule)?)$/.test(path))return;
   traffic.push({role,path,status:response.status(),method:response.request().method(),at:Date.now()});
  });
 }
 pages.forEach((p,i)=>watch(p,["O","A","B"][i]));
 const privacy=async p=>{
  assert.ok(await p.evaluate(async()=>{
   const values=JSON.stringify([localStorage,sessionStorage]);
   return !/Synthetic (zone|session|instructor)|__Host-|privateCode|sessionSecret|assignments|approvedIds|Demo [AB]0|previewToken|[A-Za-z0-9_-]{80}\.[0-9a-f]{64}/i.test(values)&&
    (await indexedDB.databases()).length===0;
  }));
 };
 const shot=async(p,name,zoom=1)=>{
  await privacy(p);
  const mask=p.locator(".portal-reference:visible,.portal-access-facts:visible,.management-private:visible,.pub-personal .pub-list:visible,.pub-personal .pub-stats:visible,.pub-review .pub-list:visible,input[type=email]:visible,input[type=password]:visible,#portal-enter-code:visible,#portal-private-code:visible");
  const path=join(destination,name+".png");
  if(zoom===2){
   // Playwright's document clip is displaced at browser zoom. Capture the
   // actual Chromium viewport, only if no private field intersects it.
   assert.ok(await mask.evaluateAll(nodes=>nodes.every(el=>{
    const r=el.getBoundingClientRect();
    return r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth;
   })));
   const session=await p.context().newCDPSession(p);
   try{
    const {data}=await session.send("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});
    writeFileSync(path,Buffer.from(data,"base64"),{flag:"wx"});
   }finally{await session.detach();}
   return;
  }
  await p.screenshot({path,fullPage:false,animations:"disabled",maskColor:"#465366",mask:[mask]});
 };
 const act=(p,name)=>p.getByRole("button",{name,exact:true}).click();
 const center=async p=>{await panel(p).evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));await p.waitForTimeout(100);};
 const readCount=()=>traffic.filter(t=>t.path==="admin/publication-state"&&t.role==="O").length;
 const key=async(p,target,direction,tag,label,zoom,width,shotNeeded=true)=>{
  await p.keyboard.press(direction);await p.waitForTimeout(110);
  assert.ok(await target.evaluate(e=>document.activeElement===e),label+" focus");
  const m=await target.evaluate(el=>{
   const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height};};
   const bar=document.querySelector(".workspace-mobile-nav"),header=document.querySelector(".app-header");
   const cs=getComputedStyle(el),vv=visualViewport,r=box(el);
   const outline=parseFloat(cs.outlineWidth)+parseFloat(cs.outlineOffset);
   return {rect:r,outline,style:cs.outlineStyle,focus:el.matches(":focus-visible"),owner:document.scrollingElement.tagName,
    y:scrollY,nav:box(bar),position:getComputedStyle(bar).position,header:box(header),width:innerWidth,height:innerHeight,
    theme:document.documentElement.dataset.theme,language:document.documentElement.lang,dpr:devicePixelRatio,
    viewport:{top:vv.offsetTop,left:vv.offsetLeft,width:vv.width,height:vv.height,scale:vv.scale},
    reduced:matchMedia("(prefers-reduced-motion: reduce)").matches,
    exposed:el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))};
  });
  const image=tag+"-"+label;
  geometry.push({...m,direction,image:shotNeeded?image:null,label,tag});
  if(shotNeeded)await shot(p,image,zoom);
  assert.equal(m.width,width);assert.equal(m.height,800);
  assert.equal(m.dpr,zoom);assert.equal(m.viewport.scale,1);
  assert.equal(m.owner,"HTML");assert.equal(m.position,"fixed");assert.ok(m.nav.height>=60);
  assert.ok(m.focus&&m.exposed&&m.style!=="none"&&m.outline>=4);
  const {rect:r,outline:g,viewport:v}=m;
  assert.ok(r.top-g>=Math.max(m.header.bottom,v.top)&&r.bottom+g<=Math.min(m.nav.top,v.top+v.height),"vertical "+label);
  assert.ok(r.left-g>=v.left&&r.right+g<=v.left+v.width,"horizontal "+label);
  if(await target.evaluate(e=>e.tagName==="BUTTON"))assert.ok(r.height>=44);
 };
 const matrix=async(p,z)=>{
  for(const w of [320,360])for(const lang of ["bg","en"])for(const theme of ["dark","light"]){
   const bg=lang==="bg",tag="u05-"+w+"-"+lang+"-"+theme+"-"+z+"x";
   phase(tag);await p.setViewportSize({width:w*z,height:800*z});
   const isBG=await p.evaluate(()=>document.documentElement.lang==="bg");
   if(isBG!==bg)await act(p,bg?"Use Bulgarian":"Използване на английски език");
   await act(p,bg?theme==="dark"?"Използване на тъмната тема":"Използване на светлата тема":theme==="dark"?"Use dark theme":"Use light theme");
   await p.waitForTimeout(270);
   const preview=button(p,bg?"Преглед преди публикуване":"Preview publication");
   const stop=button(p,bg?"Спри достъпа":"Suspend schedules");
   await button(p,bg?"Обнови състоянието":"Refresh state").focus();
   // Place the next control at the former obstruction before any Tab. Never
   // scroll between the keyboard event and the screenshot/geometry assertion.
   await preview.evaluate(el=>window.scrollBy({top:el.getBoundingClientRect().top-innerHeight+110,behavior:"instant"}));
   const tab=(el,label,back=false,photo=true)=>key(p,el,back?"Shift+Tab":"Tab",tag,label,z,w,photo);
   await tab(preview,"preview");await tab(stop,"stop");
   await p.keyboard.press("Tab");await tab(stop,"back-stop",true);await tab(preview,"back-preview",true);
   assert.equal(geometry.at(-1).language,lang);assert.equal(geometry.at(-1).theme,theme);
   await stop.click();
   const select=p.locator(".pub-reason .budo-select__trigger"),checkbox=p.locator(".pub-check input");
   const confirm=button(p,bg?"Спри веднага v1":"Suspend now v1");
   await until(()=>p.locator(".pub-review h3").evaluate(e=>e===document.activeElement));
   await tab(select,"reason",false,false);await p.keyboard.press("Enter");
   await visible(p.locator(".pub-reason [role=option]"));
   await p.keyboard.press("ArrowDown");await p.keyboard.press("Enter");
   await until(()=>select.evaluate(el=>document.activeElement===el));
   await tab(checkbox,"check",false,false);await p.keyboard.press("Space");
   await tab(confirm,"confirm");await p.keyboard.press("Tab");await tab(confirm,"back-confirm",true);
   await tab(checkbox,"back-check",true,false);await tab(select,"back-reason",true,false);
   await click(p,bg?"Отказ":"Cancel");
   await visible(preview);assert.equal(await checkbox.count(),0);
  }
 };
 const issue=async(n,count)=>{
  phase("preview-"+n);await click(o,"Преглед преди публикуване");await visible(o.locator(".pub-review"));
  const approval=button(o,"Публикувай v"+n);
  assert.deepEqual(await o.locator(".pub-stats dd").allTextContents(),[String(count),String(count*3),"6"]);
  assert.equal(await o.locator(".pub-list li").count(),6);
  assert.ok(await approval.isDisabled());assert.ok(!await o.locator(".pub-check input").isChecked());
  const expires=await o.locator(".pub-review time[datetime]").getAttribute("datetime");
  assert.ok(Date.parse(expires)>Date.now()&&Date.parse(expires)<=Date.now()+300000);
  checks.push({n,count,edges:count*3,expires,disabledBeforeApproval:true});
  if(n===2){
   await until(()=>o.locator(".pub-review h3").evaluate(e=>e===document.activeElement));
   await key(o,o.locator(".pub-check input"),"Tab","v2","approval",1,360);
   await o.keyboard.press("Space");
   await key(o,approval,"Tab","v2","publish",1,360);
   await o.keyboard.press("Tab");await key(o,approval,"Shift+Tab","v2","reverse",1,360);
  }else await o.locator(".pub-check input").check();
  phase("publish-"+n);assert.ok(Date.parse(expires)>Date.now());
  await approval.click();await visible(find(o,"Текуща версия v"+n));await visible(find(o,"Разписка за публикуване"));
  await verify(n,n===3?4:n,"ACTIVE",count);
 };
 const ownRows=async(p,n,zone)=>{
  const items=p.locator(".pub-personal .pub-list li");await visible(find(p,"v"+n));await until(async()=>await items.count()===3);
  const text=await items.allInnerTexts();
  for(let i=0;i<3;i++){
   assert.ok(text[i].includes("Synthetic zone "+zone)&&!text[i].includes("Synthetic zone "+(1-zone)));
   assert.ok(text[i].includes("Synthetic instructor "+(zone?[1,0,2]:[0,2,1])[i]));
   assert.ok(text[i].includes(["09:00","10:30","13:00"][i]));
  }
  checks.push({role:zone?"B":"A",revision:n,ownOnly:true,threeMatching:true});
 };
 const observe=async(p,kind)=>p.evaluate(kind=>{
  window.uxViolations=0;
  const scan=()=>{
   const exists=s=>!!document.querySelector(s);
   if(kind==="B"&&/Access lost|Достъпът е прекъснат/.test(document.querySelector(".pub-personal")?.textContent??"")&&
      exists(".portal-status-card,.pub-list li"))window.uxViolations++;
   if(kind==="O"&&/REMOVE/.test(document.querySelector(".roster > .management-result")?.textContent??"")&&
      exists(".pub-panel .pub-ok"))window.uxViolations++;
  };
  window.uxObserver=new MutationObserver(scan);window.uxObserver.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
 },kind);
 const observed=async(p,kind)=>{
  const violations=await p.evaluate(()=>{window.uxObserver.disconnect();return window.uxViolations;});
  checks.push({kind,violations});assert.equal(violations,0);
 };
 const denied=async()=>{
  assert.equal(await b.locator(".portal-status-card,.pub-list li").count(),0);
  assert.ok(!/30 seconds|30 секунди/.test((await b.locator(".pub-personal").allTextContents()).join(" ")));
  assert.equal(await b.getByRole("button",{name:/Request correction|Request withdrawal|Предложи корекция|Заяви оттегляне/}).count(),0);
  assert.ok(!/Participation confirmed|Участието е потвърдено|has ended|прекратено/.test(await b.locator("body").innerText()));
 };
 try{
  phase("initial");await visible(find(o,"Няма публикувана"));
  assert.equal(await o.locator(".roster-row").filter({hasText:"ACTIVE"}).count(),16);
  await issue(1,16);
  for(const [p,w,label] of [[a,390,"Обнови програмата"],[b,320,"Refresh schedule"]]){
   await p.setViewportSize({width:w,height:844});await click(p,label);await ownRows(p,1,p===a?0:1);
  }
  const z=await zoom();watch(z,"Z");await visible(find(z,"Текуща версия v1"));
  await matrix(z,2);await privacy(z);await z.context().close();await matrix(o,1);
  await act(o,"Use Bulgarian");await act(o,"Използване на тъмната тема");await o.setViewportSize({width:1280,height:920});
  phase("remove");await observe(b,"B");await observe(o,"O");
  const target=o.locator(".roster-row").filter({hasText:"Demo B01"});
  assert.equal(await target.count(),1);await target.click();await act(o,"Преглед за премахване");
  const dialog=o.locator(".roster-dialog");await visible(dialog.getByText("Окончателно премахване"));
  assert.match(await dialog.innerText(),/Demo B01/);assert.match(await dialog.innerText(),/16 → 15/);
  const before=readCount();await dialog.locator("input[type=checkbox]").check();await act(o,"Приложи решението");
  await visible(o.locator(".roster > .management-result"));
  await visible(find(o,"Има промени"));assert.equal(readCount(),before+1);
  assert.equal(await o.locator(".roster-row").filter({hasText:"ACTIVE"}).count(),15);
  await center(o);await shot(o,"u07-auto-stale-bg-dark");
  phase("loss");await click(b,"Refresh schedule");await visible(find(b,"Access lost"));await denied();
  await visible(b.getByRole("button",{name:"I have a private code",exact:true}));
  await b.keyboard.press("Home");await b.waitForTimeout(240);await shot(b,"u01-no-confirmation-en-light");
  await click(b,"Refresh schedule");await visible(find(b,"Access lost"));await denied();
  await act(b,"Use Bulgarian");await act(b,"Използване на тъмната тема");await denied();
  await shot(b,"u01-no-confirmation-bg-dark");await observed(b,"B");
  assert.ok(traffic.filter(t=>t.role==="B"&&t.path==="self/schedule"&&t.status===401).length>=2);
  await b.reload();await visible(b.locator(".portal-entry-actions"));await denied();
  await shot(b,"u02-recovery");await click(a,"Обнови програмата");
  await visible(find(a,"остават в сила"));await ownRows(a,1,0);await a.keyboard.press("Home");await shot(a,"u03-unaffected");
  phase("roster-refresh");await act(o,"Използване на английски език");await act(o,"Use light theme");
  const reads=readCount();await act(o,"Refresh roster");await until(()=>readCount()>reads);
  await visible(find(o,"Details have changed"));assert.equal(readCount(),reads+1);await observed(o,"O");
  await center(o);await shot(o,"u08-roster-en-light");
  await act(o,"Use Bulgarian");await o.setViewportSize({width:360,height:800});
  await issue(2,15);await click(a,"Обнови програмата");await ownRows(a,2,0);
  phase("suspend");await click(o,"Спри достъпа");await o.locator(".pub-reason .budo-select__trigger").click();await o.getByRole("option",{name:"Безопасност",exact:true}).click();
  await o.locator(".pub-check input").check();await click(o,"Спри веднага v2");await visible(find(o,"Публикуването е спряно"));
  await verify(2,3,"SUSPENDED",15);await click(a,"Обнови програмата");await visible(find(a,"спря достъпа"));
  assert.equal(await a.locator(".pub-list li").count(),0);await shot(a,"u11-suspended");
  await b.reload();await visible(b.locator(".portal-entry-actions"));await denied();
  await o.setViewportSize({width:1280,height:920});await issue(3,15);
  await click(a,"Обнови програмата");await ownRows(a,3,0);
  await b.reload();await visible(b.locator(".portal-entry-actions"));await denied();
  assert.ok(traffic.filter(t=>t.role==="B"&&t.path==="self"&&t.status===401).length>=3);
  await center(o);await shot(o,"u11-active-v3");
  assert.equal(traffic.filter(t=>t.path==="admin/publication-commands"&&t.status===200).length,4);
  for(const p of pages)await privacy(p);assert.deepEqual(errors,[]);
  states.push("U01-U03 U05-U08 U11 complete");
 }finally{write("browser",{traffic,geometry,checks,states,errors});}
}

if(import.meta.url===pathToFileURL(process.argv[1]).href)await browserChecks();
