import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createConnection} from "node:net";
import {createInterface} from "node:readline";
import {mkdtempSync,readFileSync,statSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {localServer} from "../local.mjs";
import {roomKeys,random,seal,unseal} from "../public/crypto.mjs";
import {Rooms} from "../terminal/rooms.mjs";
import {watch,privateState} from "./test-vault.mjs";
import {deliveryStatus} from "../terminal/connection.mjs";
import {clean,desktopApp} from "../terminal/chat.mjs";
import {homedir} from "node:os";

test("notification permission alone cannot imply a room is connected",()=>{
  const state={alerts:true,status:"On",rooms:[]};
  assert.match(deliveryStatus(state),/No rooms are being watched.*\/join.*Copy invite/);
  assert.doesNotMatch(deliveryStatus(state),/Alerts On/);
  state.rooms=[{ready:true,name:"private name"},{ready:true,offline:true},{ready:false}];
  assert.match(deliveryStatus(state),/Saved rooms: 3\. Connected: 1\. Alerts On/);
  assert.doesNotMatch(deliveryStatus(state),/private name/);
});

test("desktop launchers resolve only fixed Mac app names",()=>{
  assert.equal(desktopApp("cove"),join(homedir(),"Applications","Cove.app"));
  assert.equal(desktopApp("ceberus"),desktopApp("cerberus"));
  assert.equal(desktopApp("cerberus"),join(homedir(),"Applications","Cerberus Discovery Lab.app"));
  for (const input of ["","open","cove /tmp/file","../","__proto__","https://example.org"]) assert.equal(desktopApp(input),null);
});

async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"chat-test-"));
  const {server}=localServer();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  t.after(()=>{server.close();server.closeAllConnections();rmSync(dir,{recursive:true,force:true});});
  return {dir,origin,path:join(dir,"chat.sock")};
}

test("existing invite, both directions, history, authentication, restart, alerts and forget",async t=>{
  const {origin,dir}=await fixture(t);
  const seed=random(32),device=random(16),sender=random(16);
  const {key,token}=await roomKeys(seed);
  const api=async(op,args={})=>{
    const res=await fetch(origin+"/api/"+op,{method:"POST",
      headers:{origin,Authorization:"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({device,...args})});
    assert.equal(res.status,200);
    return res.json();
  };
  const send=async text=>api("send",await seal(key,{sender,name:"Browser",text}));
  await api("create");
  await send("old text");
  const received=[];
  const load=async()=>{
    const rooms=new Rooms(origin,privateState(dir),()=>{},(r,count)=>received.push(count));
    await rooms.restore();
    return rooms;
  };
  const client=await load();
  const invite=origin+"/#join="+seed;
  await assert.rejects(client.join("https://other.invalid/#join="+seed));
  const r=await client.join(invite);
  assert.equal(r.messages[0].text,"old text");
  assert.equal(await client.join(invite),r);
  assert.deepEqual(received,[]);
  await client.send(r,"terminal reply");
  await client.sync(r);
  assert.equal(r.messages.at(-1).mine,true);
  assert.deepEqual(received,[]);
  const data=await api("sync",{after:1});
  assert.equal((await unseal(key,data.items[0])).text,"terminal reply");
  await send("new private text");
  await send("second new");
  await api("send",{id:random(12),box:random(40)});
  await client.sync(r);
  await client.sync(r);
  assert.deepEqual(received,[2]);
  assert.equal(r.messages.at(-1).invalid,true);
  const file=join(dir,"rooms.json");
  assert.equal(statSync(file).mode&0o777,0o600);
  assert.equal(statSync(dir).mode&0o777,0o700);
  assert.doesNotMatch(readFileSync(file,"utf8"),/old text|terminal reply|new private text/);
  await send("while disconnected");
  const again=await load();
  const restored=again.list.get(r.label);
  await again.sync(restored);
  assert.deepEqual(received,[2,1]);
  again.alerts=false;
  await send("quiet");
  await again.sync(restored);
  assert.deepEqual(received,[2,1]);
  again.remove(restored);
  assert.equal((await load()).list.size,0);
  assert.ok(!readFileSync(file,"utf8").includes(seed));
});

test("private socket, focus attached chat, launch when closed, suppress duplicate launches",async t=>{
  const config=await fixture(t);
  const events=[];
  let copied;
  const service=await watch({...config,notify:e=>events.push(e),copy:link=>copied=link});
  try {
    assert.equal(statSync(config.path).mode&0o777,0o600);
    const socket=createConnection(config.path);
    const packets=createInterface({input:socket})[Symbol.asyncIterator]();
    async function read(type) {
      for (;;) {
        const data=JSON.parse((await packets.next()).value);
        if (data.type===type) return data;
      }
    }
    const command=async (op,params={})=>{
      socket.write(JSON.stringify({op,...params})+"\n");
      const result=await read("done");
      assert.equal(result.error,undefined);
    };
    assert.equal((await read("state")).alerts,true);
    socket.write('{"op":"ready"}\n');
    await command("new");
    const id=service.rooms.latest;
    const r=service.rooms.list.get(id);
    await command("name",{id,text:"Terminal"});
    await command("copy",{id});
    const peer=new Rooms(config.origin,privateState(join(config.dir,"peer")));
    await peer.restore();
    const other=await peer.join(copied);
    await peer.send(other,"message one");
    await service.rooms.sync(r);
    assert.equal((await read("focus")).id,id);
    assert.deepEqual(events.map(e=>e.action),["status","incoming","focus"]);
    await command("send",{id,text:"answer"});
    await peer.sync(other);
    assert.equal(other.messages.at(-1).name,"Terminal");
    assert.equal(other.messages.at(-1).text,"answer");
    await command("alerts",{text:"off"});
    await peer.send(other,"muted");
    await service.rooms.sync(r);
    assert.equal(events.at(-1).action,"clear");
    await command("alerts",{text:"on"});
    socket.end();
    await once(socket,"close");
    await new Promise(resolve=>setTimeout(resolve,30));
    await peer.send(other,"closed");
    await service.rooms.sync(r);
    await peer.send(other,"closed again");
    await service.rooms.sync(r);
    assert.deepEqual(events.slice(-3).map(e=>e.action),["incoming","open","incoming"]);
    assert.ok(!JSON.stringify(events).includes("message one"));
  } finally {service.close();}
});

test("Mac pairing passes a one-use code to the panel only and selects the connected device",async t=>{
  const config=await fixture(t), events=[];
  const service=await watch({...config,notify:event=>events.push(event),copy:()=>assert.fail("copied link")});
  const socket=createConnection(config.path);
  const reader=createInterface({input:socket})[Symbol.asyncIterator]();
  const read=async type=>{
    for (;;) {
      const line=(await reader.next()).value;
      assert.ok(!line.includes("#pair="));
      const message=JSON.parse(line);
      if (message.type===type) return message;
    }
  };
  try {
    await read("state");
    socket.write('{"op":"ready"}\n{"op":"pair"}\n');
    assert.ok(!(await read("done")).error);
    const pair=events.find(e=>e.action==="pair");
    const secret=new URL(pair.url).hash.slice(6);
    const code=await roomKeys(secret);
    const device=random(16);
    const call=(room,op,args={})=>fetch(config.origin+"/api/"+op,{
      method:"POST",headers:{origin:config.origin,Authorization:"Bearer "+room.token,"Content-Type":"application/json"},
      body:JSON.stringify({device,...args})
    });
    const claims=await Promise.all([call(code,"claim"),call(code,"claim")]);
    assert.deepEqual(claims.map(r=>r.status).sort(),[200,410]);
    const seed=(await unseal(code.key,await claims.find(r=>r.ok).json())).text;
    const other=await roomKeys(seed);
    assert.equal(other.label,pair.id);
    assert.equal((await call(other,"sync",{after:0,activate:true,client:2})).status,200);
    const r=service.rooms.list.get(pair.id);
    await service.rooms.sync(r);
    assert.equal((await read("focus")).id,pair.id);
    assert.ok(events.some(e=>e.action==="dismissPair"));
    assert.ok(!readFileSync(join(config.dir,"rooms.json"),"utf8").includes(secret));
    socket.write(JSON.stringify({op:"select",id:pair.id})+"\n");
    await read("done");
    socket.write(JSON.stringify({op:"copy",id:pair.id})+"\n");
    assert.match((await read("done")).error,/pair/);
    await service.rooms.disconnect(r);
    assert.equal((await call(other,"sync",{after:0})).status,410);
  } finally {socket.destroy();service.close();}
});

test("PIN stays on its requesting socket and cancellation invalidates it", {timeout:8000},async t=>{
  const config=await fixture(t);
  const service=await watch({...config,notify:()=>{},copy:()=>{},open:false});
  const socket=createConnection(config.path);
  const read=createInterface({input:socket})[Symbol.asyncIterator]();
  const next=async()=>JSON.parse((await read.next()).value);
  const other=createConnection(config.path);
  const otherReader=createInterface({input:other})[Symbol.asyncIterator]();
  try {
    await next();
    socket.write('{"op":"pin"}\n');
    const {pairing}=await next();
    assert.ok(pairing.pin && pairing.owner && !pairing.match);
    assert.equal((await next()).type,"done");
    service.handle({action:"status",value:"On"});
    assert.ok((await next()).pairing.pin===pairing.pin);
    for (let i=0;i<2;i++) assert.ok(!JSON.parse((await otherReader.next()).value).pairing);
    const peer=await service.rooms.pin(pairing.pin);
    assert.ok((await next()).pairing.match===peer.match);
    socket.write('{"op":"cancel"}\n');
    assert.ok(!(await next()).pairing);
    assert.equal((await next()).type,"done");
    await assert.rejects(peer.poll(),/PIN/);
    await assert.rejects(service.rooms.pin(pairing.pin),/PIN/);
    assert.equal(service.rooms.list.size,0);
  } finally {socket.destroy();other.destroy();service.close();}
});

test("untrusted names and messages cannot write terminal escape sequences",()=>{
  assert.doesNotMatch(clean("\x1b]52;c;dGVzdA==\x07\r\n\x9b31m\u202e"),/[\p{Cc}\u202e]/u);
  assert.equal(clean("Hi 👋"),"Hi 👋");
});

test("interactive Terminal input, paste, send, incoming message during draft, and exit", {timeout:15000}, async t=>{
  const {spawn}=await import("node:child_process");
  const config=await fixture(t);
  const options={...config,notify:()=>{},copy:()=>{},open:false};
  let service=await watch(options);
  // Darwin script(1) expects a pipe or tty, while Node provides a socketpair.
  const client=spawn("/bin/bash",["-c",'cat | /usr/bin/script -q /dev/null "$@"',"chat-test",process.execPath,"--input-type=module","-e",
    'import {chat} from "./terminal/chat.mjs"; process.stdout.columns=80; process.stdout.rows=24; chat('+JSON.stringify(config.path)+');'],
    {cwd:new URL("..",import.meta.url),env:{...process.env,TERM:"xterm-256color"}});
  let screen="";
  client.stderr.on("data",chunk=>{screen+=chunk;});
  client.stdout.setEncoding("utf8");
  client.stdout.on("data",chunk=>{screen=(screen+chunk).slice(-12000);});
  const wait=async text=>{
    for (let i=0;i<100;i++) {
      if (screen.includes(text)) {screen="";return;}
      await new Promise(r=>setTimeout(r,25));
    }
    throw Error("Terminal did not render "+text+" / "+JSON.stringify(screen.slice(-500)));
  };
  try {
    await wait("No rooms joined");
    // A second device created a room and sent a message before this Mac connected.
    const sender=new Rooms(config.origin,privateState(join(config.dir,"sender")));
    await sender.restore();
    const original=await sender.join();
    await sender.send(original,"sent before join");
    client.stdin.write("/join\r");
    await wait("Invite › ");
    client.stdin.write("\x1b[200~"+config.origin+"/#join="+original.seed+"\x1b[201~");
    await wait("••••");
    client.stdin.write("\r");
    await wait("Loaded 1 earlier message.");
    assert.equal(service.rooms.list.get(original.label).messages[0].text,"sent before join");
    await sender.send(original,"after pairing");
    await service.rooms.sync(service.rooms.list.get(original.label));
    await wait("  after pairing");
    client.stdin.write("/forget\r");
    await wait("Remove this room?");
    client.stdin.write("yes\r");
    await wait("No rooms joined");
    client.stdin.write("/new\r");
    await wait("Room created");
    const first=service.rooms.list.get(service.rooms.latest);
    client.stdin.write("one two\r");
    await wait("  one two");
    assert.equal(first.messages.length,1);
    const second=await service.rooms.join();
    const peer=new Rooms(config.origin,privateState(join(config.dir,"second")));
    await peer.restore();
    const other=await peer.join(config.origin+"/#join="+second.seed);
    client.stdin.write("\x1b[200~draft\n/quit\x1b[201~");
    await wait("draft /quit");
    await peer.send(other,"outside room");
    await service.rooms.sync(second);
    await wait("New message in room 2");
    client.stdin.write("\r");
    await wait("  draft /quit");
    assert.equal(first.messages.at(-1).text,"draft /quit");
    client.stdin.write("/open 2\r");
    await wait("  outside room");
    client.stdin.write("draft during restart");
    await wait("draft during restart");
    service.close();
    await wait("Reconnecting to chat");
    await new Promise(r=>setTimeout(r,450));
    service=await watch(options);
    await wait("Connected.");
    client.stdin.write("\r");
    await wait("  draft during restart");
    await peer.sync(other);
    assert.equal(other.messages.filter(m=>m.text==="draft during restart").length,1);
    client.stdin.write("/quit\r");
    await wait("Chat closed.");
  } finally {client.stdin.end();client.kill();service.close();}
});

test("launch waits for a fresh rendered screen, coalesces requests and recovers from failure",async t=>{
  const config=await fixture(t);
  const events=[];
  const service=await watch({...config,notify:e=>events.push(e.action),copy:()=>{}});
  const old=createConnection(config.path);
  await once(old,"data");
  try {
    const first=service.requestTerminal();
    old.write('{"op":"ready"}\n');
    let acknowledged=false;
    first.then(()=>acknowledged=true);
    const fresh=createConnection(config.path);
    await once(fresh,"data");
    assert.equal(acknowledged,false);
    const again=service.requestTerminal();
    assert.equal(events.filter(e=>e==="open").length,1);
    fresh.write('{"op":"ready"}\n');
    assert.equal(await first,true);
    assert.equal(await again,true);
    fresh.destroy();
    const failed=service.requestTerminal();
    service.handle({action:"failed"});
    assert.equal(await failed,false);
    assert.equal(events.filter(e=>e==="open").length,2);
  } finally {old.destroy();service.close();}
});

test("Terminal profile changes before joining, across all rooms, on restart and on later PIN joins",async t=>{
  const config=await fixture(t);
  const service=await watch({...config,open:false,notify:()=>{}});
  const socket=createConnection(config.path);
  const reader=createInterface({input:socket})[Symbol.asyncIterator]();
  async function request(op,text,id) {
    socket.write(JSON.stringify({op,text,id})+"\n");
    for (;;) {
      const response=JSON.parse((await reader.next()).value);
      if (response.type==="done") return response;
    }
  }
  try {
    assert.equal((await request("name","My Name")).error,undefined);
    assert.ok((await request("name","Bad\nvalue")).error);
    assert.equal((await request("group","Study group")).error,undefined);
    const r=service.rooms.list.get(service.rooms.latest);
    assert.equal(r.name,"My Name");
    assert.equal(r.group,"Study group");
    const second=await service.rooms.join();
    assert.equal((await request("name","New Name")).error,undefined);
    assert.equal(second.name,"New Name");
    assert.equal(r.name,"New Name");
    await request("alias","Alias",r.label);
    const restored=new Rooms(config.origin,privateState(config.dir));
    await restored.restore();
    assert.equal(restored.name,"New Name");
    assert.equal(restored.list.get(r.label).name,"Alias");
    assert.equal((await restored.join()).name,"New Name");
    assert.equal((await restored.pair()).room.name,"New Name");
  } finally {socket.destroy();service.close();}
});

test("three members, fresh PIN per join, shared encrypted name and history, independent leave",async t=>{
  const {origin,dir}=await fixture(t);
  const person=async name=>{
    const client=new Rooms(origin,privateState(join(dir,name)));
    await client.restore();
    client.rename(name);
    return client;
  };
  const host=await person("One"), two=await person("Two"), three=await person("Three");
  const group=await host.join(undefined,"Chess Club");
  const link=origin+"/#join="+group.seed;
  for (const person of [two,three]) {
    const owner=await host.pin(undefined,group);
    const guest=await person.pin(owner.pin);
    await owner.poll();
    assert.equal(owner.match,guest.match);
    assert.equal(await guest.poll(),undefined);
    await owner.approve();
    assert.equal(await guest.poll(),group.seed);
    assert.equal(guest.groupInvite,true);
    await assert.rejects(guest.poll());
    const room=await person.join(link);
    assert.equal(room.label,group.label);
    assert.equal(room.group,"Chess Club");
    assert.equal(room.permanent,true);
    assert.equal(room.link,undefined);
    await person.send(room,"Hello "+person.name);
  }
  await host.send(group,"Welcome");
  for (const client of [host,two,three]) {
    const r=client.list.get(group.label);
    await client.sync(r);
    assert.deepEqual(r.messages.map(m=>m.name),["Two","Three","One"]);
    assert.equal(r.messages.filter(m=>m.mine).length,1);
  }
  await two.disconnect(two.list.get(group.label));
  await host.send(group,"Still here");
  await three.sync(three.list.get(group.label));
  assert.equal(three.list.get(group.label).messages.at(-1).text,"Still here");
  const pair=await host.pair();
  assert.throws(()=>host.pin(undefined,pair.room),/separate group/);
});

test("pending PIN survives restarts on both sides and approval still requires the matching label",async t=>{
  const {origin,dir}=await fixture(t);
  const load=async who=>{
    const r=new Rooms(origin,privateState(join(dir,who)));
    await r.restore();
    return r;
  };
  const host=await load("host"), guest=await load("guest");
  const room=await host.join(undefined,"Keep");
  const original=await host.pin(undefined,room);
  assert.equal(original.expires,null);
  const file=join(dir,"host","pin-group-"+room.label+".json");
  assert.equal(statSync(file).mode&0o777,0o600);
  const peer=await guest.pin(original.pin);
  const back=await load("host"), other=await load("guest");
  const resumed=await back.pin(undefined,back.list.get(room.label));
  assert.ok(resumed.pin===original.pin);
  const again=await other.pin(resumed.pin);
  await assert.rejects(resumed.approve(),/matching label/);
  await resumed.poll();
  assert.ok(resumed.match===peer.match && peer.match===again.match);
  await resumed.approve();
  assert.throws(()=>statSync(file),{code:"ENOENT"});
  assert.ok(await again.poll()===room.seed);
  await assert.rejects(other.pin(original.pin),/PIN/);
});

test("cancelling a pending QR pairing revokes its ticket and room across restarts",async t=>{
  const {origin,dir}=await fixture(t);
  const host=new Rooms(origin,privateState(dir));
  const {room,url}=await host.pair();
  const ticket=await roomKeys(url.split("#pair=")[1]);
  const other=new Rooms(origin,privateState(dir));
  await other.restore();
  await other.disconnect(other.list.get(room.label),true);
  for (const [token,op] of [[room.token,"sync"],[ticket.token,"claim"]]) {
    const result=await fetch(origin+"/api/"+op,{method:"POST",
      headers:{origin,authorization:"Bearer "+token,"content-type":"application/json"},
      body:JSON.stringify({device:random(16),after:0})});
    assert.equal(result.status,410);
  }
});
