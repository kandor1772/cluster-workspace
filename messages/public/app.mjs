import {roomKeys, random, blackbox, unseal, encode, decode, pinSession, groupPacket, groupTitle, displayName} from "./crypto.mjs";

const $ = id => document.getElementById(id);
const initial = location.hash;
const viaAlert = location.search === "?alerts";
history.replaceState(null, "", "/");
const local = ["127.0.0.1","localhost"].includes(location.hostname);
const temporary = location.hostname.endsWith(".trycloudflare.com");
const prefix = "cluster-vault:";
let current, service, installPrompt, toastTimer, pushKey, pollTimer, busy = false;
const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
// Fixed launch links only. Never append a room, draft, URL fragment or file.
$("macApps").hidden = ios || !/^Mac/.test(navigator.platform);
const el = (tag,text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};
function toast(text) {
  $("banner").textContent = text;
  $("banner").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("banner").hidden = true, 5000);
}
function modal(title, paragraphs, action, onAction, input, label="Display name") {
  $("dialogInput").setAttribute("aria-label",label);
  $("dialogTitle").textContent = title;
  $("details").replaceChildren(...paragraphs.map(p => el("p",p)));
  $("cancel").textContent = action ? "Cancel" : "Close";
  $("cancel").onclick = () => $("dialog").close();
  $("dialogInput").hidden = input === undefined;
  $("dialogInput").value = input || "";
  $("confirm").hidden = !action;
  $("confirm").textContent = action || "";
  $("confirm").onclick = () => {
    $("dialog").close();
    Promise.resolve(onAction?.($("dialogInput").value)).catch(e => toast(e.message));
  };
  $("dialog").showModal();
  if (input !== undefined) $("dialogInput").focus();
}

// A non-extractable, browser-local key wraps saved room credentials and PINs.
// Insert in a single read-write transaction so simultaneous tabs share one key.
let localKey;
async function deviceKey() {
  const proposed=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open("cove-relay-blackbox",1);
    open.onupgradeneeded=()=>open.result.createObjectStore("keys");
    open.onerror=()=>reject(Error("Allow browser storage to use Blackbox."));
    open.onsuccess=()=>{
      const db=open.result,tx=db.transaction("keys","readwrite"),store=tx.objectStore("keys");
      const lookup=store.get("device");
      let result;
      lookup.onsuccess=()=>{
        if (lookup.result) {result=lookup.result;return;}
        store.add(proposed,"device");
        const readback=store.get("device");
        readback.onsuccess=()=>{result=readback.result;};
      };
      tx.oncomplete=()=>{db.close();resolve(result);};
      tx.onabort=()=>{db.close();reject(Error("Could not access Blackbox storage."));};
    };
  });
}
const storageCipher=(slot,iv)=>({name:"AES-GCM",iv,additionalData:new TextEncoder().encode("Cove Blackbox · web v1 · "+slot)});
async function wrapLocal(slot,record) {
  const key=await (localKey??=deviceKey());
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=new TextEncoder().encode(JSON.stringify(record));
  return {iv:encode(iv),box:encode(await crypto.subtle.encrypt(storageCipher(slot,iv),key,data))};
}
async function unwrapLocal(slot,wrapped) {
  try {
    const key=await (localKey??=deviceKey());
    const bytes=await crypto.subtle.decrypt(storageCipher(slot,decode(wrapped.iv)),key,decode(wrapped.box));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {throw Error("Blackbox couldn’t open the saved key in this browser. Rejoin with an invite.");}
}
async function migrateRooms() {
  const old="cluster-room:";
  for (const store of [localStorage,sessionStorage]) {
    for (const key of Object.keys(store).filter(k=>k.startsWith(old))) {
      try {
        const raw=store.getItem(key);
        const {seed,device,sender,...rest}=JSON.parse(raw);
        const slot=prefix+(await roomKeys(seed)).label;
        if (key!==old+slot.slice(prefix.length)) continue;
        const wrapped=await wrapLocal(slot,{seed,device,sender});
        const check=await unwrapLocal(slot,wrapped);
        if (check.seed!==seed || check.device!==device || check.sender!==sender || store.getItem(key)!==raw) continue;
        if (!store.getItem(slot)) store.setItem(slot,JSON.stringify({...rest,wrapped}));
        const copy=await unwrapLocal(slot,JSON.parse(store.getItem(slot)).wrapped);
        if (copy.seed!==seed || store.getItem(key)!==raw) continue;
        if (sessionStorage.getItem("active")===key) sessionStorage.setItem("active",slot);
        store.removeItem(key);
      } catch { toast("A saved room couldn’t be migrated. Its previous copy is unchanged."); }
    }
  }
}
function save(r) {
  const value=JSON.stringify({wrapped:r.wrapped,name:r.name,expires:r.expires,link:r.link,group:r.group,
    remember:r.remember,notifications:r.saved,suite:r.vault.suite});
  sessionStorage.setItem(prefix+r.label,value);
  if (r.saved || r.link || r.remember) localStorage.setItem(prefix+r.label,value);
}
function remembered(where,key) {
  try {
    const value=JSON.parse(where.getItem(key)||"null");
    if (value?.wrapped) return {...value,slot:key};
  } catch {toast("Couldn’t read a saved room. Its original record is unchanged.");}
  return null;
}
async function reopen(record) {
  try {
    const {seed}=await unwrapLocal(record.slot,record.wrapped);
    if (prefix+(await roomKeys(seed)).label!==record.slot) throw Error("Room key mismatch.");
    return enter(seed);
  } catch(e) {toast(e.message);}
}
function rooms(permanentOnly = false) {
  const set = new Map();
  for (const store of (permanentOnly ? [localStorage] : [sessionStorage,localStorage])) {
    for (const key of Object.keys(store).filter(k => k.startsWith(prefix))) {
      const stored = remembered(store,key);
      if (stored) set.set(key,stored);
    }
  }
  return [...set.entries()].reverse();
}
const title = label => "Room " + label.slice(0,6).toUpperCase();
function drawRooms() {
  const all = rooms();
  $("list").replaceChildren();
  $("recent").hidden = !all.length;
  for (const [key,r] of all) {
    const row = el("div","");
    row.className = "row";
    const button = el("button",r.link ? "My devices · "+key.slice(prefix.length,prefix.length+6).toUpperCase() : r.group || title(key.slice(prefix.length)));
    button.append(el("span",r.link ? "Paired" : localStorage.getItem(key) ? "Saved" : "This tab"));
    button.onclick = () => reopen(r);
    const forget = el("button",r.link ? "Disconnect" : "Forget");
    forget.className = "text";
    forget.setAttribute("aria-label",forget.textContent+" "+button.firstChild.textContent);
    forget.onclick = async () => {
      try {
        const credentials=await unwrapLocal(key,r.wrapped);
        const keys=await roomKeys(credentials.seed);
        confirmForget({...r,...credentials,...keys,saved:!!localStorage.getItem(key)});
      } catch(e) {toast(e.message);}
    };
    row.append(button,forget);
    $("list").append(row);
  }
}
async function api(r, op, args={}) {
  let result;
  try {
    result = await fetch("/api/"+op,{
      method:"POST", cache:"no-store", redirect:"error", credentials:"omit",
      headers:{"Authorization":"Bearer "+r.token, "Content-Type":"application/json"},
      body:JSON.stringify({device:r.device,client:2,...(op==="create" && !args.ticket ? {suite:2} : {}),...(op==="sync" ? {history:true} : {}),...args}), signal:AbortSignal.timeout(9000)
    });
  } catch { throw Error("Relay unreachable. Check your connection."); }
  const data = await result.json().catch(() => ({}));
  if (!result.ok || !result.headers.get("Content-Type")?.startsWith("application/json")) {
    const err = Error(data.error || "Relay unavailable. Try again.");
    err.status = result.status;
    throw err;
  }
  return data;
}
function showHome() {
  current = null;
  $("mode").hidden = !(local || temporary);
  clearTimeout(pollTimer);
  sessionStorage.removeItem("active");
  document.body.classList.remove("chat");
  $("room").hidden = $("alerts").hidden = $("back").hidden = true;
  $("home").hidden = $("foot").hidden = false;
  $("shareApp").hidden = local;
  $("install").hidden = !!installed;
  $("messages").replaceChildren();
  $("draft").value = $("invite").value = "";
  document.title = "Cluster Relay";
  drawRooms();
}
function fromURL(input) {
  try {
    const u = new URL(input.trim());
    if (u.origin === location.origin && u.pathname === "/" && !u.search &&
        /^#join=[\w-]{43}$/.test(u.hash)) return u.hash.slice(6);
  } catch {}
  throw Error("Paste a complete private invite for this app.");
}
// Store non-extractable browser keys by structured clone, never in an invite URL.
function pendingPin(slot,action,value) {
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open("relay-pending-pins",1);
    open.onupgradeneeded=()=>open.result.createObjectStore("sessions");
    open.onerror=()=>reject(Error("Allow browser storage to use a PIN."));
    open.onsuccess=()=>{
      const db=open.result;
      const tx=db.transaction("sessions",action==="load" ? "readonly" : "readwrite");
      const store=tx.objectStore("sessions");
      const req=action==="save" ? store.put(value,slot) : store.get(slot);
      if (action==="remove") req.onsuccess=()=>{
        if (req.result?.device===value) store.delete(slot);
      };
      tx.oncomplete=()=>{db.close();resolve(req.result);};
      tx.onabort=()=>{db.close();reject(Error("Could not access saved PINs."));};
    };
  });
}
const pins={
  async load(slot) {
    const record=await pendingPin(slot,"load");
    if (!record) return;
    if (!record.wrapped) {await pins.save(slot,record);return record;}
    return {...await unwrapLocal("pin-"+slot,record.wrapped),privateKey:record.privateKey};
  },
  async save(slot,record) {
    const {privateKey,...value}=record;
    const wrapped=await wrapLocal("pin-"+slot,value);
    return pendingPin(slot,"save",{device:record.device,privateKey,wrapped});
  },
  remove:(slot,device)=>pendingPin(slot,"remove",device)
};
function openPin(entering,invite,request="") {
  if (busy) return;
  busy=true;
  const dialog=$("pinDialog"), field=$("pinInput"), code=$("pinCode");
  let session,timer,closed=false,approving=false;
  function close(error) {
    if (closed) return;
    closed=true;
    clearTimeout(timer);
    field.value=code.textContent="";
    $("copyRequest").onclick=$("pinForm").onsubmit=$("laterPin").onclick=$("cancelPin").onclick=$("approvePin").onclick=dialog.oncancel=null;
    dialog.close();
    busy=false;
    if (error) toast(error.message);
  }
  function display(title,help,value="") {
    $("pinTitle").textContent=title;
    $("pinHelp").textContent=help;
    code.textContent=value;
    code.hidden=!value;
  }
  function render() {
    $("copyRequest").hidden=!invite || !session.pin || !!session.match || session.approved;
    $("laterPin").hidden=false;
    $("cancelPin").disabled=session.approved;
    $("approvePin").hidden=!session.pin || !session.match || session.approved;
    if (invite && session.match) display("Invite to "+(invite.group || title(invite.label)),
      "Only approve a matching label. This person can read the room’s retained history and future messages.",session.match);
    else if (invite) display("Your group PIN","Single use, no time limit. Choose Later and reopen Invite by PIN here to approve. Cancel revokes the PIN.",session.pin);
    else if (session.approved) display("Approved","Keep both screens open while the other device connects.");
    else if (session.match) display("Compare both screens", session.pin
      ? "Tap Connect only if the other device shows the same label. Otherwise, cancel."
      : "If the labels match, approve on the device that showed the PIN. In Messages, type /approve.",session.match);
    else display("Your one-time PIN","In Messages, type /connect and enter these digits. No time limit. Choose Later and reopen Show my PIN to approve. Cancel revokes the PIN.",session.pin);
  }
  async function poll() {
    const approved=session.approved;
    $("laterPin").disabled=!session.pin;
    try {
      const match=session.match;
      const seed=await session.poll();
      if (closed || approving || approved!==session.approved) return;
      if (seed) {
        const groupJoin=session.groupInvite;
        session=undefined;
        close();
        return enter(seed,false,!groupJoin,"",groupJoin);
      }
      $("laterPin").disabled=false;
      if (match!==session.match) render();
    } catch (err) {
      if (closed || approving || approved!==session.approved) return;
      $("laterPin").disabled=false;
      if (err.status===429 || err.status>=500 || err.message.startsWith("Relay unreachable")) {
        timer=setTimeout(poll,8000);
        return;
      }
      return close(err);
    }
    timer=setTimeout(poll,1500);
  }
  async function begin(input) {
    field.hidden=$("submitPin").hidden=true;
    field.value="";
    display("Pair devices","Connecting…");
    try {
      localStorage.setItem("cluster-pin-test","1");
      localStorage.removeItem("cluster-pin-test");
      session=await pinSession(api,input,invite?.seed,pins);
      if (closed) return void session.cancel().catch(()=>{});
      render();
      timer=setTimeout(poll,1500);
    } catch (err) {close(err);}
  }
  $("pinForm").onsubmit=event=>{
    event.preventDefault();
    if (!field.hidden) void begin(field.value);
  };
  $("copyRequest").hidden=true;
  $("copyRequest").textContent="Copy approval link";
  $("copyRequest").onclick=async()=>{
    if (!invite || !session?.pin || session.match) return;
    const url=location.origin+"/#request="+session.pin.replace(" ","");
    try {
      await navigator.clipboard.writeText(url);
      $("copyRequest").textContent="Approval link copied";
    } catch { $("pinHelp").textContent="Share these digits privately. This browser could not copy the link."; }
  };
  $("laterPin").disabled=false;
  $("laterPin").hidden=true;
  $("laterPin").onclick=()=>{
    const hint=session.pin ? (invite ? "Invite by PIN" : "Show my PIN") : "Enter PIN with the same digits";
    close();
    toast("Saved on this device. Resume with "+hint+".");
  };
  $("cancelPin").onclick=async()=>{
    if (session) {
      try {await session.cancel();}
      catch (err) {if (err.status!==410) return close(err);}
    }
    close();
  };
  dialog.oncancel=event=>{
    event.preventDefault();
    if (!approving && !$("laterPin").disabled) close();
  };
  $("approvePin").onclick=async()=>{
    if (!session?.pin || !session.match || approving || session.approved) return;
    approving=true;
    clearTimeout(timer);
    $("laterPin").disabled=$("cancelPin").disabled=$("approvePin").disabled=true;
    try {
      await session.approve();
      if (invite) {
        session=undefined;
        close();
        toast("Approved. Use Invite by PIN again for the next person.");
        return;
      }
      render();
      timer=setTimeout(poll,1000);
    } catch (err) {close(err);}
    finally {approving=false;$("laterPin").disabled=false;}
  };
  $("cancelPin").disabled=$("approvePin").disabled=false;
  $("approvePin").textContent=invite ? "Approve invite" : "Connect";
  $("approvePin").hidden=true;
  field.hidden=$("submitPin").hidden=!entering;
  display("Enter PIN","Choose Show my PIN on the other device or type /pin in Messages.");
  if (request) {
    field.value=request;
    display("Request access","Continue to ask the sender to approve your device. Compare the labels before joining.");
  }
  dialog.showModal();
  if (entering) field.focus();
  else void begin();
}
$("showPin").onclick=()=>openPin(false);
$("groupPin").onclick=()=>{if (current && !current.link) openPin(false,current);};
$("enterPin").onclick=()=>openPin(true);

function openLink(hash) {
  if (/^#request=[0-9]{8}$/.test(hash)) return openPin(true,undefined,hash.slice(9));
  if (!/^#pair=[\w-]{43}$/.test(hash)) return enter(fromURL(location.origin+"/"+hash));
  const secret=hash.slice(6);
  modal("Connect to this Mac?",[
    "Only connect to a Mac you trust. This browser will remember your private chat and open it automatically.",
    "The first 100 messages and 8 files stay until you disconnect. Later activity lasts up to 24 hours."
  ],"Connect",async()=>{
    if (busy) return;
    busy=true;
    let seed;
    try {
      const ticket=await roomKeys(secret);
      const probe="cluster-pair-test:"+ticket.label;
      localStorage.setItem(probe,"1");
      localStorage.removeItem(probe);
      const packet=await api({...ticket,device:random(16)},"claim");
      const payload=await unseal(ticket.key,packet);
      if (payload.sender!=="pair" || payload.name!=="Cluster Relay") throw Error();
      seed=payload.text;
    } catch {
      return toast("Could not pair. Allow site storage and scan a fresh code from the Mac.");
    } finally { busy=false; }
    await enter(seed,false,true);
  });
}
async function enter(seed, create=false, activate=false, group="", groupJoin=false) {
  if (busy) return;
  busy = true;
  $("create").disabled = true;
  try {
    const keys = await roomKeys(seed);
    const key = prefix+keys.label;
    const saved = remembered(localStorage,key);
    const prev = saved || remembered(sessionStorage,key);
    let prior;
    if (prev) {
      try {prior=await unwrapLocal(key,prev.wrapped);}
      catch (err) {if (!seed) throw err;}
      if (prior && (prior.seed!==seed || (prev.suite!==undefined && ![1,2].includes(prev.suite)))) throw Error("Room key mismatch.");
    }
    const device = prior?.device || random(16);
    const sender = prior?.sender || random(16);
    const wrapped=await wrapLocal(key,{seed,device,sender});
    const name = prev?.name || $("name").value.trim() || "Guest " + sender.slice(0,4);
    const r = {...keys,seed,device,sender,wrapped,name,saved:!!saved && saved.notifications!==false,after:0,alerts:false,failures:0};
    if (create) await api(r,"create",group ? {group:await groupPacket(r.key,group)} : {});
    r.remember=!!(group || groupJoin || prev?.remember);
    let data;
    try { data=await api(r,"sync",{after:0,activate}); }
    catch (err) {
      if (err.status===410 && prev) {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
        showHome();
        throw Error(prev.link ? "Device disconnected. Use a new PIN or QR code to pair again." : "This room is no longer available.");
      }
      throw err;
    }
    if ((data.link==="paired") !== !!(activate || prev?.link) || data.link==="pending")
      throw Error("Use Pair device on the Mac and scan a fresh code.");
    r.link=data.link;
    if (prev?.suite===2 && data.suite!==2) throw Error("Room encryption changed. Reopen Relay.");
    r.vault=await blackbox(seed,data.suite);
    r.group=await groupTitle(r.key,data.group);
    if (group && !r.group) throw Error("This relay does not support named groups yet.");
    r.expires = data.expires;
    save(r);
    sessionStorage.setItem("active",key);
    current = r;
    $("home").hidden = $("foot").hidden = $("install").hidden = $("mode").hidden = true;
    $("shareApp").hidden = true;
    $("room").hidden = $("alerts").hidden = $("back").hidden = false;
    document.body.classList.add("chat");
    $("suite").textContent=r.vault.suite===2 ? "Cove Blackbox · E2EE" : "End-to-end encrypted";
    $("roomName").textContent = r.link ? "My devices" : r.group || title(r.label);
    document.title = r.link ? "My devices · Cluster Relay" : "Cluster Relay";
    $("messages").replaceChildren();
    $("invite").value = $("draft").value = "";
    $("rename").textContent = "As "+r.name+" · Edit";
    $("groupPin").hidden = $("copyInvite").hidden = !!r.link;
    $("saveRoom").hidden=!!(r.remember || r.link);
    $("shareInvite").hidden = !!r.link || typeof navigator.share !== "function";
    $("leave").textContent = r.link ? "Disconnect" : "Forget room";
    $("empty").querySelector("h2").textContent = r.link ? "Device connected" : r.group ? "Group ready" : "Room ready";
    $("empty").querySelector("p").textContent = r.link ? "Send a message to your other device. This browser will reconnect automatically." :
      "Choose Invite by PIN for each person, or share the same private link. Anyone with access can read this room and reply.";

    for (const id of ["copyInvite","shareInvite","draft","alerts","leave"]) $(id).disabled = false;
    updateSend();
    await applySync(r,data);
    if (current !== r) return;
    schedule(r);
    $("banner").hidden = true;
  } catch (e) {
    toast(e.message);
  } finally { busy = false; $("create").disabled = false; }
}

const time = ts => new Date(ts).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"});
function setStatus(text,live=false) {
  $("status").textContent = text;
  $("status").classList.toggle("live",live);
}
function showAlerts(r, enabled) {
  r.alerts = enabled;
  $("alerts").querySelector("span").textContent = enabled ? "Alerts on" : "Alerts off";
  $("alerts").classList.toggle("active",enabled);
}
function expire(r) {
  if (current !== r) return;
  clearTimeout(pollTimer);
  localStorage.removeItem(prefix+r.label);
  sessionStorage.removeItem(prefix+r.label);
  showHome();
  if (r.link) modal("Device disconnected",["Scan a new code from your Mac to reconnect."]);
  else modal("Room closed",["The invite is no longer active. Start a new room to keep talking."]);
}
async function applySync(r,data) {
  if ((data.suite??1)!==r.vault.suite) throw Error("Room encryption changed. Reopen Relay.");
  const nodes = [];
  let last = r.after;
  for (const item of data.items) {
    if (item.seq <= last) continue;
    last = item.seq;
    try {
      const message = await r.vault.decrypt(item);
      const article = document.createElement("article");
      const mine = message.sender === r.sender;
      if (mine) article.className = "mine";
      const by = el("div","");
      by.append(el("bdi",mine ? "You" : message.name), " · "+time(item.at)+(item.seq>data.savedThrough ? " · Up to 24h" : ""));
      const body = el("p",message.text);
      body.dir = "auto";
      article.append(by,body);
      article.dataset.seq = item.seq;
      nodes.push(article);
    } catch {
      const warning = el("p","A message couldn’t be authenticated.");
      warning.className = "warning";
      warning.dataset.seq = item.seq;
      nodes.push(warning);
    }
  }
  if (current !== r) return;
  if (r.expires!==data.expires) {r.expires=data.expires;save(r);}
  const log = $("log");
  const bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80 || !r.after || r.sent;
  for (const node of [...$("messages").children]) {
    const seq=Number(node.dataset.seq);
    if (seq<data.first || (seq>data.savedThrough && seq<data.recentFrom)) node.remove();
  }
  $("messages").append(...nodes);
  if (data.files) {
    await drawFiles(r,data.files);
    if (current!==r) return;
    $("fileExpiry").textContent = data.files.length>=8 ? "First 8 saved. New files last up to 24h." : "First 100 messages and 8 files stay. Later activity lasts up to 24h.";
  }
  $("empty").hidden = !!$("messages").children.length;
  r.after = last;
  if (bottom && nodes.length) {log.scrollTop = log.scrollHeight; r.sent = false;}
  r.failures = 0;
  setStatus(local ? "Local preview only" : temporary ? "Temporary relay" : "Connected",true);
  const hours = Math.max(1,Math.ceil((r.expires-Date.now())/3600000));
  $("expiry").textContent = data.permanent ? (local || temporary ? "While host is running" : (r.link ? "Paired · " : "")+"No expiry") : r.link ? "Paired · 24h history" : hours > 1 ? "Expires in "+hours+"h" : "Ends at "+time(r.expires);
  if (!r.toggling) showAlerts(r, !!(data.alerts && r.saved && window.Notification?.permission === "granted"));
}
async function drawFiles(r,files) {
  const list=$("files");
  const version=JSON.stringify(files);
  if (r.filesVersion===version) return;
  const entries=await Promise.all(files.map(f=>r.vault.displayFile(f).catch(()=>null)));
  if (current!==r) return;
  r.filesVersion=version;
  list.replaceChildren();
  for(const file of entries) {
    if (!file) {list.append(el("span","File name could not be verified."));continue;}
    const button=el("button",file.name+" · "+Math.ceil(file.size/1024)+" KiB"+(file.saved===false ? " · Up to 24h" : ""));
    button.className="fileDownload";
    button.onclick=async()=>{
      button.disabled=true;
      try {
        const packet=await api(r,"files",{id:file.id});
        const data=await r.vault.download(packet);
        if(data.byteLength!==file.size)throw Error("File size check failed.");
        const a=document.createElement("a"),url=URL.createObjectURL(new Blob([data],{type:"application/octet-stream"}));
        a.href=url;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
        toast("Downloaded "+file.name+". Move it into Project Inbox to review.");
      } catch(e) {toast(e.message);}
      finally {button.disabled=false;}
    };
    list.append(button);
  }
}
function schedule(r) {
  clearTimeout(pollTimer);
  if (current === r) pollTimer = setTimeout(() => sync(r), document.hidden ? 30000 : Math.min(30000,2500 * 2**r.failures));
}
async function sync(r) {
  if (!r || current !== r) return;
  if (r.syncing) {r.again = true; return;}
  r.syncing = true;
  try {
    const data = await api(r,"sync",{after:r.after});
    await applySync(r,data);
  } catch (e) {
    if (r !== current) return;
    if (e.status === 410) return expire(r);
    r.failures++;
    setStatus("Reconnecting…");
  } finally {
    r.syncing = false;
    if (r === current) {
      if (r.again) {r.again = false; void sync(r);}
      else schedule(r);
    }
  }
}

function updateSend() {
  $("send").disabled = !current || current.sending || !$("draft").value.trim();
  $("draft").style.height = "auto";
  $("draft").style.height = Math.min(130,$("draft").scrollHeight+2)+"px";
}
$("composer").onsubmit = async e => {
  e.preventDefault();
  const r = current, text = $("draft").value.trim();
  if (!text || !r || r.sending) return;
  if (/#(?:pair|request)=/.test(text)) return toast("Keep the pairing code private. Nothing was sent.");
  r.sending = true;
  updateSend();
  try {
    // Reuse the sealed envelope on retry so a lost acknowledgment can't duplicate it.
    if (r.retry?.text !== text || r.retry?.name !== r.name) {
      r.retry = {text,name:r.name,packet:await r.vault.encrypt({sender:r.sender,name:r.name,text})};
    }
    await api(r,"send",r.retry.packet);
    if (current !== r) return;
    r.retry = null;
    if ($("draft").value.trim() === text) $("draft").value = "";
    r.sent = true;
    void sync(r);
  } catch (err) {
    if (err.status === 410) expire(r);
    else if (current === r) toast("Send unconfirmed. "+err.message);
  } finally { r.sending = false; updateSend(); }
};
$("draft").oninput = updateSend;
const picker=document.createElement("input");
picker.type="file";picker.hidden=true;
document.body.append(picker);
$("attach").onclick=()=>picker.click();
picker.onchange=async()=>{
  const file=picker.files?.[0],r=current;
  picker.value="";
  if(!file||!r)return;
  if(file.size>1024*1024){toast("Files must be 1 MiB or smaller.");return;}
  if(!/^[\p{L}\p{N}._ -]{1,120}$/u.test(file.name)||file.name.startsWith(".")){toast("Use a simple file name.");return;}
  $("attach").disabled=true;
  try {
    await api(r,"file",await r.vault.upload(file));
    toast("Encrypted file sent to this room.");
    await sync(r);
  } catch(e){toast("File not confirmed. "+e.message);}
  finally{$("attach").disabled=false;}
};
$("draft").onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
};
$("create").onclick = () => enter(random(32),true);
$("newGroup").onclick=()=>modal("Name your group",[
  "Choose a name everyone in the group will see. This browser will remember the group. Only use a trusted device."
],"Create group",value=>enter(random(32),true,false,displayName(value)),"","Group name");
$("saveRoom").onclick=()=>modal("Save on this device?",[
  "Anyone with access to this browser profile can read this conversation until you forget it."
],"Save",()=>{
  if (!current) return;
  current.remember=true;
  save(current);
  $("saveRoom").hidden=true;
  toast("Saved in Rooms on this device.");
});
$("join").onsubmit = e => {
  e.preventDefault();
  const link=$("invite").value.trim();
  if (link.startsWith(location.origin+"/#request=") && /^#request=[0-9]{8}$/.test(link.slice(location.origin.length+1))) {
    $("invite").value="";
    return openLink(link.slice(location.origin.length+1));
  }
  try { void enter(fromURL(link)); } catch (err) { toast(err.message); }
};
$("rename").onclick = () => {
  const r = current;
  modal("Your display name",["People in the room will see this name on new messages. Names are unverified."],"Save",value => {
    if (!value.trim()) return toast("Enter a name first.");
    r.name = displayName(value);
    save(r);
    $("rename").textContent = "As "+r.name+" · Edit";
  },r.name);
};
$("back").onclick = showHome;
$("privacy").onclick = () => modal("How privacy works",[
  "Pairing saves a private chat on both devices. Keep the PIN or QR code private. For PIN pairing, check that both labels match before approving. Disconnect on either device to end the connection. Rooms and paired chats have no automatic expiry. PINs and QR codes work once, with no time limit. Choose Later to save a PIN on this device or Cancel to revoke it.",
  "Cove Blackbox protects saved room credentials with a key in this browser. Only use trusted profiles. Anyone using this profile may open saved rooms. Clearing site storage can remove your access.",
  "New Blackbox rooms use separate AES-256-GCM keys for messages, files and file names. Older rooms keep their original encryption, with file names visible to the relay. No language model processes your messages.",
  "Choose Invite by PIN and Copy approval link to check a label before one person joins. Copy invite and Share give immediate access to anyone with the link.",
  "Your browser encrypts each message before sending it. The secret is in the invite link. Anyone who gets it can read the room and post under any name.",
  "Use a trusted channel for the link. Verify who you’re talking to separately. The relay sees traffic times, network addresses and push endpoints.",
  "The relay keeps the first 100 messages and 8 files indefinitely. After that it holds up to 100 more messages and 8 more files for up to 24 hours. Groups you create or join by PIN are saved on this device. For other links, choose Save room to keep them after you close this tab.",
  "Closing a room doesn’t erase copies other people have saved."
]);
function inviteLink() { return location.origin+"/#join="+current.seed; }
async function copyInvite() {
  const link = inviteLink();
  try { await navigator.clipboard.writeText(link); toast("Private invite copied. Share only with people you trust."); }
  catch {
    modal("Copy private invite",["Select and copy this link. Anyone with it can read and send messages.",link]);
  }
}
$("copyInvite").onclick = copyInvite;
$("shareApp").onclick = async () => {
  const url = location.origin + "/";
  try {
    if (navigator.share) return await navigator.share({title:"Cluster Relay",url});
    await navigator.clipboard.writeText(url);
    toast("App address copied. No room invite included.");
  } catch (e) {
    if (e.name !== "AbortError") modal("Share the app",["This address opens the app without a room invite.",url]);
  }
};
$("shareInvite").onclick = async () => {
  try { await navigator.share({title:"Cluster Relay",url:inviteLink()}); }
  catch (e) { if (e.name !== "AbortError") toast("Sharing unavailable. Use Copy invite."); }
};

window.addEventListener("beforeinstallprompt",event => {
  event.preventDefault();
  installPrompt = event;
});
$("install").onclick = async () => {
  if (installPrompt) {await installPrompt.prompt(); installPrompt = null; return;}
  modal("Install Cluster Relay",[
    ios ? "In Safari, tap Share, then Add to Home Screen. Open the new icon before enabling alerts." :
      "Use Install app or Add to Home Screen in your browser menu. In Safari on Mac, choose File → Add to Dock.",
    "Copy the private invite before switching apps. Paste it into Join on the installed app to open your room."
  ]);
};
async function dropUnusedSubscription() {
  if (!rooms(true).some(([,r])=>r.notifications!==false) && service) {
    const sub = await service.pushManager.getSubscription().catch(() => null);
    await sub?.unsubscribe().catch(() => {});
    const alerts = await service.getNotifications().catch(() => []);
    alerts.forEach(a => a.close());
  }
}
async function updateAlerts(r,enable) {
  if (r.toggling) return;
  r.toggling = true;
  $("alerts").disabled = true;
  $("leave").disabled = $("back").disabled = true;
  try {
    if (enable) {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw Error("Alerts are off. Allow notifications in browser settings.");
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decode(pushKey)});
      if (r !== current) return;
      r.saved = true;
      try {
        save(r);
        await api(r,"subscribe",{endpoint:sub.endpoint});
      } catch (e) {
        r.saved = false;
        if (r.link || r.remember) save(r);
        else localStorage.removeItem(prefix+r.label);
        await dropUnusedSubscription();
        throw e;
      }
    } else {
      await api(r,"unsubscribe");
      r.saved = false;
      if (r.link || r.remember) save(r);
      else localStorage.removeItem(prefix+r.label);
      await dropUnusedSubscription();
    }
    if (current === r) {
      showAlerts(r,enable);
      toast(enable ? "Notifications on for this room." : "Notifications off for this room.");
    }
  } catch (e) { toast(e.message || "Unable to change notifications."); }
  finally {r.toggling = false; $("alerts").disabled = $("leave").disabled = $("back").disabled = false;}
}
$("alerts").onclick = async () => {
  const r = current;
  if (r.alerts) {
    return modal("Room notifications",[r.link || r.remember ? "Turn off notifications and keep this chat saved." : "Turn off alerts and remove the saved link from this device. This tab will keep the room open."],"Turn off",() => updateAlerts(r,false));
  }
  if (ios && !installed) return $("install").click();
  if (!service || !("PushManager" in window) || !("Notification" in window) || !pushKey) {
    return modal("Notifications unavailable",["Web Push requires a supported browser and a connected relay. You can still receive messages here while this room is open."]);
  }
  if (Notification.permission === "denied") {
    return modal("Notifications blocked",["Allow notifications for this app in your device or browser settings, then try again."]);
  }
  modal("Turn on notifications?",[
    "Alerts say “You have a new private message.” They never include names or message text.",
    r.link || r.remember ? "This browser already remembers this conversation." : "This saves the invite link on this device so you can reopen the room. Anyone with access to this browser profile can read it. Use Forget room to remove it."
  ],"Turn on",() => updateAlerts(r,true));
};
$("leave").onclick = () => confirmForget(current);
function confirmForget(r) {
  if (r.link) return modal("Disconnect both devices?",[
    "This removes this paired chat and its remaining messages and files from the relay. Pair again with a new PIN or QR code."
  ],"Disconnect",async()=>{
    try {await api(r,"disconnect");} catch(err) {if (err.status!==410) throw err;}
    sessionStorage.removeItem(prefix+r.label);
    localStorage.removeItem(prefix+r.label);
    showHome();
    await dropUnusedSubscription();
  });
  modal("Forget "+title(r.label)+"?",["Remove the invite from this tab and this device. You’ll need the link to get back in. Other people and existing tabs keep their access."],"Forget room",async () => {
    sessionStorage.removeItem(prefix+r.label);
    localStorage.removeItem(prefix+r.label);
    showHome();
    if (r.saved || r.alerts) {
      await Promise.all([
        dropUnusedSubscription(),
        api(r,"unsubscribe").catch(e => {
          if (e.status !== 410) toast("Link removed. The relay couldn’t confirm alert removal. Alerts may continue.");
        })
      ]);
    }
  });
}
window.addEventListener("storage",e => {
  if (current && e.key === prefix+current.label && !e.newValue) {
    if (current.link) return expire(current);
    current.saved = false;
    showAlerts(current,false);
  }
  if (!current) drawRooms();
});
function openAlert() {
  const saved = rooms(true);
  if (saved.length === 1 && !current) return reopen(saved[0][1]);
  if (current) {
    void sync(current);
    if (saved.some(([k]) => k !== prefix+current.label)) toast("Open Rooms to check your saved conversations.");
  }
  else drawRooms();
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) { if (current) void sync(current); else drawRooms(); }
});
window.addEventListener("online",() => sync(current));
window.addEventListener("hashchange",() => {
  const hash = location.hash;
  history.replaceState(null,"","/");
  try { void openLink(hash); } catch (e) { toast(e.message); }
});
async function start() {
  if (!window.isSecureContext || !crypto.subtle) throw Error("Use HTTPS or localhost to open Cluster Relay.");
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message",e => { if (e.data === "alerts") openAlert(); });
    navigator.serviceWorker.register("/sw.js").then(reg => service = reg).catch(() => {});
    fetch("/api/info",{cache:"no-store"}).then(response => response.json()).then(info => pushKey = info.pushKey).catch(() => {});
  }
  await migrateRooms();
  const key = sessionStorage.getItem("active");
  const active = key?.startsWith(prefix) && remembered(sessionStorage,key);
  if (local) $("mode").textContent = "Local preview · Invites work on this Mac only.";
  if (temporary) $("mode").textContent = "Temporary link · Rooms end when the host closes Cluster Control.";
  showHome();
  if (initial) return openLink(initial);
  if (viaAlert) return openAlert();
  if (active) return reopen(active);
  const saved=rooms(true);
  if (saved.length===1 && saved[0][1].link) return reopen(saved[0][1]);
}
start().catch(e => toast(e.message));
