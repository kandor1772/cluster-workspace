// Two disposable clients. No personal rooms, notifications or clipboard access.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {once} from "node:events";
import {localServer} from "../local.mjs";
import {Rooms,configuredOrigin} from "../terminal/rooms.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const live=process.argv.includes("--hosted");
const worker=process.argv.includes("--worker");
const {server}=localServer();
if (!live && !worker) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
}
const origin=live ? configuredOrigin() : "http://127.0.0.1:"+(worker ? 49863 : server.address().port);
let data={rooms:[]};
const store={load:()=>structuredClone(data),save:value=>{data=structuredClone(value);}};
let incoming=0;
const mac=()=>new Rooms(origin,store,()=>{},(_,n)=>{incoming+=n;});
const browser=await chromium.launch({channel:"chrome",headless:true});
let owner=mac(), room;
try {
  const pair=await owner.pair();
  room=pair.room;
  assert.equal(room.link,"pending");
  const phone=await browser.newContext({viewport:{width:390,height:844},isMobile:true});
  let leaked=false;
  const secret=pair.url.split("#pair=")[1];
  phone.on("request",request=>{
    const wire=request.url().split("#")[0]+JSON.stringify(request.headers())+(request.postData()||"");
    if ([secret,room.seed,"hello from mobile"].some(s=>wire.includes(s))) leaked=true;
  });
  const tab=await phone.newPage();
  tab.setDefaultTimeout(12000);
  // Avoid printing a ticket even on test errors.
  await tab.goto(pair.url).catch(()=>{throw Error("Could not open pairing page");});
  await tab.getByText("Connect to this Mac?").waitFor();
  assert.equal(await tab.evaluate(()=>location.hash.length),0);
  await tab.click("#confirm");
  await tab.locator("#room").waitFor();
  assert.equal(await tab.locator("#copyInvite").isVisible(),false);
  assert.equal(await tab.locator("#shareInvite").isVisible(),false);
  assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await owner.sync(room);
  assert.equal(room.link,"paired");
  const replay=await browser.newPage();
  replay.on("pageerror",e=>console.log("Second browser error",e.name));
  replay.on("response",res=>{
    if (res.status()>=400) console.log("Second browser",new URL(res.url()).pathname,res.status());
  });
  await replay.goto(pair.url).catch(()=>{throw Error("Could not open replay page");});
  await replay.getByText("Connect to this Mac?").waitFor({timeout:10000}).catch(async()=>{
    const flags=await replay.evaluate(()=>({hasHash:!!location.hash,updated:document.body.innerText.includes("Pair once."),modal:document.querySelector("dialog")?.open}));
    throw Error("Second browser did not open pairing page "+JSON.stringify(flags));
  });
  await replay.click("#confirm");
  await replay.getByText(/scan a fresh code/i).waitFor({timeout:10000});
  assert.equal(await replay.locator("#room").isVisible(),false);
  await replay.close();
  await tab.fill("#draft","hello from mobile");
  await tab.click("#send");
  await tab.locator("article.mine").waitFor();
  await tab.close();
  owner=mac();
  await owner.restore();
  room=owner.list.get(room.label);
  await owner.sync(room);
  await owner.sync(room);
  assert.equal(incoming,1);
  assert.equal(room.messages[0].text,"hello from mobile");
  await owner.send(room,"hello from Mac");
  const reopened=await phone.newPage();
  await reopened.goto(origin);
  await reopened.getByText("hello from Mac",{exact:true}).waitFor({timeout:12000});
  await reopened.click("#leave");
  await reopened.click("#confirm");
  await reopened.locator("#home").waitFor();
  await owner.sync(room);
  assert.equal(owner.list.size,0);
  assert.equal(await reopened.evaluate(()=>localStorage.length),0);
  assert.equal(leaked,false);
  console.log("PASS pairing, single use, two-way messages, restart, auto-open, disconnect");
} finally {
  if (room && owner.list.has(room.label)) await owner.disconnect(room).catch(()=>{});
  await browser.close();
  server.close();
}
