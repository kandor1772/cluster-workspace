// Run only against a disposable loopback relay, never the user's room records.
import assert from "node:assert/strict";
import {once} from "node:events";
import {createRequire} from "node:module";
import {randomBytes} from "node:crypto";
import {mkdtempSync,statSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {localServer} from "../local.mjs";
import {privateState,Rooms} from "../terminal/rooms.mjs";
import {random,roomKeys,seal,blackbox} from "../public/crypto.mjs";
const {chromium}=createRequire(import.meta.url)("playwright");
const {server}=localServer();
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin="http://127.0.0.1:"+server.address().port;
const dir=mkdtempSync(join(tmpdir(),"blackbox-"));
const browser=await chromium.launch({channel:"chrome",headless:true});
try {
  const seed=random(32),device=random(16),sender=random(16);
  const {key,token,label}=await roomKeys(seed);
  const call=async(op,args={},access=token,status=200)=>{
    const res=await fetch(origin+"/api/"+op,{method:"POST",
      headers:{origin,authorization:"Bearer "+access,"content-type":"application/json"},
      body:JSON.stringify({device,...args})});
    assert.equal(res.status,status);
    return res.json();
  };
  const {expires}=await call("create");
  await call("send",await seal(key,{sender,name:"Existing room",text:"Message before the upgrade"}));
  const record={seed,device,sender,name:"Guest",expires,remember:true,notifications:false};
  const macKey=randomBytes(32);
  const file=join(dir,"rooms.json");
  writeFileSync(file,JSON.stringify({rooms:[record],origin}),{mode:0o600});
  const owner=new Rooms(origin,privateState(dir,macKey));
  await owner.restore();
  const saved=readFileSync(file,"utf8");
  assert.ok(!saved.includes(seed) && !saved.includes(sender) && !saved.includes(device));
  assert.equal(JSON.parse(saved).blackbox,1);
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.throws(()=>privateState(dir,randomBytes(32)).load(),/Blackbox/);
  assert.ok(readFileSync(file,"utf8")===saved);
  const restored=new Rooms(origin,privateState(dir,macKey));
  await restored.restore();
  const old=restored.list.get(label);
  await restored.sync(old);
  assert.equal(old.vault.suite,1);
  assert.equal(old.messages[0].text,"Message before the upgrade");
  console.log("PASS Terminal migration, encrypted restart, wrong-key rejection and preserved original history");

  const tab=await browser.newPage();
  tab.setDefaultTimeout(10000);
  await tab.goto(origin);
  await tab.evaluate(({label,record})=>{
    const key="cluster-room:"+label;
    localStorage.setItem(key,JSON.stringify(record));
    sessionStorage.setItem(key,JSON.stringify(record));
    sessionStorage.setItem("active",key);
  },{label,record});
  await tab.reload();
  await tab.getByText("Message before the upgrade",{exact:true}).waitFor();
  assert.ok(await tab.evaluate(({seed,sender,device})=>{
    const value=JSON.stringify([localStorage,sessionStorage]);
    return [seed,sender,device,"cluster-room:"].every(s=>!value.includes(s)) && value.includes("cluster-vault:");
  },{seed,sender,device}));
  await tab.fill("#draft","Reply after upgrade");
  await tab.click("#send");
  await tab.getByText("Reply after upgrade",{exact:true}).waitFor();
  await tab.reload();
  await tab.getByText("Reply after upgrade",{exact:true}).waitFor();
  await restored.sync(old);
  assert.equal(old.messages.at(-1).text,"Reply after upgrade");
  console.log("PASS browser migrates local and session keys and exchanges messages with an original room");

  const r=await owner.join(undefined,"Blackbox Test");
  assert.equal(r.vault.suite,2);
  await owner.send(r,"New message");
  const item=(await call("sync",{client:2,after:0},r.token)).items[0];
  const v2=await blackbox(r.seed,2);
  assert.equal((await v2.decrypt(item)).text,"New message");
  const blob=new Blob(["file verification"]);
  blob.name="hidden-name.txt";
  const packet=await v2.upload(blob);
  await call("file",{client:2,...packet},r.token);
  const list=await call("sync",{client:2,after:0},r.token);
  assert.equal(JSON.stringify(list).includes(blob.name),false);
  assert.equal((await v2.displayFile(list.files[0])).name,blob.name);
  const full=await call("files",{id:packet.id,client:2},r.token);
  assert.equal(new TextDecoder().decode(await v2.download(full)),"file verification");
  await call("sync",{after:0},r.token,409);
  console.log("PASS Blackbox suite, separate encrypted filename, file and message round trips and version checks");
} finally {
  await browser.close();
  server.close();
  rmSync(dir,{recursive:true,force:true});
}
