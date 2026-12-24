import test from "node:test";
import assert from "node:assert/strict";
import {verify,createPublicKey} from "node:crypto";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {DAY, nextAlarm, maintain, emptyRoom, transact, handle, notify, pushURL, deliver} from "../relay.mjs";
import {random, seal, unseal, roomKeys, decode, sealFile, unsealFile, pinSession} from "../public/crypto.mjs";
import {pushKeys} from "../keys.mjs";
const env = pushKeys();
const first = random(16), second = random(16);
const endpoint = "https://web.push.apple.com/placeholder";
const packet = () => ({device:first,id:random(12),box:random(64)});
test("PIN reservation, single applicant, role checks, no expiry and one-use delivery",async()=>{
  const now=Date.now();
  const owner={device:first,publicKey:random(65)},peer={device:second,publicKey:random(65)};
  const stranger={device:random(16),publicKey:random(65)};
  const r=transact(null,"pin-start",owner,env,now).room;
  const op=(name,who,at=now)=>transact(r,"pin-"+name,who,env,at);
  assert.equal(nextAlarm(r),null);
  assert.equal(op("start",peer).response.status,409);
  assert.equal(op("start",peer,now+DAY*4000).response.status,409);
  assert.equal(op("match",owner).response.status,410);
  assert.equal(op("approve",{...owner,packet:packet()}).response.status,410);
  assert.equal(op("match",peer,now+DAY*4000).response.status,200);
  assert.equal(op("match",stranger).response.status,410);
  assert.equal(op("poll",stranger).response.status,410);
  assert.equal(op("cancel",stranger).response.status,410);
  assert.ok(op("cancel",peer).remove);
  assert.equal(op("approve",{...peer,packet:packet()}).response.status,410);
  assert.equal(op("approve",{...owner,packet:{}}).response.status,400);
  assert.deepEqual(await op("poll",peer).response.json(),{});
  assert.equal(op("approve",{...owner,packet:packet()}).response.status,200);
  assert.equal(op("approve",{...owner,packet:packet()}).response.status,410);
  assert.ok(!(await op("poll",owner).response.json()).packet);
  assert.ok(op("poll",peer).remove);
  assert.equal(op("start",peer,now+DAY*5000).response.status,409);
});

test("PIN handshake needs approval, keeps chat credentials off the relay, and tolerates a collision",async()=>{
  const map=new Map(),wire=[];
  let collision=true;
  const api=async({token,device},op,args)=>{
    if (collision) {
      collision=false;
      throw Object.assign(Error("collision"),{status:409});
    }
    const result=transact(map.get(token),op,{device,...args},env);
    if (!result.response.ok) throw Object.assign(Error("expired"),{status:result.response.status});
    if (result.room) map.set(token,result.room);
    if (result.remove) map.delete(token);
    const data=await result.response.json();
    wire.push(JSON.stringify([token,device,args,data]));
    return data;
  };
  for (const invalid of ["","abcd","123","123456789","12b45678"]) await assert.rejects(pinSession(api,invalid),/eight digits/);
  const owner=await pinSession(api);
  assert.ok(/^\d{4} \d{4}$/.test(owner.pin));
  await assert.rejects(owner.approve());
  const applicant=await pinSession(api,owner.pin.replace(" ","-"));
  await assert.rejects(pinSession(api,owner.pin),/PIN/);
  await owner.poll();
  assert.ok(owner.match && owner.match===applicant.match);
  assert.equal(await applicant.poll(),undefined);
  await assert.rejects(applicant.approve());
  await owner.approve();
  assert.equal(await owner.poll(),undefined);
  const seed=await applicant.poll();
  await assert.rejects(applicant.poll(),/PIN/);
  await assert.rejects(pinSession(api,owner.pin),/PIN/);
  assert.ok(seed && !wire.some(data=>data.includes(seed)));
  await api({...await roomKeys(seed),device:random(16)},"sync",{after:0,activate:true});
  assert.ok(await owner.poll()===seed);
});

test("QR tickets and pending pairs remain usable until claimed or cancelled",async()=>{
  const now=Date.now();
  const code=transact(null,"create",{ticket:packet()},env,now).room;
  const pending=transact(null,"create",{link:true},env,now).room;
  const temp=emptyRoom(now);
  const connect={device:first,activate:true,after:0};
  assert.equal(transact(code,"sync",connect,env,now).response.status,410);
  assert.ok(transact(code,"claim",connect,env,now).remove);
  assert.ok(transact(code,"claim",connect,env,now+4000*DAY).remove);
  assert.equal(transact(pending,"send",packet(),env,now).response.status,409);
  assert.equal((await transact(pending,"sync",connect,env,now+4000*DAY).response.json()).link,"paired");
  assert.equal((await transact(temp,"sync",connect,env,now).response.json()).link,undefined);
  assert.equal(temp.expires,null);
  assert.equal(transact(temp,"disconnect",connect,env,now).remove,undefined);
});
test("linked chats keep their initial messages and files until explicitly disconnected",async()=>{
  const t=Date.now();
  const {room}=transact(null,"create",{link:true},env,t);
  const sync=(at,activate=false)=>transact(room,"sync",{device:second,after:0,activate},env,at).response.json();
  assert.equal((await sync(t,true)).link,"paired");
  assert.equal(room.expires,null);
  assert.equal(transact(room,"disconnect",{device:first,cancel:true},env,t).response.status,409);
  const file={device:first,id:random(12),iv:random(12),box:random(20),size:4,name:"x.txt"};
  transact(room,"send",packet(),env,t+1);
  transact(room,"file",file,env,t+2);
  transact(room,"send",packet(),env,t+3);
  assert.equal(nextAlarm(room),null);
  const reply=await sync(t+2+DAY);
  assert.equal(reply.items.length,2);
  assert.equal(reply.files.length,1);
  assert.equal(reply.files[0].saved,true);
  assert.equal((await sync(t+3+DAY)).first,1);
  assert.ok(transact(room,"disconnect",{device:first},env,t+4+DAY).remove);
});
test("independent room credentials, AES-GCM round trip, tamper rejection",async () => {
  const seed = random(32);
  const {key,token} = await roomKeys(seed);
  assert.notEqual(token,seed);
  assert.equal(key.extractable,false);
  await assert.rejects(roomKeys("not-an-invite"));
  const msg = {text:"hello 👋",name:"A",sender:first};
  const a = await seal(key,msg), b = await seal(key,msg);
  assert.notEqual(a.id,b.id);
  assert.equal(JSON.stringify(a).includes(msg.text),false);
  assert.deepEqual(await unseal((await roomKeys(seed)).key,a),msg);
  await assert.rejects(unseal((await roomKeys(random(32))).key,a));
  await assert.rejects(unseal(key,{...a,id:b.id}));
  await assert.rejects(unseal(key,{...a,box:b.box}));
  await assert.rejects(seal(key,{...msg,text:"🛑".repeat(1100)}));
});
test("file encryption hides bytes and detects tampering",async()=>{
  const seed=random(32),{key}=await roomKeys(seed),bytes=new Uint8Array([0,1,2,128,255]);
  const file=new Blob([bytes]);file.name="sample.zip";
  const packet=await sealFile(key,file);
  assert.equal(JSON.stringify(packet).includes("0,1,2"),false);
  assert.deepEqual([...new Uint8Array(await unsealFile(key,packet))],[...bytes]);
  await assert.rejects(unsealFile((await roomKeys(random(32))).key,packet));
  await assert.rejects(sealFile(key,new Blob([new Uint8Array(1024*1024+1)])));
});
test("required same-origin, private invite, bounded JSON and room separation",async () => {
  const origin = "https://relay.example";
  const token = random(32);
  const call = (auth=token,site=origin,body="{}") => handle(new Request(origin+"/api/create",{
    method:"POST",headers:{origin:site,authorization:"Bearer "+auth,"content-type":"application/json"},body
  }),env, name => name);
  assert.equal((await call("")).status,401);
  assert.equal((await call(token,"https://unrelated.example")).status,403);
  assert.equal((await call(token,origin,"x".repeat(9000))).status,400);
  assert.equal((await call(token,origin,"[]")).status,400);
  assert.notEqual(await call(),token);
  assert.notEqual(await call(),await call(random(32)));
});
test("first eight encrypted files are permanent, later uploads expire independently",async()=>{
  const at=Date.now(),{room}=transact(undefined,"create",{},env,at);
  const upload={device:first,id:random(12),name:"project.zip",size:128,iv:random(12),box:random(144)};
  assert.equal(transact(room,"file",upload,env,at).response.status,200);
  const list=await transact(room,"sync",{device:second,after:0},env,at).response.json();
  assert.deepEqual(list.files.map(f=>f.name),["project.zip"]);
  assert.equal(JSON.stringify(list).includes(upload.box),false);
  const downloaded=await transact(room,"files",{device:second,id:upload.id},env,at).response.json();
  assert.equal(downloaded.iv,upload.iv);
  assert.equal(downloaded.box,upload.box);
  assert.equal(transact(room,"file",{...upload,id:random(12),size:1024*1024+1},env,at).response.status,400);
  assert.equal(transact(room,"files",{device:first,id:random(12)},env,at).response.status,404);
  for (let n=1;n<16;n++) {
    assert.equal(transact(room,"file",{...upload,id:random(12)},env,at+n).response.status,200);
  }
  const saved=room.files.slice(0,8).map(f=>f.id), recent=room.files[8].id;
  assert.equal(nextAlarm(room),at+DAY+8);
  assert.equal(transact(room,"file",{...upload,id:random(12)},env,at+17).response.status,409);
  assert.equal(transact(room,"files",{device:first,id:recent},env,at+DAY+8).response.status,404);
  assert.equal(nextAlarm(room),at+DAY+9);
  assert.equal(transact(room,"files",{device:first,id:upload.id},env,at+4000*DAY).response.status,200);
  assert.deepEqual(room.files.map(f=>f.id),saved);
  assert.equal(nextAlarm(room),null);
});
test("retention, first 100 messages, idempotent sends, bounded writes and no subscriber leak",async () => {
  const at = Date.now();
  const {room} = transact(undefined,"create",{},env,at);
  assert.equal(transact(null,"sync",{},env).response.status,410);
  const firstMessage = packet();
  const send = (p,now=at) => transact(room,"send",p,env,now).response;
  assert.equal(send(firstMessage).status,200);
  assert.equal(send(firstMessage).status,200);
  assert.equal(room.items.length,1);
  assert.equal(send({...firstMessage,box:random(48)}).status,409);
  assert.equal(send({device:first,text:"plaintext"}).status,400);
  for (let i=1;i<60;i++) assert.equal(send(packet()).status,200);
  assert.equal(send(packet()).status,429);
  for(let i=0;i<50;i++) assert.equal(send(packet(),at+61000).status,200);
  const sync = await transact(room,"sync",{after:0,device:second},env,at+62000).response.json();
  assert.equal(sync.items.length,100);
  assert.equal(sync.first,1);
  assert.equal(sync.items[0].box,firstMessage.box);
  assert.equal(sync.savedThrough,100);
  assert.equal(JSON.stringify(sync).includes(first),false);
  assert.equal(nextAlarm(room),at+61000+DAY);
  for(let i=0;i<110;i++) assert.equal(send(packet(),at+122000+i*2000).status,200);
  const full=await transact(room,"sync",{after:0,device:second,history:true},env,at+400000).response.json();
  assert.equal(full.items.length,200);
  assert.deepEqual(full.items.slice(0,100),sync.items);
  assert.equal(full.recentFrom,121);
  assert.equal(full.items.at(-1).seq,220);
  const later=await transact(room,"sync",{after:0,device:second,history:true},env,at+DAY*4000).response.json();
  assert.equal(later.permanent,true);
  assert.deepEqual(later.items,sync.items);
  assert.equal(later.recentFrom,221);
  assert.equal(nextAlarm(room),null);
  assert.equal(send(packet(),at+DAY*4001).status,200);
  assert.equal(room.items.at(-1).seq,221);
  assert.equal(nextAlarm(room),at+DAY*4002);
});
test("opt-in per device, no push to sender, stale endpoints removed, unsubscribe", async () => {
  const room = emptyRoom(Date.now());
  const send = () => transact(room,"send",packet(),env);
  const register = () => transact(room,"subscribe",{device:second,endpoint},env);
  assert.equal(send().targets.length,0);
  assert.equal(register().response.status,200);
  assert.equal(register().response.status,200);
  assert.equal(transact(room,"send",{...packet(),device:second},env).targets.length,0);
  assert.equal(send().targets.length,1);
  const data = await transact(room,"sync",{device:first,after:0},env).response.json();
  assert.ok(!JSON.stringify(data).includes(endpoint));
  let deleted;
  await deliver(send().targets,env,(id,url) => deleted=[id,url],async () => true);
  assert.deepEqual(deleted,[second,endpoint]);
  transact(room,"unsubscribe",{device:second},env);
  assert.equal(send().targets.length,0);
});
test("empty, signed push and restricted endpoints", async () => {
  for (const url of ["http://web.push.apple.com/path","https://localhost/path",
      "https://web.push.apple.com.example/path","https://web.push.apple.com:3000/path","https://name@fcm.googleapis.com/path"]) {
    assert.equal(pushURL(url),false);
  }
  const gone = await notify(endpoint,env,async (to,opts) => {
    assert.equal(to,endpoint);
    assert.equal(opts.body,undefined);
    assert.equal(opts.redirect,"error");
    const [hdr,payload,sig] = opts.headers.Authorization.slice(8).split(",")[0].split(".");
    assert.equal(JSON.parse(Buffer.from(decode(payload)).toString()).aud,"https://web.push.apple.com");
    assert.equal(verify("sha256",Buffer.from(hdr+"."+payload),{
      key:createPublicKey({key:JSON.parse(env.VAPID_PRIVATE_JWK),format:"jwk"}),dsaEncoding:"ieee-p1363"
    },decode(sig)),true);
    return {status:410};
  });
  assert.equal(gone,true);
});
test("the service worker ignores push content and opens only its own app",async () => {
  const events = {}, shown = [];
  const self = {
    addEventListener:(type,fn) => events[type]=fn,
    registration:{showNotification:(title,opts) => shown.push({title,opts})},
    clients:{matchAll:async () => [],openWindow:url => shown.push(url)}
  };
  vm.runInNewContext(readFileSync(new URL("../public/sw.js",import.meta.url),"utf8"),{self});
  let work;
  events.push({data:{json:() => ({body:"sensitive",url:"https://elsewhere.example"})},waitUntil:p => work=p});
  await work;
  assert.equal(shown[0].opts.body,"You have a new private message.");
  assert.equal(JSON.stringify(shown).includes("sensitive"),false);
  events.notificationclick({notification:{close:()=>{}},waitUntil:p => work=p});
  await work;
  assert.equal(shown[1],"/?alerts");
});

test("old room and pair deadlines migrate without losing available history or invites",async()=>{
  for (const link of [undefined,"paired"]) {
    const at=Date.now(), room={...emptyRoom(),link,expires:at+DAY};
    transact(room,"send",packet(),env,at);
    room.expires=at+DAY;
    assert.ok(maintain(room,at+DAY));
    assert.equal(room.expires,null);
    assert.equal(room.items.length,1);
    assert.equal(nextAlarm(room),null);
    assert.equal(transact(room,"create",{},env,at+4000*DAY).response.status,409);
    assert.equal(transact(room,"send",packet(),env,at+4000*DAY).response.status,200);
  }
  const t=Date.now();
  for (const args of [{link:true},{ticket:packet()}]) {
    const {room}=transact(null,"create",args,env,t);
    room.expires=t+300000;
    assert.equal(maintain(room,t+300000),true);
    assert.equal(nextAlarm(room),null);
  }
  for (const group of [null,{}, {id:"abc",box:"abc"}]) {
    assert.equal(transact(null,"create",{group},env,t).response.status,400);
  }
});
