// The Mac and web clients use identical invites and encrypted envelopes.
import {roomKeys, random, seal, blackbox, pinSession, displayName, groupPacket, groupTitle} from "../public/crypto.mjs";
import {mkdirSync, writeFileSync, readFileSync, renameSync, chmodSync, unlinkSync, readdirSync} from "node:fs";
import {createCipheriv,createDecipheriv,randomBytes} from "node:crypto";
import {homedir} from "node:os";
import {join} from "node:path";

export const directory = join(homedir(),".local/share/cluster-workspace/terminal");
export const socketPath = join(directory,"chat.sock");
export const now = () => Date.now();

export function configuredOrigin() {
  const value = readFileSync(join(directory,"../control/relay-url"),"utf8").trim();
  if (!/^https:\/\/cluster-control-relay\.[a-z0-9-]+\.workers\.dev\/?$/.test(value))
    throw Error("Check the Cluster Control relay address.");
  return new URL(value).origin;
}

// The installed watcher gets its key only through the Mac agent's private pipe.
export function privateState(dir,key) {
  if (!Buffer.isBuffer(key) || key.length!==32) throw Error("Cove Blackbox is locked.");
  mkdirSync(dir,{mode:0o700,recursive:true});
  chmodSync(dir,0o700);
  const aad=name=>Buffer.from("Cove Blackbox · Relay v1 · "+name);
  function decrypt(name,value) {
    const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(value.iv,"base64url"));
    decipher.setAAD(aad(name));
    decipher.setAuthTag(Buffer.from(value.tag,"base64url"));
    return Buffer.concat([decipher.update(Buffer.from(value.box,"base64url")),decipher.final()]);
  }
  function write(name,record) {
    const json=Buffer.from(JSON.stringify(record));
    const iv=randomBytes(12),c=createCipheriv("aes-256-gcm",key,iv);
    c.setAAD(aad(name));
    const box=Buffer.concat([c.update(json),c.final()]);
    const envelope=JSON.stringify({blackbox:1,iv:iv.toString("base64url"),
      box:box.toString("base64url"),tag:c.getAuthTag().toString("base64url")});
    const path=join(dir,name),tmp=path+".tmp";
    writeFileSync(tmp,envelope,{mode:0o600,flush:true});
    // Never replace a usable record until the encrypted copy round-trips.
    if (!decrypt(name,JSON.parse(readFileSync(tmp,"utf8"))).equals(json))
      throw Error("Could not verify the local vault.");
    renameSync(tmp,path);
    json.fill(0);
  }
  function read(name) {
    let raw;
    try {raw=readFileSync(join(dir,name),"utf8");}
    catch (err) {if (err.code==="ENOENT") return; throw err;}
    try {
      const value=JSON.parse(raw);
      if (value.blackbox===1) return JSON.parse(decrypt(name,value).toString("utf8"));
      if ("blackbox" in value || (name==="rooms.json" ? !Array.isArray(value.rooms) :
        !(value.device && value.privateKey && value.reply))) throw Error();
      // Previous releases stored JSON in this private directory. Migrate once.
      write(name,value);
      return value;
    } catch {
      throw Error("Cove Blackbox could not open this record. The saved copy was left in place.");
    }
  }
  const pinFile=slot=>{
    if (!/^[A-Za-z0-9_-]+$/.test(slot)) throw Error("Invalid PIN slot.");
    return "pin-"+slot+".json";
  };
  const pins={
    json:true,
    load:slot=>read(pinFile(slot)),
    save:(slot,value)=>write(pinFile(slot),value),
    remove(slot,device) {
      if (pins.load(slot)?.device===device) unlinkSync(join(dir,pinFile(slot)));
    }
  };
  for (const name of readdirSync(dir)) {
    if (/^pin-[A-Za-z0-9_-]+\.json$/.test(name)) read(name);
  }
  return {pins,load:()=>read("rooms.json")??{rooms:[],alerts:true},
    save:state=>write("rooms.json",state)};
}

class RelayError extends Error {
  constructor(status) {
    super(status===410 ? "This invite is invalid or expired." :
      status===429 ? "Relay busy. Try again in a minute." : "Relay unavailable. Check the connection.");
    this.status = status;
  }
}

async function request(origin, room, action, args={}) {
  try {
    const res = await fetch(origin+"/api/"+action,{
      method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000),
      headers:{Authorization:"Bearer "+room.token,Origin:origin,"Content-Type":"application/json"},
      body:JSON.stringify({device:room.device,client:2,...(action==="create" && !args.ticket ? {suite:2} : {}),...(action==="sync" ? {history:true} : {}),...args})
    });
    if (!res.ok || !res.headers.get("content-type")?.startsWith("application/json"))
      throw new RelayError(res.status);
    return await res.json();
  } catch (e) {throw e instanceof RelayError ? e : new RelayError(0);}
}

// Keep only credentials, identifiers and delivery cursors across sessions.
// A fresh join baselines the entire current history. A restart resumes the cursor.
export class Rooms {
  constructor(origin, store, changed=()=>{}, incoming=()=>{}) {
    Object.assign(this,{origin,store,changed,incoming});
    this.list = new Map();
    this.alerts = true;
  }
  async restore() {
    const state = this.store.load();
    this.alerts = state.alerts !== false;
    this.name = state.name || "";
    if (state.origin && state.origin !== this.origin && state.rooms.length)
      throw Error("Saved rooms belong to a different relay.");
    for (const saved of state.rooms) {
      // Sync old records before removing them. The server can upgrade an old deadline.
      const r = await this.make(saved);
      this.list.set(r.label,r);
    }
    this.latest = this.list.has(state.latest) ? state.latest : this.list.keys().next().value;
    this.save();
  }
  save() {
    this.store.save({origin:this.origin, alerts:this.alerts,latest:this.latest,name:this.name,
      rooms:Array.from(this.list.values(),({seed,device,sender,name,expires,seen,link,group,permanent,ticketToken,suite}) =>
        ({seed,device,sender,name,expires,seen,link,group,permanent,ticketToken,suite}))});
  }
  async make(saved) {
    return {...saved,...await roomKeys(saved.seed),after:0,messages:[],next:0,failures:0};
  }
  rename(value,room) {
    const name=displayName(value);
    if (room) room.name=name;
    else {
      this.name=name;
      for (const r of this.list.values()) r.name=name;
    }
    this.save();
  }
  pin(input,invite) {
    if (invite && (invite.link || this.list.get(invite.label)!==invite))
      throw Error("Use /group to create a separate group first.");
    return pinSession((role,op,args)=>request(this.origin,role,op,args),input,invite?.seed,this.store.pins);
  }
  async connectDevice(seed) {
    const r=await this.make({seed,device:random(16),sender:random(16),name:this.name || "Mac"});
    const data=await request(this.origin,r,"sync",{after:0,activate:true});
    if (data.link!=="paired") throw Error("Get a new PIN to pair again.");
    await this.apply(r,data,true);
    this.list.set(r.label,r);
    this.latest=r.label;
    this.save();
    this.changed(r);
    return r;
  }
  async pair() {
    const r=await this.make({seed:random(32),device:random(16),sender:random(16),name:this.name || "Mac"});
    const ticketSeed=random(32);
    const ticket={...await roomKeys(ticketSeed),device:random(16)};
    const packet=await seal(ticket.key,{name:"Cluster Relay",sender:"pair",text:r.seed});
    await request(this.origin,r,"create",{link:true});
    const data=await request(this.origin,r,"sync",{after:0});
    if (data.link!=="pending") throw Error("This relay needs the device pairing update.");
    try {await request(this.origin,ticket,"create",{ticket:packet});}
    catch (err) {
      await request(this.origin,r,"disconnect",{cancel:true}).catch(()=>{});
      throw err;
    }
    r.ticketToken=ticket.token;
    await this.apply(r,data,true);
    this.list.set(r.label,r);
    this.save();
    this.changed(r);
    return {room:r,url:this.origin+"/#pair="+ticketSeed};
  }
  async disconnect(r,cancel=false) {
    if (r.link) {
      try {await request(this.origin,r,"disconnect",{cancel});}
      catch (err) {if (err.status!==410) throw err;}
      // A revoked QR invite should not leave a permanent unclaimed ticket.
      if (r.ticketToken) await request(this.origin,{device:r.device,token:r.ticketToken},"claim").catch(()=>{});
    }
    this.remove(r);
  }
  async join(link,group) {
    let seed;
    if (link === undefined) seed = random(32);
    else {
      const prefix = this.origin+"/#join=";
      if (!link.startsWith(prefix)) throw Error("Paste the full private invite for this relay.");
      seed = link.slice(prefix.length);
    }
    const sender = random(16);
    const r = await this.make({seed,device:random(16),sender,name:this.name || "Guest "+sender.slice(0,4)});
    if (this.list.has(r.label)) return this.list.get(r.label);
    if (link === undefined) await request(this.origin,r,"create",group ? {group:await groupPacket(r.key,group)} : {});
    const result = await request(this.origin,r,"sync",{after:0});
    if (result.link) throw Error("Use a new PIN or QR code to pair devices.");
    // Older relays support multi-person links but do not return encrypted titles.
    if (group && !result.group) r.group=displayName(group);
    // Never notify for the messages already present when accepting an invite.
    await this.apply(r,result,true);
    this.list.set(r.label,r);
    this.latest = r.label;
    this.save();
    this.changed(r);
    return r;
  }
  remove(r) {
    if (this.list.get(r.label)!==r) return;
    this.list.delete(r.label);
    if (this.latest===r.label) this.latest = this.list.keys().next().value;
    this.save();
    this.changed(r);
  }
  async apply(r,data,initial=false) {
    if (!Number.isSafeInteger(data.expires) || !Array.isArray(data.items) || data.items.length>200)
      throw new RelayError(0);
    if (r.suite && r.suite!==(data.suite??1)) throw Error("Room encryption changed. Reopen Relay.");
    if (!r.vault) r.vault=await blackbox(r.seed,data.suite);
    r.suite=r.vault.suite;
    const lines = [];
    let last = r.after, count = 0;
    for (const item of data.items) {
      if (!Number.isSafeInteger(item.seq) || item.seq<=last) continue;
      last = item.seq;
      try {
        const msg = await r.vault.decrypt(item);
        const mine = msg.sender===r.sender;
        lines.push({seq:last,at:item.at,name:msg.name,text:msg.text,mine});
        if (!initial && last>r.seen && !mine) count++;
      } catch {
        lines.push({seq:last,at:item.at,invalid:true});
      }
    }
    if (!initial && this.list.get(r.label)!==r) return;
    const group=data.group ? await groupTitle(r.key,data.group) : r.group || "";
    if (!initial && this.list.get(r.label)!==r) return;
    const keep=m=>m.seq>=data.first && (data.recentFrom===undefined || m.seq<=data.savedThrough || m.seq>=data.recentFrom);
    const expired = r.messages.some(m=>!keep(m));
    const updated = r.group!==group || expired || r.failures || lines.length || r.expires!==data.expires || !r.ready || r.link!==data.link;
    r.link=data.link;
    if (r.link!=="pending") delete r.ticketToken;
    r.group=group;
    r.permanent=!!data.permanent;
    r.ready = true;
    r.failures = 0;
    r.expires = data.expires;
    r.messages = r.messages.concat(lines).filter(keep).slice(-200);
    r.savedThrough=data.savedThrough;
    r.after = last;
    r.seen = Math.max(r.seen || 0,last);
    if (initial || !updated) return;
    if (count && this.alerts) this.latest = r.label;
    this.save();
    this.changed(r);
    if (count && this.alerts) this.incoming(r,count);
  }
  async sync(r) {
    if (r.syncing) {r.again=true;return;}
    r.syncing = true;
    try {
      const data = await request(this.origin,r,"sync",{after:r.after});
      await this.apply(r,data);
    } catch (e) {
      if (e.status===410) return this.remove(r);
      r.failures++;
      if (r.failures===1) this.changed(r);
    } finally {
      r.syncing = false;
      // Stay within the shared 240 requests/minute/IP limit even with many rooms.
      const interval = Math.max(3000,this.list.size*500);
      r.next = r.again ? 0 : now()+Math.max(interval,Math.min(60000,3000*2**r.failures));
      r.again = false;
    }
  }
  async send(r,text) {
    if (r.link==="pending") throw Error("Scan the QR code on the other device first.");
    if (!r.vault) throw Error("Wait for the encrypted room to connect.");
    if (r.sending) throw Error("A send is in progress.");
    if (!text || text.length>2000) throw Error("Use 1 to 2,000 characters.");
    r.sending = true;
    try {
      if (r.retry?.text!==text || r.retry?.name!==r.name) {
        r.retry={text,name:r.name,packet:await r.vault.encrypt({sender:r.sender,name:r.name,text})};
      }
      await request(this.origin,r,"send",r.retry.packet);
      r.retry=null;
      r.next=0;
      if (r.syncing) r.again=true;
    } catch (e) {
      if (e.status===410) this.remove(r);
      throw e;
    } finally {r.sending=false;}
  }
}
