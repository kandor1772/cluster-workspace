// A real Terminal chat and two independent mobile browsers. Only disposable test state.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {localServer} from "../local.mjs";
import {configuredOrigin} from "../terminal/rooms.mjs";
import {watch} from "./test-vault.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const live=process.argv.includes("--hosted"),worker=process.argv.includes("--worker");
const {server}=localServer();
if (!worker && !live) {
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
}
const origin=live ? configuredOrigin() : "http://127.0.0.1:"+(worker ? 49863 : server.address().port);
const dir=mkdtempSync(join(tmpdir(),"group-test-")),path=join(dir,"chat.sock");
let inviteRequest;
const service=await watch({dir,path,origin,open:false,notify:()=>{},copy:url=>{inviteRequest=url;}});
const browser=await chromium.launch({channel:"chrome",headless:true});
const script='import {chat} from "./terminal/chat.mjs";process.stdout.columns=80;process.stdout.rows=24;chat('+JSON.stringify(path)+')';
const cli=spawn("/bin/bash",["-c",'cat | /usr/bin/script -q /dev/null "$@"',"group-test",process.execPath,"--input-type=module","-e",script],
  {cwd:new URL("..",import.meta.url),env:{...process.env,TERM:"xterm-256color"}});
let screen="",errors=[],leak=false;
cli.stdout.setEncoding("utf8");
cli.stdout.on("data",data=>{screen=(screen+data).slice(-24000);});
function type(value) {screen="";cli.stdin.write(value+"\r");}
async function wait(fn,stage) {
  for (let i=0;i<360;i++) {if (fn()) return;await delay(50);}
  throw Error("Timed out at "+stage);
}
const seen=word=>wait(()=>screen.includes(word),word);
async function phone(name) {
  const tab=await browser.newPage({viewport:{width:360,height:790},isMobile:true,hasTouch:true});
  tab.on("pageerror",e=>errors.push(e.name));
  tab.on("request",req=>{
    const body=req.postData()||"";
    if (body.includes("Orchard club") || body.includes("Three people here") || body.includes("group-check.txt")) leak=true;
  });
  tab.setDefaultTimeout(16000);
  await tab.goto(origin);
  await tab.waitForFunction(()=>typeof document.getElementById("enterPin")?.onclick==="function");
  await tab.fill("#name",name);
  return tab;
}
async function invite(tab,op) {
  type(op);
  await wait(()=>/\d{4} \d{4}/.test(screen),"fresh group PIN");
  const pin=screen.match(/\d{4} \d{4}/)[0];
  if (op==="/invite") {
    type("/later");await seen("PIN saved");
    type("/invite");await seen("Your one-time PIN");
    assert.ok(screen.includes(pin));
  }
  if (op==="/invite") {
    type("/copy");await seen("Approval link copied");
    assert.ok(inviteRequest===origin+"/#request="+pin.replace(" ",""));
    await tab.goto(inviteRequest).catch(()=>{throw Error("Couldn’t load approval link");});
    await tab.getByText("Request access",{exact:true}).waitFor();
    assert.equal(await tab.evaluate(()=>location.hash.length),0);
    assert.ok(await tab.inputValue("#pinInput")===pin.replace(" ",""));
    assert.equal(await tab.isVisible("#room"),false);
  } else {
    await tab.click("#enterPin");
    await tab.locator("#pinInput").waitFor();
    await tab.fill("#pinInput",pin);
  }
  await tab.click("#submitPin");
  await tab.locator("#pinCode").waitFor();
  const match=await tab.textContent("#pinCode");
  await wait(()=>screen.includes(match),"group approval label");
  assert.equal(await tab.isVisible("#room"),false);
  type("/approve");
  await seen("Invite approved");
  await tab.getByText("Orchard club",{exact:true}).first().waitFor();
  assert.equal(await tab.textContent("#roomName"),"Orchard club");
  assert.match(await tab.textContent("#suite"),/Blackbox/);
  assert.ok(!readFileSync(join(dir,"rooms.json"),"utf8").includes(pin));
  assert.equal(service.rooms.list.size,1);
  assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
}
try {
  await seen("No rooms joined");
  type("/name");await seen("Name › ");type("Test Host");await seen("Name saved");
  type("/group Orchard club");await seen("Group created");
  const r=service.rooms.list.get(service.rooms.latest);
  assert.ok(r.permanent && r.group==="Orchard club" && r.vault.suite===2);
  const a=await phone("Test A"),b=await phone("Test B");
  await invite(a,"/invite");
  await invite(b,"/pin");
  type("Three people here");
  for (const p of [a,b]) {
    await p.getByText("Three people here",{exact:true}).waitFor();
    assert.equal(await p.textContent("article bdi"),"Test Host");
    await p.fill("#draft","Reply from "+(p===a?"A":"B"));
    await p.click("#send");
  }
  await seen("Reply from A");await seen("Reply from B");
  assert.equal(new Set(r.messages.map(m=>m.name)).size,3);
  await a.reload();
  await a.getByText("Reply from B",{exact:true}).waitFor();
  const payload=Buffer.from("Disposable group file check");
  await a.locator('input[type="file"]').setInputFiles({name:"group-check.txt",mimeType:"text/plain",buffer:payload});
  const download=b.waitForEvent("download");
  await b.getByRole("button",{name:/group-check\.txt/}).click();
  assert.ok(readFileSync(await (await download).path()).equals(payload));
  const extra=await browser.newPage();
  try {
    await extra.goto(origin+"/#join="+r.seed).catch(()=>{throw Error("Could not open group link");});
    await extra.getByText("Reply from B",{exact:true}).waitFor({timeout:16000});
    assert.equal(await extra.textContent("#roomName"),"Orchard club");
    assert.equal(await extra.evaluate(()=>location.hash.length),0);
    assert.equal(await extra.locator(".fileDownload").count(),1);
  } finally {await extra.close();}
  console.log("PASS encrypted attachment download and independent join by shared link with retained history");
  await a.click("#leave");await a.click("#confirm");
  await a.locator("#home").waitFor();
  await a.click("#newGroup");await a.fill("#dialogInput","Browser club");await a.click("#confirm");
  await a.locator("#room").waitFor();
  assert.equal(await a.textContent("#roomName"),"Browser club");
  await a.click("#groupPin");
  await a.locator("#pinCode").waitFor();
  const pin=await a.textContent("#pinCode");
  await a.click("#laterPin");
  await a.reload();
  await a.locator("#room").waitFor();
  await a.click("#groupPin");
  await a.locator("#pinCode").waitFor();
  assert.ok(await a.textContent("#pinCode")===pin);
  type("/connect");await seen("PIN › ");type(pin);
  await a.locator("#approvePin").waitFor();
  const match=await a.textContent("#pinCode");
  await wait(()=>screen.includes(match),"reverse label");
  await a.click("#approvePin");
  await seen("Browser club");
  assert.equal(service.rooms.list.size,2);
  assert.equal(service.rooms.list.get(service.rooms.latest).name,"Test Host");
  assert.equal(leak,false);
  assert.deepEqual(errors,[]);
  type("/quit");
  console.log("PASS persistent name, three-person group, two one-use PINs, shared replies, reload, mobile group creation and browser-to-Terminal invite");
} finally {
  cli.stdin.end();cli.kill();service.close();await browser.close();server.close();rmSync(dir,{recursive:true,force:true});
}
