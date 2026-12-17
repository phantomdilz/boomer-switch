"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {test} = require("node:test");
const source = fs.readFileSync(process.argv[2], "utf8");
const catalog = [
  {light_id:"desk", name:"Desk lamp", room:"Study"},
  {light_id:"window", name:"Window lamp", room:"Study"},
  {light_id:"hall", name:"Hall lamp", room:"Hall"},
];
class Element {
  constructor(tag) { this.tagName=tag.toUpperCase(); this.children=[]; this.dataset={}; this.attributes={}; this.listeners={}; this.hidden=false; this.disabled=false; this._text=""; this.value=""; }
  set textContent(value) { this._text=String(value); this.children=[]; }
  get textContent() { return this._text+this.children.map(child=>child.textContent).join(""); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this._text=""; this.children=children; }
  setAttribute(name,value) { this.attributes[name]=String(value); }
  addEventListener(name,callback) { (this.listeners[name]??=[]).push(callback); }
  contains(node) { return this===node || this.children.some(child=>child.contains(node)); }
  focus() { this.focused=true; }
  scrollIntoView() { this.scrolled=true; }
  async click() { if(!this.disabled) for(const fn of this.listeners.click??[]) await fn({preventDefault(){}}); }
}
async function fixture(access={status:"approved",home_ready:true,home_status:"ready",lights:catalog,csrf:"synthetic"}, automatic=false) {
  const roots=[];
  for(const id of ["status","details","verification","controls","connection","rooms","room-navigation","room-picker","retry-access","entry-recovery","name","email","code","resend"]) {
    const element=new Element(["details","verification"].includes(id)?"form":"div");element.id=id;roots.push(element);
  }
  const all=()=>{const out=[];const walk=node=>{out.push(node);node.children.forEach(walk);};roots.forEach(walk);return out;};
  const fieldsets=[new Element("fieldset"),new Element("fieldset")];
  const document={hidden:false,listeners:{},createElement:tag=>new Element(tag),
    querySelector:selector=>all().find(node=>node.id===selector.slice(1))??null,
    getElementById:id=>all().find(node=>node.id===id)??null,
    querySelectorAll:selector=>selector==="form fieldset"?fieldsets:[],
    addEventListener(name,fn){this.listeners[name]=fn;}};
  const f={now:100000,access,posts:[],autoPosts:[],requests:[],states:{desk:"off",window:"off",hall:"off"},reports:{},good:{},performReads:true,result:null,document,generation:1};
  f.sample=(id,state=f.states[id],availability="online",at=f.now)=>{
    f.reports[id]={state,availability,at};if(availability==="online")f.good[id]={state,at};
  };
  f.accessResult=()=>{
    const value=structuredClone(f.access);
    if(automatic && value.status==="approved" && value.home_ready) {
      Object.assign(value,{direct_commands:true,automatic_updates:true,state_generation:f.generation,state_time:f.now/1000});
      value.states=(value.lights??[value.light]).map(item=>{
        const report=f.reports[item.light_id],good=f.good[item.light_id];const age=report?f.now-report.at:null;
        return {light_id:item.light_id,state:report?.state??"unavailable",availability:report?.availability==="online"&&age>=45000?"stale":report?.availability??"unchecked",
          age_ms:age,sample:report?report.at/1000:null,last_confirmed:good?{state:good.state,age_ms:f.now-good.at}:null};
      });
    }
    return value;
  };
  let sequence=0,interval,poll;
  const operations=new Map();
  const fetch=async(path,options)=>{
    const body=options.body?JSON.parse(options.body):null;f.requests.push({path,body});
    if(f.failStatus&&path===f.failPath)return {ok:false,status:f.failStatus,json:async()=>({error:f.failMessage??"Synthetic denial",code:f.failCode})};
    let value;
    if(path==="api/access"||path==="api/verify"||path==="api/resend") value=f.accessResult();
    else if(path==="api/lights") {
      if(body.background) {
        f.autoPosts.push({body,at:f.now});
        if(f.autoHook)value=await f.autoHook(body);
        else {
          if(f.performReads) {
            const ids=(f.access.lights??[f.access.light]).map(item=>item.light_id).filter(id=>!f.reports[id]||f.now-f.reports[id].at>=10000);
            ids.sort((a,b)=>(f.reports[a]?.at??0)-(f.reports[b]?.at??0)||a.localeCompare(b));
            if(ids.length)f.sample(ids[0]);
          }
          value=f.accessResult();
        }
      } else {
        f.posts.push(body);
        if(f.loseAck)throw Error("Synthetic acknowledgement lost before acceptance");
        operations.set(body.operation_id,body);value={operation_id:body.operation_id,status:"queued"};
      }
    } else if(path.startsWith("api/operations/")) {
      const op=operations.get(path.split("/").at(-1));assert.ok(op,"lookup uses its accepted UUID");
      const id=op.light_id??f.access.light?.light_id;
      value=f.result?await f.result(op):null;
      if(value===null) {
        if(op.action!=="read") f.states[id]=op.action;
        if(automatic)f.sample(id);
        value={status:"confirmed",state:f.states[id],availability:"online",light_id:id};
        if(f.access.light&&!f.access.lights) { delete value.availability;delete value.light_id; }
      }
      value={operation_id:op.operation_id,...value};
    } else throw Error("Unexpected endpoint: "+path);
    return {ok:true,json:async()=>value};
  };
  const entry={canSubmit:true,recoveryHint:false,bootstrap:async(fn,path)=>fn(path),invalidate(){this.canSubmit=false;}};
  class Clock extends Date { static now(){return f.now;} }
  const window={HouseLightsEntry:entry,innerHeight:740,listeners:{},addEventListener(name,fn){this.listeners[name]=fn;}};
  const context={document,window,fetch,Date:Clock,
    crypto:{randomUUID:()=>"operation-"+(++sequence)},AbortSignal:{timeout:()=>undefined},
    setInterval(fn,ms){if(ms===350)poll=fn;else interval=fn;},console};
  vm.createContext(context);vm.runInContext(source,context);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));await settle();
  f.entryChange=()=>window.listeners["house-lights-entry"]();
  f.eval=code=>vm.runInContext(code,context);f.context=context;
  f.tick=async(seconds=1)=>{f.now+=seconds*1000;await interval();await poll();await settle();};
  f.light=id=>f.eval("lights.get("+JSON.stringify(id)+")");
  return f;
}
const known=async(f,id)=>{await f.light(id).refresh.click();await f.tick();};
const actions=f=>f.posts.map(p=>[p.action,p.light_id]);
const text=(f,id)=>f.light(id).stateLine.textContent;
const element=(f,id)=>f.document.querySelector(id);
const idleAccess = {
  status:"approved", home_ready:false,
  remembered_lights:catalog.map((light, index)=>({...light, remembered_state:["on", "off", null][index]})),
};
test("idle access shows disabled remembered rows until home is ready",async()=>{
  const f=await fixture(idleAccess,true);
  f.performReads=false;
  const desk=f.light("desk"), hall=f.light("hall");
  assert.equal(element(f,"#controls").hidden,false);
  assert.equal(element(f,"#connection").hidden,false);
  assert.match(element(f,"#connection").textContent,/^Connecting to the lights…/);
  assert.equal(desk.card.children[0].textContent,"Desk lamp");
  assert.deepEqual(element(f,"#rooms").children.map(room=>room.dataset.room),["Hall","Study"]);
  assert.equal(text(f,"desk"),"On · updating…");
  assert.equal(text(f,"window"),"Off · updating…");
  assert.equal(text(f,"hall"),"updating…");
  assert.equal(desk.toggle.hidden,false);
  assert.equal(hall.refresh.hidden,true);
  for (const {light_id} of catalog) {
    const light=f.light(light_id);
    assert.equal(light.toggle.disabled,true);
    assert.equal(light.refresh.disabled,true);
  }
  await desk.toggle.click();
  await desk.toggle.listeners.click[0]();
  await f.tick(3);
  assert.equal(f.requests.some(request=>request.path==="api/lights"),false);
  assert.match(element(f,"#connection").textContent,/^Connecting to the lights…/);

  f.access={status:"approved",home_ready:true,lights:catalog};
  await f.tick(3);
  assert.equal(f.light("desk").card,desk.card);
  assert.equal(desk.toggle.disabled,false);
  assert.equal(element(f,"#connection").hidden,true);
  assert.equal(text(f,"desk"),"On · updating…");
  await desk.toggle.click();
  assert.deepEqual(actions(f),[["off","desk"]]);
  await f.tick();
  assert.equal(text(f,"desk"),"Off");
});
test("a failed access request clears the remembered lamp preview",async()=>{
  const f=await fixture(idleAccess);
  const rooms=element(f,"#rooms");
  assert.equal(rooms.children.length,2);
  assert.match(rooms.textContent,/Desk lamp/);
  f.failStatus=500;
  f.failPath="api/access";
  await f.tick(3);
  assert.equal(rooms.children.length,0);
  assert.equal(rooms.textContent,"");
});
test("idle rows disappear if remembered lights are no longer available",async()=>{
  for (const access of [{status:"approved",home_ready:false},
    {status:"approved",home_ready:false,home_status:"source_mismatch"}, {status:"denied"}]) {
    const f=await fixture(idleAccess);
    assert.equal(f.eval("lights.size"),3);
    f.access=access;
    await f.tick(3);
    assert.equal(f.eval("lights.size"),0);
    assert.equal(element(f,"#controls").hidden,true);
    assert.equal(element(f,"#rooms").textContent,"");
    assert.equal(element(f,"#room-picker").textContent,"");
  }
});
test("idle rows expire after a previously connected page shows them",async()=>{
  const f=await fixture();
  f.access=idleAccess;
  await f.tick(3);
  assert.equal(f.eval("preview"),true);
  f.access={status:"approved",home_ready:false};
  await f.tick(3);
  assert.equal(f.eval("lights.size"),0);
  assert.equal(element(f,"#controls").hidden,true);
});
test("a server without automatic-update capability keeps the explicit-read fallback",async()=>{
  const f=await fixture();
  assert.equal(f.eval("lights.size"),3);
  assert.equal(f.document.querySelector("#rooms").children.length,2);
  assert.deepEqual(f.document.querySelector("#rooms").children.map(n=>n.dataset.room),["Hall","Study"]);
  for(let i=0;i<15;i++)await f.tick();
  assert.equal(f.posts.length,0,"access polling never fans out device reads");
  assert.equal(f.light("desk").stateLine.textContent,"Not checked");
  assert.equal(f.light("desk").refresh.hidden,false,"with updates off no lamp is left without a control");
  const hostile=await fixture({status:"approved",home_ready:true,lights:[{light_id:"safe",name:"<img src=x>",room:"<script>"}]});
  assert.equal(hostile.light("safe").card.children[0].textContent,"<img src=x>");
  assert.equal(hostile.light("safe").card.children[0].children.length,0,"labels are text, not HTML");
});
test("one explicit tap checks only its target, then dispatches once",async()=>{
  const f=await fixture();await known(f,"desk");
  assert.deepEqual(actions(f),[["read","desk"]]);
  assert.equal(text(f,"desk"),"Off");assert.equal(text(f,"hall"),"Not checked");
  await f.tick(5);assert.equal(text(f,"desk"),"Off");
  await f.tick(120);assert.equal(text(f,"desk"),"Off · updating…");
  await f.light("desk").toggle.click();
  assert.deepEqual(actions(f).slice(1),[["read","desk"]],"old state is read first");
  assert.equal(text(f,"desk"),"Turning on…");
  assert.equal(f.light("desk").toggle.attributes["aria-checked"],"true");assert.equal(f.light("desk").toggle.attributes["aria-busy"],"true");
  assert.equal(f.light("hall").refresh.disabled,false,"an unrelated lamp stays usable");
  await f.tick();assert.deepEqual(actions(f).slice(1),[["read","desk"],["on","desk"]]);
  await f.tick();assert.equal(text(f,"desk"),"On");assert.equal(f.light("desk").toggle.attributes["aria-busy"],"false");
  assert.equal(text(f,"hall"),"Not checked");
  for(let i=0;i<9;i++)await f.tick();assert.equal(f.posts.length,3,"idle and old displays do not read devices");
  await f.light("desk").toggle.click();await f.tick();await f.tick();
  assert.deepEqual(actions(f).slice(3),[["read","desk"],["off","desk"]],"the tap sends the opposite of the switch");
});
test("direct command capability skips redundant reads but keeps unknown recovery explicit",async()=>{
  const f=await fixture({status:"approved",home_ready:true,lights:catalog,direct_commands:true});
  await known(f,"desk");
  await f.light("desk").toggle.click();
  assert.deepEqual(actions(f),[["read","desk"],["on","desk"]]);
  assert.equal(text(f,"desk"),"Turning on…","never show optimistic On");
  await f.tick();assert.equal(text(f,"desk"),"On");
  for(let i=0;i<9;i++)await f.tick();
  assert.equal(f.posts.length,2,"no automatic reads after state expires");
  f.result=async op=>({status:"unknown",state:"unavailable",availability:"unknown",light_id:op.light_id});
  await f.light("desk").toggle.click();await f.tick();
  assert.deepEqual(f.posts.map(p=>p.action),["read","on","off"]);
  assert.equal(text(f,"desk"),"Didn't respond");assert.ok(f.light("desk").toggle.hidden);assert.equal(f.light("desk").refresh.hidden,false);
  await f.light("desk").toggle.click();assert.equal(f.posts.length,3,"unknown result never causes automatic retry");
  f.result=null;await f.light("desk").refresh.click();await f.tick();
  assert.deepEqual(f.posts.map(p=>p.action),["read","on","off","read"]);
  assert.equal(f.light("desk").toggle.hidden,false);
});
test("only an explicit direct capability bypasses the legacy preread",async()=>{
  for(const flag of [undefined,false,"true"]) {
    const f=await fixture({status:"approved",home_ready:true,lights:catalog,direct_commands:flag});
    await known(f,"desk");await f.tick(5);
    await f.light("desk").toggle.click();assert.deepEqual(f.posts.map(p=>p.action),["read","read"]);
  }
});
test("unavailable and unknown are independent and need Check again",async()=>{
  const f=await fixture();f.result=async op=>({status:"not_started",state:"unavailable",availability:"unavailable",light_id:op.light_id});
  await f.light("window").refresh.click();await f.tick();
  assert.equal(text(f,"window"),"Didn't respond");assert.equal(f.light("window").stateLine.dataset.state,"unavailable");
  assert.ok(f.light("window").toggle.hidden);assert.equal(f.light("window").refresh.hidden,false);
  assert.equal(text(f,"desk"),"Not checked");assert.equal(f.light("desk").refresh.disabled,false);
  f.result=async op=>({status:"unknown",state:"unavailable",availability:"unknown",light_id:op.light_id});
  await f.light("desk").refresh.click();await f.tick();
  assert.equal(text(f,"desk"),"Didn't respond");assert.equal(f.light("desk").stateLine.dataset.state,"unknown");assert.ok(f.light("desk").toggle.hidden);
  assert.deepEqual(f.posts.map(p=>p.action),["read","read"],"nothing follows an unconfirmed read");
  f.result=null;await f.light("desk").refresh.click();await f.tick();assert.equal(f.light("desk").toggle.hidden,false);
});
test("a mismatched or missing multi-light receipt cannot update another card",async()=>{
  for(const wrong of ["hall",undefined]) {
    const f=await fixture();f.result=async()=>({status:"confirmed",state:"on",availability:"online",light_id:wrong});
    await f.light("desk").refresh.click();await f.tick();
    assert.equal(text(f,"desk"),"Didn't respond");assert.equal(text(f,"hall"),"Not checked");
    assert.equal(f.posts.length,1);
  }
});
test("another operation, late replies and targeted singleton gaps cannot authorize follow-up",async()=>{
  for(const bad of ["identity","late","singleton"]) {
    const f=await fixture(bad==="singleton"?{status:"approved",home_ready:true,lights:[catalog[0]]}:undefined);
    await known(f,"desk");await f.tick(5);
    f.result=async op=>{
      if(bad==="late")f.now+=9000;
      return {operation_id:bad==="identity"?"another-request":op.operation_id,status:"confirmed",state:"off",light_id:op.light_id,
        availability:bad==="singleton"?undefined:"online"};
    };
    await f.light("desk").toggle.click();await f.tick();
    assert.equal(f.posts.length,2,"the bad pre-read result never authorizes the command");assert.equal(text(f,"desk"),"Didn't respond");
  }
});
test("offsite, denial, catalog changes and hidden tabs cancel any pending intent",async()=>{
  for(const change of ["offsite","denied","catalog","hidden","entry"]) {
    const f=await fixture();await known(f,"desk");await f.tick(5);f.result=async op=>({status:"queued",light_id:op.light_id});
    await f.light("desk").toggle.click();
    if(change==="hidden") {f.document.hidden=true;f.document.listeners.visibilitychange();}
    else if(change==="entry")f.entryChange();
    else {
      f.access=change==="offsite"?{status:"approved",home_ready:false,home_status:"source_mismatch"}:change==="denied"?{status:"denied"}:
        {status:"approved",home_ready:true,lights:[catalog[2]]};
      await f.tick(3);
    }
    f.result=null;for(let i=0;i<4;i++)await f.tick();
    assert.equal(f.posts.length,2,"superseded read never leads to a command");
    if(["offsite","denied"].includes(change))assert.equal(f.document.querySelector("#rooms").children.length,0);
    if(change==="offsite")assert.equal(f.document.querySelector("#connection").attributes.role,"alert");
  }
});
test("expired operations stop polling and stale confirmed receipts cannot trigger commands",async()=>{
  const f=await fixture();f.result=async op=>({status:"queued",light_id:op.light_id});
  await f.light("desk").refresh.click();for(let i=0;i<10;i++)await f.tick();
  assert.equal(text(f,"desk"),"Didn't respond");
  const lookups=f.requests.filter(r=>r.path.startsWith("api/operations/")).length;
  for(let i=0;i<10;i++)await f.tick();
  assert.equal(f.requests.filter(r=>r.path.startsWith("api/operations/")).length,lookups);
  assert.equal(f.posts.length,1);
  f.result=async op=>({status:"confirmed",state:"on",availability:"unknown",light_id:op.light_id});
  await f.light("desk").refresh.click();await f.tick();
  assert.equal(text(f,"desk"),"Didn't respond");assert.ok(f.light("desk").toggle.hidden);
});
test("legacy singleton metadata and receipts remain safe and usable",async()=>{
  const f=await fixture({status:"approved",home_ready:true,light:catalog[0]});
  await known(f,"desk");await f.tick(5);
  await f.light("desk").toggle.click();await f.tick();await f.tick();
  assert.equal(text(f,"desk"),"On");assert.equal(f.posts.length,3);assert.ok(f.posts.every(p=>!Object.hasOwn(p,"light_id")));
});
test("invalid catalogs fail closed without rendering partial labels",async()=>{
  for(const items of [[],[catalog[0],catalog[0]],Array.from({length:33},(_,i)=>({...catalog[0],light_id:"lamp-"+i})),[{...catalog[0],room:"bad\nroom"}]]) {
    const f=await fixture({status:"approved",home_ready:true,lights:items});
    assert.equal(f.document.querySelector("#rooms").children.length,0);
    assert.equal(f.document.querySelector("#controls").hidden,true);
  }
});

test("automatic updates read serially, show external changes and retain age labels",async()=>{
  const f=await fixture(undefined,true);
  for(let i=0;i<7;i++)await f.tick();
  assert.equal(f.posts.length,0,"automatic work never submits On or Off");
  for(const item of catalog)assert.equal(f.light(item.light_id).stateLine.textContent,"Off");
  assert.ok(f.autoPosts.every(({body})=>body.action==="read"&&body.background===true));
  assert.ok(f.autoPosts.every((item,i)=>!i||item.at-f.autoPosts[i-1].at>=1000));
  assert.ok(f.autoPosts.length>=6,"one background read a second, not one every two");
  f.states.desk="on";
  for(let i=0;i<10;i++)await f.tick();
  assert.equal(f.light("desk").stateLine.textContent,"On");
  f.performReads=false;for(let i=0;i<130;i++)await f.tick();
  assert.equal(text(f,"desk"),"On · updating…","reports 120 s old or older keep the last state, marked as updating");
  assert.equal(f.light("desk").stateLine.dataset.state,"stale");
  f.sample("desk","unavailable","unavailable");await f.tick(2);
  assert.equal(text(f,"desk"),"Didn't respond");
});

test("automatic HTTP never blocks a tap or paints its old reply over a command",async()=>{
  const f=await fixture(undefined,true);let release;
  for(let i=0;i<7;i++)await f.tick();
  f.autoHook=()=>new Promise(resolve=>{release=()=>resolve(f.accessResult());});
  await f.tick(2);assert.equal(typeof release,"function");
  assert.equal(f.light("desk").toggle.disabled,false);
  await f.light("desk").toggle.click();
  assert.deepEqual(actions(f),[["on","desk"]]);
  release();await f.tick();
  assert.equal(text(f,"desk"),"On");
  assert.equal(f.posts.length,1);
});

test("ambiguous dispatch stays unknown until evidence is newer than its recovery barrier",async()=>{
  const f=await fixture(undefined,true);await f.tick(2);f.performReads=false;f.loseAck=true;
  assert.equal(text(f,"desk"),"Off","a first report makes the switch available");
  await f.light("desk").toggle.click();assert.equal(text(f,"desk"),"Didn't respond");
  for(let i=0;i<6;i++)await f.tick();
  assert.equal(text(f,"desk"),"Didn't respond","an old cached Off cannot clear ambiguity");
  assert.equal(f.light("desk").toggle.hidden,true);assert.equal(f.posts.length,1);
  f.sample("desk","off","online",f.eval('lights.get("desk").recoveryBarrier')*1000);await f.tick(2);
  assert.equal(text(f,"desk"),"Didn't respond","an equal clock sample is not newer evidence");
  f.sample("desk","off");await f.tick(2);
  assert.equal(text(f,"desk"),"Off");assert.equal(f.light("desk").toggle.hidden,false);
  assert.equal(f.posts.length,1,"recovery never retries the uncertain On");
});

test("automatic updates stop hidden or offsite, and late responses cannot restore controls",async()=>{
  const f=await fixture(undefined,true);await f.tick(2);
  f.document.hidden=true;f.document.listeners.visibilitychange();const count=f.autoPosts.length;
  for(let i=0;i<10;i++)await f.tick();
  assert.equal(f.autoPosts.length,count);assert.equal(f.document.querySelector("#rooms").children.length,2,"hidden keeps the rows");
  f.document.hidden=false;f.document.listeners.visibilitychange();await f.tick(3);
  f.access={status:"approved",home_ready:false,home_status:"source_mismatch"};await f.tick(3);await f.tick();
  assert.equal(f.document.querySelector("#controls").hidden,true);assert.equal(f.document.querySelector("#rooms").children.length,0);
  const stopped=f.autoPosts.length;await f.tick(10);assert.equal(f.autoPosts.length,stopped);
});

test("room visibility hints and updates preserve picker focus and catalog identity",async()=>{
  const f=await fixture(undefined,true);const picker=f.document.querySelector("#room-picker");
  const heading=f.document.getElementById("light-room-1");picker.value=heading.id;picker.listeners.change[0]();
  assert.equal(heading.focused,true);
  for(const id of ["desk","window"])f.light(id).card.getBoundingClientRect=()=>({top:100,bottom:300});
  const card=f.light("desk").card;await f.tick(2);
  assert.deepEqual([...f.autoPosts[0].body.preferred].sort(),["desk","window"]);
  assert.equal(f.light("desk").card,card);assert.equal(heading.focused,true);
  assert.equal(f.document.querySelector("#room-navigation").hidden,false);
});

const rowsOf=f=>[...element(f,"#rooms").children];
const waiting={status:"approved",home_ready:false,home_status:"waiting"};
test("one failed background update keeps the same rows, shows the bar, and recovers",async()=>{
  const f=await fixture(undefined,true);for(let i=0;i<7;i++)await f.tick();
  const sections=rowsOf(f),cards=catalog.map(item=>f.light(item.light_id).card);
  let fail=true;f.autoHook=async()=>{if(fail){fail=false;throw Error("Synthetic update failure");}return f.accessResult();};
  await f.tick(2);
  assert.equal(element(f,"#connection").textContent,"Reconnecting…");assert.equal(element(f,"#connection").hidden,false);
  assert.equal(element(f,"#connection").dataset.level,"reconnecting");
  assert.deepEqual(rowsOf(f),sections);catalog.forEach((item,i)=>assert.equal(f.light(item.light_id).card,cards[i]));
  assert.equal(text(f,"desk"),"Off");assert.equal(f.light("desk").toggle.disabled,true);
  assert.equal(element(f,"#status").hidden,true);assert.equal(element(f,"#retry-access").hidden,true);
  await f.tick(3);
  assert.equal(element(f,"#connection").hidden,true);assert.equal(f.light("desk").toggle.disabled,false);
  assert.deepEqual(rowsOf(f),sections);assert.equal(f.light("desk").card,cards[0]);
});
test("home_ready false (not source_mismatch) and hidden/visible keep the rows",async()=>{
  const f=await fixture();const good=f.access;await known(f,"desk");
  const sections=rowsOf(f),card=f.light("desk").card;
  f.access=waiting;await f.tick(3);
  assert.deepEqual(rowsOf(f),sections);assert.equal(f.light("desk").card,card);
  assert.equal(element(f,"#connection").textContent,"Reconnecting…");assert.equal(f.light("desk").toggle.disabled,true);
  assert.match(text(f,"desk"),/^Off/);
  f.access=good;await f.tick(3);
  assert.equal(element(f,"#connection").hidden,true);assert.equal(f.light("desk").toggle.disabled,false);assert.equal(f.light("desk").card,card);
  f.document.hidden=true;f.document.listeners.visibilitychange();
  assert.deepEqual(rowsOf(f),sections);assert.equal(f.light("desk").toggle.disabled,true);
  f.document.hidden=false;f.document.listeners.visibilitychange();await f.tick(3);
  assert.deepEqual(rowsOf(f),sections);assert.equal(f.light("desk").card,card);assert.equal(f.light("desk").toggle.disabled,false);
});
test("two quick taps on different lamps send both commands, in tap order",async()=>{
  const f=await fixture({status:"approved",home_ready:true,lights:catalog,direct_commands:true});
  await known(f,"desk");await known(f,"window");
  const first=f.light("desk").toggle.click(),second=f.light("window").toggle.click();await Promise.all([first,second]);
  assert.deepEqual(actions(f).slice(2),[["on","desk"]],"the second tap waits");
  assert.equal(text(f,"window"),"Turning on…");assert.equal(f.light("hall").refresh.disabled,false);
  await f.light("hall").refresh.click();assert.equal(text(f,"hall"),"Checking…","Check again waits its turn too");
  await f.light("window").toggle.click();await f.light("desk").toggle.click();
  assert.equal(f.eval("queue.length"),2,"a pending or queued lamp ignores further taps");
  await f.tick();assert.deepEqual(actions(f).slice(2),[["on","desk"],["on","window"]]);
  await f.tick();assert.deepEqual(actions(f).slice(4),[["read","hall"]]);
  await f.tick();assert.equal(text(f,"desk"),"On");assert.equal(text(f,"window"),"On");assert.equal(text(f,"hall"),"Off");assert.equal(f.eval("queue.length"),0);
});
test("a last lookup that runs out of time keeps the other lamp's queued tap",async()=>{
  const f=await fixture({status:"approved",home_ready:true,lights:catalog,direct_commands:true});
  await known(f,"desk");await known(f,"window");
  f.result=async op=>{if(op.light_id!=="desk")return null;f.now+=9000;throw Error("Synthetic lookup timeout");};
  await f.light("desk").toggle.click();await f.light("window").toggle.click();
  await f.tick();assert.equal(text(f,"desk"),"Didn't respond");
  assert.deepEqual(actions(f).slice(2),[["on","desk"],["on","window"]]);
});
test("a tap refused with 503 shows a message, keeps the lamp state and is not resent",async()=>{
  const f=await fixture({status:"approved",home_ready:true,lights:catalog,direct_commands:true},true);
  const tapRequests=()=>f.requests.filter(r=>r.path==="api/lights"&&!r.body.background).length;
  await known(f,"desk");const before=tapRequests();
  f.failStatus=503;f.failPath="api/lights";await f.light("desk").toggle.click();
  const message=element(f,"#connection");
  assert.equal(message.hidden,false);
  assert.equal(message.textContent,"Home is busy. Tap again.");
  assert.equal(text(f,"desk"),"Off");assert.equal(f.light("desk").toggle.hidden,false);assert.equal(f.light("desk").toggle.disabled,false);
  assert.equal(message.dataset.level,"reconnecting");
  f.failStatus=0;const updatesBefore=f.autoPosts.length;
  await f.tick(3);assert.ok(f.autoPosts.length>updatesBefore);assert.equal(message.hidden,false);
  await f.tick();assert.equal(message.hidden,true);
  assert.equal(tapRequests(),before+1);
  f.failStatus=503;await f.light("desk").toggle.click();
  assert.equal(message.hidden,false);
  f.failStatus=0;await f.light("desk").toggle.click();
  assert.equal(message.hidden,true);
  assert.equal(tapRequests(),before+3);
});
test("queued taps are dropped on disconnect and on page hidden",async()=>{
  for(const how of ["disconnect","hidden"]) {
    const f=await fixture({status:"approved",home_ready:true,lights:catalog,direct_commands:true});const good=f.access;
    await known(f,"desk");await known(f,"window");f.result=async op=>({status:"queued",light_id:op.light_id});
    await f.light("desk").toggle.click();await f.light("window").toggle.click();
    assert.equal(f.eval("queue.length"),1);
    if(how==="hidden"){f.document.hidden=true;f.document.listeners.visibilitychange();}
    else {f.access=waiting;await f.tick(3);}
    assert.equal(f.eval("queue.length"),0);assert.equal(text(f,"desk"),"Didn't respond","the interrupted command is unknown");
    assert.match(text(f,"window"),/^Off/);
    f.result=null;f.access=good;f.document.hidden=false;if(how==="hidden")f.document.listeners.visibilitychange();
    await f.tick(3);await f.tick(3);
    assert.equal(f.posts.length,3,"nothing is retried or sent late");assert.equal(f.light("window").toggle.disabled,false);
  }
});
test("a generation reset keeps a known state as old until a new report arrives",async()=>{
  const f=await fixture(undefined,true);for(let i=0;i<7;i++)await f.tick();
  assert.equal(text(f,"desk"),"Off");
  f.generation=2;f.reports={};f.good={};f.performReads=false;await f.tick(2);
  assert.equal(text(f,"desk"),"Off · updating…");assert.equal(f.light("desk").stateLine.dataset.state,"stale");
  assert.equal(f.light("desk").toggle.hidden,false);
  f.sample("desk","on");await f.tick(2);assert.equal(text(f,"desk"),"On");
});
test("a remembered state opens as old with a working switch; an unread lamp waits without a control",async()=>{
  const f=await fixture(undefined,true);f.performReads=false;
  f.generation=2;f.good={desk:{state:"on",at:f.now-30000}};await f.tick(2);
  assert.equal(text(f,"desk"),"On · updating…");assert.equal(f.light("desk").stateLine.dataset.state,"stale");
  assert.equal(f.light("desk").toggle.hidden,false);assert.equal(f.light("desk").toggle.attributes["aria-checked"],"true");
  assert.equal(text(f,"hall"),"Checking…");assert.ok(f.light("hall").toggle.hidden);assert.ok(f.light("hall").refresh.hidden);
  f.sample("hall","unavailable","unavailable");await f.tick(2);
  assert.equal(text(f,"hall"),"Didn't respond");assert.equal(f.light("hall").refresh.hidden,false,"a real failure offers Check again");
  await f.light("desk").toggle.click();
  assert.deepEqual(actions(f),[["off","desk"]],"the tap sends the opposite of the switch, explicitly");
});
test("an expired code message stays through access checks until a new code is requested",async()=>{
  const f=await fixture({status:"verify"});const status=element(f,"#status");
  assert.equal(status.textContent,"Enter the code from your email.");
  f.failStatus=403;f.failPath="api/verify";f.failCode="code_expired";f.failMessage="That code has expired. Ask for a new one.";
  element(f,"#verification").listeners.submit[0]({preventDefault(){}});await f.tick(0);
  assert.equal(status.textContent,"That code has expired. Ask for a new one.");
  await f.tick(5);await f.tick(5);
  assert.equal(status.textContent,"That code has expired. Ask for a new one.","later access checks keep it");
  element(f,"#resend").listeners.click[0]();await f.tick(0);
  assert.equal(status.textContent,"Enter the code from your email.");
});
test("the connecting and not-on-home-internet messages use the approved wording",async()=>{
  const f=await fixture({status:"approved",home_ready:false,home_status:"waiting"});
  assert.equal(element(f,"#status").textContent,"You're signed in.");assert.equal(element(f,"#connection").attributes.role,"status");
  assert.equal(element(f,"#connection").textContent,"Connecting to the lights… This can take up to a minute. You don't need to refresh. Still waiting after that? Let your host know.");
  const m=await fixture({status:"approved",home_ready:false,home_status:"source_mismatch"});
  assert.equal(element(m,"#connection").textContent,"You don't seem to be on the home Wi-Fi. Connect to it, then refresh this page.");
  assert.equal(element(m,"#connection").attributes.role,"alert");assert.equal(element(m,"#connection").dataset.level,"error");
});
test("401 and 403 remove the rows, other access failures keep them",async()=>{
  for(const [status,path,automatic,rows] of [[401,"api/access",false,0],[403,"api/access",false,0],[401,"api/lights",true,0],[403,"api/lights",true,0],[500,"api/access",false,2]]) {
    const f=await fixture(undefined,automatic);assert.equal(rowsOf(f).length,2);
    f.failStatus=status;f.failPath=path;
    // One due background update, or a few one-second access checks.
    if(path==="api/lights")await f.tick(2);else for(let i=0;i<4;i++)await f.tick();
    assert.equal(rowsOf(f).length,rows,status+" "+path);
    if(!rows)assert.equal(element(f,"#controls").hidden,true);
  }
});
