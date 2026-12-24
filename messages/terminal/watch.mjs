import {listenForLab} from "./lab.mjs";
import {createServer} from "node:net";
import {createInterface} from "node:readline";
import {chmodSync,unlinkSync,writeFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {Rooms,configuredOrigin,directory,privateState,socketPath,now} from "./rooms.mjs";

export async function watch({origin,dir,path,notify,copy,open=true,vaultKey}) {
  const clients = new Set();
  let status="Checking…", launch, pending, joining=false, pairing;
  function finishLaunch(ok) {
    if (!launch) return;
    clearTimeout(launch.timeout);
    launch.resolve(ok);
    launch=undefined;
    pending=undefined;
  }
  // The launcher gets success only after a new, interactive chat has drawn.
  // A status probe or a stale background client cannot acknowledge the launch.
  function requestTerminal(id=rooms.latest) {
    if (!open) return Promise.resolve(false);
    pending=id;
    if (launch) return launch.promise;
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    launch={promise,resolve,timeout:setTimeout(()=>finishLaunch(false),8500)};
    notify({action:"open"});
    return promise;
  }
  const send=(client,data)=>client.write(JSON.stringify(data)+"\n");
  function state(client) {
    const r = rooms.list.get(client.room);
    const p=client.pin;
    if (!r) client.room=undefined;
    send(client,{type:"state",alerts:rooms.alerts,status,selected:client.room,name:rooms.name,
      pairing:p && {owner:!!p.pin,groupInvite:!!p.pin && p.groupInvite,pin:p.match ? undefined : p.pin,match:p.match,expires:p.expires,approved:p.approved},
      rooms:Array.from(rooms.list.values(), r=>({
        id:r.label,name:r.name,group:r.group,suite:r.vault?.suite,permanent:r.permanent,expires:r.expires,link:r.link,offline:!!r.failures,ready:r.ready
      })),savedThrough:r?.savedThrough,messages:r?.messages || []});
  }
  function show(id,count=0) {
    if (!rooms.list.has(id)) id=rooms.latest;
    const active=Array.from(clients).filter(c=>c.ready && c.writable);
    if (active.length) {
      for (const c of active) send(c,{type:"focus",id,count});
      notify({action:"focus"});
    } else void requestTerminal(id);
  }
  const rooms=new Rooms(origin,privateState(dir,vaultKey),r=>{
    for (const c of clients) state(c);
    if (pairing===r.label && (r.link==="paired" || !rooms.list.has(pairing))) {
      pairing=undefined;
      notify({action:"dismissPair"});
      if (rooms.list.has(r.label)) {
        rooms.latest=r.label;
        rooms.save();
        show(r.label);
      }
    }
  },(r,count)=>{
    notify({action:"incoming",id:r.label,count});
    show(r.label,count);
  });
  await rooms.restore();

  async function pollPin(client) {
    const p=client.pin;
    if (!p || client.checking || client.approving || client.nextPoll>now()) return;
    client.checking=true;
    try {
      const match=p.match;
      const seed=await p.poll();
      if (p!==client.pin) return;
      if (seed) {
        client.finishing=true;
        const room=p.groupInvite ? await rooms.join(origin+"/#join="+seed) : await rooms.connectDevice(seed);
        client.room=room.label;
        client.pin=undefined;
        state(client);
      } else if (match!==p.match) state(client);
    } catch (err) {
      if (p!==client.pin || client.approving) return;
      if (!client.finishing && (err.status===0 || err.status===429 || err.status>=500)) {
        client.nextPoll=now()+8000;
        return;
      }
      client.pin=undefined;
      state(client);
      send(client,{type:"notice",message:err.message});
    } finally {
      client.nextPoll=Math.max(client.nextPoll,now()+1400);
      client.checking=client.finishing=false;
    }
  }

  async function command(client,{op,id,text}) {
    const r=rooms.list.get(client.room);
    if (client.starting || client.approving || client.finishing) throw Error("Pairing in progress.");
    if (op==="join" && text?.startsWith(origin+"/#request=")) {
      text=text.slice((origin+"/#request=").length);
      if (!/^\d{8}$/.test(text)) throw Error("Invalid request link.");
      op="connect";
    }
    if (client.pin && op==="copy" && client.pin.pin && client.pin.groupInvite && !client.pin.match) {
      copy(origin+"/#request="+client.pin.pin.replace(" ",""));
      return "Approval link copied. Compare labels and type /approve.";
    }
    if (client.pin && !["approve","cancel","later"].includes(op)) throw Error("Finish pairing or type /cancel first.");
    switch(op) {
      case "name":
        rooms.rename(text);
        for (const c of clients) state(c);
        return "Name saved for all current and future chats on this Mac.";
      case "pin":
      case "invite":
      case "connect":
        if (op==="invite" && (!r || r.label!==id || r.link)) throw Error("Open a group or create one with /group first.");
        if (op==="connect" && !text) throw Error("Enter the PIN on the other device.");
        client.starting=true;
        try {
          client.pin=await rooms.pin(op==="connect" ? text : undefined,op==="invite" ? r : undefined);
          if (client.destroyed) return;
          client.nextPoll=0;
          state(client);
        } finally {client.starting=false;}
        return;
      case "approve":
        if (!client.pin?.pin || !client.pin.match) throw Error("Wait for matching labels.");
        client.approving=true;
        try {
          const p=client.pin;
          await p.approve();
          if (p.groupInvite) client.pin=undefined;
          state(client);
          if (p.groupInvite) return "Invite approved. Use /invite again for the next person.";
        } finally {client.approving=false;}
        return;
      case "later": {
        const p=client.pin;
        if (!p) throw Error("No PIN in progress.");
        if (client.checking && !p.pin) throw Error("Checking approval. Try again in a moment.");
        client.pin=undefined;
        state(client);
        return "PIN saved. Resume with "+(p.pin ? p.groupInvite ? "/invite in this room." : "/pin." : "/connect and the same PIN.");
      }
      case "cancel":
        if (!client.pin) throw Error("No pairing in progress.");
        if (client.pin.approved) throw Error("Already approved. Use /forget once connected.");
        try {await client.pin.cancel();} catch(e) {if(e.status!==410) throw e;}
        client.pin=undefined;
        state(client);
        return "Pairing cancelled.";
      case "launch":
        if (!await requestTerminal()) throw Error("Chat did not open. Run messages at a Mac Terminal prompt.");
        return;
      case "select":
        if (!rooms.list.has(id)) throw Error("Choose a room from /rooms.");
        client.room=id;
        rooms.latest=id;
        rooms.save();
        state(client);
        return;
      case "pair":
        if (joining) throw Error("A connection is already opening.");
        joining=true;
        try {
          const previous=rooms.list.get(pairing);
          if (previous?.link==="pending") await rooms.disconnect(previous,true);
          const {room,url}=await rooms.pair();
          pairing=room.label;
          notify({action:"pair",url,id:pairing,permanent:room.permanent});
          return "Scan the QR code with the other device. "+(room.permanent ? "Single use, no time limit." : "Expires in five minutes.");
        } finally {joining=false;}
      case "new":
      case "group":
      case "join":
        if (joining) throw Error("A room is already opening.");
        joining=true;
        try {
          if (op==="join" && !text) throw Error("Paste a private room invite.");
          if (op==="group" && !text?.trim()) throw Error("Give your group a name.");
          const next=await rooms.join(op==="join" ? text : undefined,op==="group" ? text : undefined);
          client.room=next.label;
          rooms.latest=next.label;
          rooms.save();
          state(client);
          if (op==="group" && !next.permanent) return "Group created. Older relay · local title, shared /copy link, timed room.";
          if (op==="group") return "Group created. Use /invite for a PIN per person or /copy for a link.";
          return op==="new" ? "Room created. Use /copy to invite someone privately." : "Room opened.";
        } finally {joining=false;}
      case "alerts":
        if (!["on","off"].includes(text)) throw Error("Use /alerts on or /alerts off.");
        rooms.alerts=text==="on";
        rooms.save();
        if (rooms.alerts) notify({action:"permission"});
        else notify({action:"clear"});
        for (const c of clients) state(c);
        return rooms.alerts ? "Watching all rooms. Incoming messages open Terminal." : "Notifications and automatic opening are off.";
      case "test":
        if (!rooms.alerts) throw Error("First use /alerts on.");
        notify({action:"test"});
        show(client.room);
        return "Local alert test. No message was sent.";
    }
    if (!r || r.label!==id) throw Error("Open a room first with /new, /join or /rooms.");
    switch(op) {
      case "send":
        await rooms.send(r,text);
        return;
      case "alias":
        rooms.rename(text,r);
        for (const c of clients) if (c.room===id) state(c);
        return "Display name changed for this room.";
      case "copy":
        if (r.link) throw Error("Use /pair for a separate connection to another device.");
        copy(origin+"/#join="+r.seed);
        return "Invite copied. Anyone with the link can read and send messages.";
      case "forget":
        await rooms.disconnect(r);
        if (r.link) return "Disconnected on both devices.";
        return "Room removed from this Mac.";
      default: throw Error("Unknown command. Type /help.");
    }
  }
  const server=createServer(client=>{
    client.room=pending || rooms.latest;
    const attachedDuring=launch;
    clients.add(client);
    client.on("close",()=>{clients.delete(client);});
    client.on("error",()=>client.destroy());
    state(client);
    notify({action:"status"});
    const reader=createInterface({input:client,crlfDelay:Infinity});
    reader.on("error",()=>client.destroy());
    reader.on("line",async line=>{
      let request;
      try {
        request=JSON.parse(line);
        if (request.op==="ready") {
          client.ready=true;
          if (launch && attachedDuring===launch) finishLaunch(true);
          return;
        }
        const message=await command(client,request);
        send(client,{type:"done",request:request.n,message});
      } catch(e) {
        const safe = e.code || e instanceof SyntaxError ? "Action failed. Check the local chat service." : e.message;
        send(client,{type:"done",request:request?.n,error:safe});
      }
    });
  });
  try {unlinkSync(path);} catch(e) {if (e.code!=="ENOENT") throw e;}
  await new Promise((resolve,reject)=>server.once("error",reject).listen(path,resolve));
  chmodSync(path,0o600);
  const tick=()=>{
    for (const client of clients) if (client.pin) void pollPin(client);
    for (const r of rooms.list.values()) {
      if (!r.syncing && r.next<=now() && (clients.size || rooms.alerts || r.link==="pending")) void rooms.sync(r);
    }
  };
  const timer=setInterval(tick,400);
  tick();
  return {
    rooms,requestTerminal,
    handle(event) {
      if (event.action==="cancelPair" && event.value===pairing) {
        const r=rooms.list.get(pairing);
        if (r?.link==="pending") void rooms.disconnect(r,true).catch(()=>{r.next=0;});
      }
      if (event.action==="show") show(event.id);
      if (event.action==="failed") finishLaunch(false);
      if (event.action==="status") {
        status=event.value;
        writeFileSync(join(dir,"status.json"),JSON.stringify({status,alerts:rooms.alerts}),{mode:0o600});
        for (const c of clients) state(c);
      }
    },
    close() {
      clearInterval(timer);
      finishLaunch(false);
      for (const c of clients) c.destroy();
      server.close();
    }
  };
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const reader=createInterface({input:process.stdin});
  const events=reader[Symbol.asyncIterator]();
  const initial=await events.next();
  if (initial.done) process.exit(1);
  const unlock=JSON.parse(initial.value);
  if (unlock.action!=="unlock" || typeof unlock.value!=="string") process.exit(1);
  const vaultKey=Buffer.from(unlock.value,"base64");
  initial.value=unlock.value="";
  const service=await watch({
    vaultKey,origin:configuredOrigin(),dir:directory,path:socketPath,
    notify:event=>process.stdout.write(JSON.stringify(event)+"\n"),
    copy:link=>{
      if (spawnSync("/usr/bin/pbcopy",[],{input:link}).status!==0) throw Error("Could not copy the invite.");
    }
  });
  writeFileSync(join(directory,"blackbox-status.json"),JSON.stringify({pid:process.pid,version:2}),{mode:0o600});
  const stopLab=listenForLab(()=>service.requestTerminal());
  process.stdout.write(JSON.stringify({action:service.rooms.alerts ? "permission" : "status"})+"\n");
  for await (const line of events) service.handle(JSON.parse(line));
  stopLab();
  service.close();
  vaultKey.fill(0);
  process.exit();
}
