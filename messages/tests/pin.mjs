// Exercise a real Terminal input loop and a mobile browser, both with disposable state.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {localServer} from "../local.mjs";
import {configuredOrigin,Rooms} from "../terminal/rooms.mjs";
import {watch,privateState} from "./test-vault.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const live=process.argv.includes("--hosted"), worker=process.argv.includes("--worker");
const {server}=localServer();
if (!live && !worker) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
}
const origin=live ? configuredOrigin() : "http://127.0.0.1:"+(worker ? 49863 : server.address().port);
const dir=mkdtempSync(join(tmpdir(),"pin-test-")),path=join(dir,"chat.sock");
const service=await watch({dir,path,origin,open:false,notify:()=>{},copy:()=>assert.fail("Unexpected copy")});
const browser=await chromium.launch({channel:"chrome",headless:true});
const tab=await browser.newPage({viewport:{width:375,height:812},isMobile:true});
tab.setDefaultTimeout(16000);
const script='import {chat} from "./terminal/chat.mjs";process.stdout.columns=80;process.stdout.rows=24;chat('+JSON.stringify(path)+')';
const client=spawn("/bin/bash",["-c",'cat | /usr/bin/script -q /dev/null "$@"',"pin-test",process.execPath,"--input-type=module","-e",script],
  {cwd:new URL("..",import.meta.url),env:{...process.env,TERM:"xterm-256color"}});
let screen="",pin="",visibleInput=false,checkInput=false;
client.stdout.setEncoding("utf8");
client.stdout.on("data",data=>{
  screen=(screen+data).slice(-24000);
  if (checkInput && screen.replaceAll(" ","").includes(pin.replaceAll(" ",""))) visibleInput=true;
});
const type=text=>{screen="";client.stdin.write(text+"\r");};
async function wait(predicate,stage) {
  for(let n=0;n<320;n++) {
    if (predicate()) return;
    await delay(50);
  }
  throw Error("Timed out at "+stage);
}
async function verifyChat() {
  await tab.locator("#room").waitFor();
  await wait(()=>screen.includes("Device connected."),"Terminal connected");
  const room=service.rooms.list.get(service.rooms.latest);
  assert.equal(room.link,"paired");
  assert.ok(!readFileSync(join(dir,"rooms.json"),"utf8").includes(pin));
  assert.ok(!await tab.evaluate(pin=>JSON.stringify(localStorage).includes(pin),pin));
  await tab.fill("#draft","mobile check");
  await tab.click("#send");
  await wait(()=>screen.includes("  mobile check"),"phone to terminal");
  type("terminal check");
  await tab.getByText("terminal check",{exact:true}).waitFor();
  await tab.reload();
  await tab.getByText("terminal check",{exact:true}).waitFor();
  const restored=new Rooms(origin,privateState(dir));
  await restored.restore();
  assert.ok(restored.list.get(room.label)?.link==="paired");
  await tab.click("#leave");
  await tab.click("#confirm");
  await tab.locator("#home").waitFor();
  await wait(()=>service.rooms.list.size===0,"disconnect");
}
try {
  await tab.goto(origin);
  await wait(()=>screen.includes("No rooms joined"),"Terminal start");
  await tab.click("#showPin");
  await tab.locator("#pinCode").waitFor();
  pin=await tab.textContent("#pinCode");
  assert.ok(/^\d{4} \d{4}$/.test(pin));
  assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  type("/connect");
  await wait(()=>screen.includes("PIN › "),"PIN prompt");
  checkInput=true;
  client.stdin.write(pin);
  await wait(()=>screen.includes("••••"),"masked input");
  client.stdin.write("\r");
  await tab.locator("#approvePin").waitFor();
  const label=await tab.textContent("#pinCode");
  assert.ok(label!==pin);
  await wait(()=>screen.includes(label),"matching label");
  checkInput=false;
  assert.equal(visibleInput,false);
  assert.equal(service.rooms.list.size,0);
  assert.equal(await tab.isVisible("#room"),false);
  await tab.click("#approvePin");
  await verifyChat();
  console.log("PASS phone PIN, masked Terminal entry, matching label, confirmation, two-way messaging, restore and disconnect");
  if (!live) {
    type("/pin");
    await wait(()=>/\d{4} \d{4}/.test(screen),"Terminal PIN");
    pin=screen.match(/\d{4} \d{4}/)[0];
    await tab.click("#enterPin");
    await tab.fill("#pinInput",pin.replace(" ",""));
    await tab.click("#submitPin");
    await tab.locator("#pinCode").waitFor();
    const label=await tab.textContent("#pinCode");
    await wait(()=>screen.includes(label),"reverse label");
    assert.equal(service.rooms.list.size,0);
    type("/approve");
    await verifyChat();
    console.log("PASS Terminal PIN, mobile entry and Terminal approval");
  }
  type("/quit");
} finally {
  client.stdin.end();
  client.kill();
  for (const r of service.rooms.list.values()) await service.rooms.disconnect(r).catch(()=>{});
  service.close();
  await browser.close();
  server.close();
  rmSync(dir,{recursive:true,force:true});
}
