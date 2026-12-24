// Invite fragments contain one random room seed. Only the derived routing
// credential leaves the browser. Domain separation keeps it out of AES.
export const encode = data => btoa(String.fromCharCode(...new Uint8Array(data)))
  .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const decode = text => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")),
  c => c.charCodeAt(0));
export const random = n => encode(crypto.getRandomValues(new Uint8Array(n)));
const utf8 = new TextEncoder();

export async function roomKeys(seed) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(seed) || encode(decode(seed)) !== seed) throw Error("Invalid invite");
  const master = await crypto.subtle.importKey("raw", decode(seed), "HKDF", false, ["deriveBits", "deriveKey"]);
  const params = purpose => ({
    name: "HKDF", hash: "SHA-256", salt: utf8.encode("Cluster Relay v1"), info: utf8.encode(purpose)
  });
  const [key, token, label] = await Promise.all([
    crypto.subtle.deriveKey(params("content"), master, {name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]),
    crypto.subtle.deriveBits(params("routing"), master, 256),
    crypto.subtle.deriveBits(params("label"), master, 64)
  ]);
  return {key, token: encode(token), label: Array.from(new Uint8Array(label), b => b.toString(16).padStart(2, "0")).join("")};
}

function cipher(iv) {
  return {name: "AES-GCM", iv, additionalData: utf8.encode("Cluster Relay message v1"), tagLength: 128};
}

export async function seal(key, message) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = utf8.encode(JSON.stringify(message));
  if (data.length > 4096) throw Error("Message too long. Try a shorter message.");
  const encrypted = await crypto.subtle.encrypt(cipher(iv), key, data);
  return {id: encode(iv), box: encode(encrypted)};
}

export async function unseal(key, packet) {
  const data = await crypto.subtle.decrypt(cipher(decode(packet.id)), key, decode(packet.box));
  const obj = JSON.parse(new TextDecoder().decode(data));
  if (typeof obj.text !== "string" || typeof obj.name !== "string" || typeof obj.sender !== "string" ||
      obj.name.length > 30 || obj.text.length > 2000) throw Error("Invalid message");
  return obj;
}

// Keep group titles inside an authenticated envelope. The server only stores ciphertext.
export function displayName(value) {
  if (typeof value!=="string" || !value.trim() || value.trim().length>30 ||
      /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw Error("Use a name of 1 to 30 characters on one line.");
  }
  return value.trim();
}
export const groupPacket=(key,name)=>seal(key,{sender:"group",name:"Cluster Relay",text:displayName(name)});
export async function groupTitle(key,packet) {
  if (!packet) return "";
  const msg=await unseal(key,packet);
  if (msg.sender!=="group" || msg.name!=="Cluster Relay") throw Error("Could not verify the group title.");
  return displayName(msg.text);
}

// A PIN locates a single request until approval or cancellation. It never supplies the chat key.
function newPin() {
  const value=new Uint32Array(1);
  do { crypto.getRandomValues(value); } while (value[0]>=4_200_000_000);
  return String(value[0]%100_000_000).padStart(8,"0");
}
const digest=async value=>encode(await crypto.subtle.digest("SHA-256",utf8.encode(value)));
const grouped=code=>code.slice(0,4)+" "+code.slice(4);

// Each trusted device can resume its side of an exchange after a restart.
// The owner slot is scoped to a room, or to standalone device pairing.
export async function pinSession(api,input,inviteSeed,store) {
  if (inviteSeed && input!==undefined) throw Error("Only the person showing a PIN can issue an invite.");
  let groupInvite=!!inviteSeed;
  const owner=input===undefined;
  let digits=owner ? newPin() : String(input).trim().replace(/[ -]/g,"");
  if (!/^\d{8}$/.test(digits)) throw Error("Enter the eight digits shown on the other device.");
  const slot=owner ? (inviteSeed ? "group-"+(await roomKeys(inviteSeed)).label : "device") : "join-"+await digest(digits);
  let saved=await store?.load(slot);
  if (saved && !saved.reply.permanent && Date.now()>=saved.reply.expires) {
    await store.remove(slot,saved.device);
    saved=undefined;
  }
  const curve={name:"ECDH",namedCurve:"P-256"};
  const pair=saved ? null : await crypto.subtle.generateKey(curve,!!store?.json,["deriveBits"]);
  const privateKey=pair ? pair.privateKey : store.json ?
    await crypto.subtle.importKey("jwk",saved.privateKey,curve,false,["deriveBits"]) : saved.privateKey;
  const publicKey=saved?.publicKey ?? encode(await crypto.subtle.exportKey("raw",pair.publicKey));
  const role={device:saved?.device ?? random(16)};
  if (saved) digits=saved.digits;
  const clear=()=>store?.remove(slot,role.device);
  async function call(op,args) {
    try {return await api(role,"pin-"+op,args);}
    catch (err) {
      if (err.status===410) {
        await clear();
        throw Object.assign(Error("PIN cancelled, already used or unavailable. Get a new PIN."),{status:410});
      }
      throw err;
    }
  }
  let reply=saved?.reply,shared,approved;
  for (let attempt=0;attempt<4;attempt++) {
    role.token=await digest("Cluster Relay PIN v1 "+digits);
    if (reply) break;
    try {
      reply=await call(owner ? "start" : "match",{publicKey});
      break;
    } catch (err) {
      if (!owner || err.status!==409) throw err;
      digits=newPin();
    }
  }
  if (!reply) throw Error("Could not reserve a PIN. Try again.");
  const pending=saved ?? {digits,device:role.device,publicKey,reply,
    privateKey:store?.json ? await crypto.subtle.exportKey("jwk",privateKey) : privateKey};
  if (!saved && store) {
    try { await store.save(slot,pending); }
    catch {
      await call("cancel").catch(()=>{});
      throw Error("Could not save the PIN. Allow storage on this device.");
    }
  }
  async function compare(peer) {
    const key=await crypto.subtle.importKey("raw",decode(peer),curve,false,[]);
    const bits=await crypto.subtle.deriveBits({name:"ECDH",public:key},privateKey,256);
    const transcript=owner ? [publicKey,peer] : [peer,publicKey];
    shared=await roomKeys(await digest(["Cluster Relay PIN exchange v1",role.token,...transcript,encode(bits)].join(" ")));
  }
  const pairingRoom=async seed=>({...await roomKeys(seed),seed,device:random(16)});
  if (!owner) await compare(reply.peer);
  if (pending.approvedSeed) approved=await pairingRoom(pending.approvedSeed);
  return {
    pin:owner ? grouped(digits) : undefined, expires:reply.permanent ? null : reply.expires,
    get match() {return shared && grouped(shared.label.slice(0,8).toUpperCase());},
    get approved() {return !!approved;},
    get groupInvite() {return groupInvite;},
    async poll() {
      if (!reply.permanent && Date.now()>=reply.expires) {
        await clear();
        throw Error("This older PIN expired. Get a new PIN.");
      }
      if (approved && groupInvite) return approved.seed;
      if (approved) {
        let data;
        try {data=await api(approved,"sync",{after:0});}
        catch (err) {if (err.status===410) await clear(); throw err;}
        if (data.link==="paired") {
          await clear();
          return approved.seed;
        }
        return;
      }
      const {peer,packet}=await call("poll");
      if (owner && peer && !shared) await compare(peer);
      if (!owner && packet) {
        const msg=await unseal(shared.key,packet);
        if (!["pin","group-pin"].includes(msg.sender) || msg.name!=="Cluster Relay") throw Error("Invalid pairing response.");
        groupInvite=msg.sender==="group-pin";
        await clear();
        return msg.text;
      }
    },
    async approve() {
      if (!owner || !shared || approved) throw Error("Wait for a matching label on both devices.");
      const seed=inviteSeed || random(32);
      const room=await pairingRoom(seed);
      const packet=await seal(shared.key,{sender:groupInvite ? "group-pin" : "pin",name:"Cluster Relay",text:seed});
      if (!groupInvite) await api(room,"create",{link:true});
      await call("approve",{packet});
      approved=room;
      if (groupInvite) await clear();
      else await store?.save(slot,{...pending,approvedSeed:seed});
    },
    async cancel() {
      if (approved) return;
      await call("cancel");
      await clear();
    }
  };
}

export async function sealFile(key,file) {
  if(file.size<1||file.size>1024*1024)throw Error("Files must be between 1 byte and 1 MiB.");
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await file.arrayBuffer();
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:utf8.encode("Cluster Relay file v1")},key,data);
  const bytes=new Uint8Array(encrypted),parts=[];
  for(let i=0;i<bytes.length;i+=0x8000)parts.push(String.fromCharCode(...bytes.subarray(i,i+0x8000)));
  return {iv:encode(iv),box:btoa(parts.join("")).replaceAll("+","-").replaceAll("/","_").replaceAll("=","")};
}
export async function unsealFile(key,packet) {
  const bytes=decode(packet.box);
  return crypto.subtle.decrypt({name:"AES-GCM",iv:decode(packet.iv),additionalData:utf8.encode("Cluster Relay file v1")},key,bytes);
}

// Cove Blackbox uses the same standard Web Crypto primitives on the Mac and web.
// Keep the v1 key for existing rooms. In v2, use a separate non-exportable key
// for each type of content. No model or network access occurs in this module.
export async function blackbox(seed,suite=1) {
  if (suite!==1 && suite!==2) throw Error("Update Relay to open this room.");
  let message,file,filename;
  if (suite===1) {
    message=file=(await roomKeys(seed)).key;
  } else {
    if (!/^[\w-]{43}$/.test(seed) || encode(decode(seed))!==seed) throw Error("Invalid room key.");
    const master=await crypto.subtle.importKey("raw",decode(seed),"HKDF",false,["deriveKey"]);
    const key=purpose=>crypto.subtle.deriveKey({
      name:"HKDF",hash:"SHA-256",salt:utf8.encode("Cove Blackbox · Relay v2"),info:utf8.encode(purpose)
    },master,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    [message,file,filename]=await Promise.all(["message","file","filename"].map(key));
  }
  return Object.freeze({
    suite,
    encrypt:content=>seal(message,content),
    decrypt:packet=>unseal(message,packet),
    async upload(blob) {
      const id=random(12);
      const meta=filename ? await seal(filename,{sender:id,name:"file",text:blob.name}) : undefined;
      return {id,name:filename ? "attachment" : blob.name,meta,size:blob.size,...await sealFile(file,blob)};
    },
    download:packet=>unsealFile(file,packet),
    async displayFile(entry) {
      if (!filename) return entry;
      const value=await unseal(filename,entry.meta);
      if (value.sender!==entry.id || value.name!=="file" || !/^[\p{L}\p{N}._ -]{1,120}$/u.test(value.text) ||
          value.text.startsWith(".")) throw Error("Invalid attachment.");
      return {...entry,name:value.text};
    }
  });
}
