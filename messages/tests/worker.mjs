import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import {random,roomKeys,seal,unseal,sealFile,unsealFile} from "../public/crypto.mjs";

const local = "http://127.0.0.1:49863";
const origin = process.argv[2] ?? local;
assert.ok(origin === local || /^https:\/\/cluster-control-relay\.[a-z0-9-]+\.workers\.dev$/.test(origin));
const res = await fetch(origin,{redirect:"error"});
assert.equal(res.status,200);
assert.ok((await res.text()).includes("Cluster Relay"));
assert.ok(res.headers.get("Content-Security-Policy").includes("frame-ancestors 'none'"));
if (origin !== local) {
  const info = await (await fetch(origin+"/api/info",{redirect:"error"})).json();
  const expected = JSON.parse(readFileSync(homedir()+"/.local/share/cluster-workspace/messages-secrets/push.json","utf8"));
  assert.deepEqual(Object.keys(info),["pushKey"]);
  assert.ok(info.pushKey === expected.VAPID_PUBLIC_KEY && info.pushKey.length === 87);
  for (const file of ["app.mjs","crypto.mjs","sw.js","manifest.webmanifest","style.css"]) {
    const asset = await fetch(origin+"/"+file,{redirect:"error"});
    assert.ok(asset.status === 200 && await asset.text() === readFileSync(new URL("../public/"+file,import.meta.url),"utf8"),file);
  }
}
const {token,key} = await roomKeys(random(32));
const device = random(16);
async function call(op, args, status=200) {
  const res = await fetch(origin+"/api/"+op,{
    method:"POST", redirect:"error", headers:{"content-type":"application/json",origin,authorization:"Bearer "+token},
    body:JSON.stringify({device,...args})
  });
  const raw = await res.text();
  assert.equal(res.status,status,raw.slice(0,240));
  return JSON.parse(raw);
}
await call("sync",{after:0},410);
assert.equal((await call("create",{})).permanent,true);
await call("create",{},409);
const packet = await seal(key,{name:"Test",sender:random(16),text:"Worker storage check"});
await Promise.all([call("send", packet),call("send", packet)]);
const stored = await call("sync",{after:0,device:random(16)});
assert.equal(stored.permanent,true);
assert.equal(stored.savedThrough,1);
assert.equal(stored.items.length,1);
assert.equal((await unseal(key,stored.items[0])).text,"Worker storage check");
assert.equal(JSON.stringify(stored).includes("Worker storage"),false);
assert.equal((await call("sync",{after:1})).items.length,0);
const peer = random(16);
const reply = await seal(key,{name:"Peer",sender:peer,text:"Delivery confirmed"});
await call("send",{...reply,device:peer});
assert.equal((await unseal(key,(await call("sync",{after:1})).items[0])).text,"Delivery confirmed");
const file=new Blob([new TextEncoder().encode("review branch payload")],{type:"text/plain"});
const encrypted=await sealFile(key,file);
const fileId=random(12);
await call("file",{id:fileId,name:"relay-review.txt",size:file.size,...encrypted});
const listing=await call("sync",{after:2});
assert.deepEqual(listing.files.map(({id,name,size})=>({id,name,size})),[{id:fileId,name:"relay-review.txt",size:file.size}]);
assert.equal(JSON.stringify(listing).includes(encrypted.box),false);
const download=await call("files",{id:fileId});
assert.equal(download.name,"relay-review.txt");
assert.equal(new TextDecoder().decode(await unsealFile(key,download)),"review branch payload");
if (origin===local) {
  const payload=new Blob([new Uint8Array(1024*1024).fill(83)]);
  for (let i=2;i<=9;i++) {
    await call("file",{id:random(12),name:"test-"+i,size:payload.size,...await sealFile(key,payload)});
  }
  const files=(await call("sync",{after:2})).files;
  assert.deepEqual(files.map(f=>f.saved),[true,true,true,true,true,true,true,true,false]);
  for (const f of files.slice(1)) {
    const bytes=new Uint8Array(await unsealFile(key,await call("files",{id:f.id})));
    assert.equal(bytes.length,1024*1024);
    assert.ok(bytes.every(b=>b===83));
  }
  console.log("PASS eight full-size attachments, retained history and temporary overflow");
}
console.log("PASS: Worker assets, headers, isolated durable room, encrypted send and file upload/download");
