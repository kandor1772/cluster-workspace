import {encode} from "./public/crypto.mjs";

export const DAY = 86400_000;
const SAVED_MESSAGES = 100, SAVED_FILES = 8;
// Legacy clients validate numeric deadlines. New clients use the explicit permanent flag.
const LEGACY_NO_DEADLINE = 8640000000000000;
function lifetime(room) {
  return {expires:room.expires ?? LEGACY_NO_DEADLINE,permanent:room.expires===null};
}
const utf8 = new TextEncoder();
const base64 = /^[\w-]+$/;
export const json = (data, status = 200) => Response.json(data, {
  status, headers: {"Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"}
});
export const fail = (status, error) => json({error}, status);
export const invalid = () => fail(400, "Invalid request.");
export const crowded = () => fail(429, "Too many requests. Try again in a minute.");

export const security = {
  "Content-Security-Policy": "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; worker-src 'self'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Cache-Control": "no-cache"
};

export async function handle(request, env, route) {
  const url = new URL(request.url);
  if (url.pathname === "/api/info" && request.method === "GET") {
    return json({pushKey: env.VAPID_PRIVATE_JWK ? env.VAPID_PUBLIC_KEY : null});
  }
  const op = /^\/api\/(create|claim|disconnect|sync|send|subscribe|unsubscribe|file|files|pin-start|pin-match|pin-poll|pin-approve|pin-cancel)$/.exec(url.pathname)?.[1];
  if (!op || request.method !== "POST") return fail(404, "Unknown route.");
  if (request.headers.get("origin") !== url.origin ||
      request.headers.get("content-type") !== "application/json") return fail(403,"Same origin required.");
  const auth = /^Bearer ([\w-]{43})$/.exec(request.headers.get("authorization"))?.[1];
  if (!auth) return fail(401,"Invite required.");
  const limit=op==="file"?1500000:8192;
  if (Number(request.headers.get("content-length")) > limit || !request.body) return invalid();
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = "";
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); return invalid(); }
    text += decoder.decode(value, {stream:true});
  }
  let args;
  try { args = JSON.parse(text + decoder.decode()); } catch { return invalid(); }
  if (!args || typeof args !== "object" || Array.isArray(args)) return invalid();
  const name = encode(await crypto.subtle.digest("SHA-256", utf8.encode(auth)));
  return route(op.startsWith("pin-") ? "pin:"+name : name, op, args);
}

// Only genuine browser push services may be contacted. Never follow redirects.
export function pushURL(endpoint) {
  if (typeof endpoint !== "string" || endpoint.length > 2048) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && !u.port && !u.username && !u.password && !u.hash &&
      u.pathname.length > 1 && (
        ["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(u.hostname) ||
        /^[a-z0-9-]+\.notify\.windows\.com$/.test(u.hostname));
  } catch { return false; }
}

// Tiberius uses empty Web Push requests. The service worker supplies all copy.
export async function notify(endpoint, env, post = fetch) {
  if (!pushURL(endpoint)) return false;
  const jwt = data => encode(utf8.encode(JSON.stringify(data)));
  const signingKey = await crypto.subtle.importKey("jwk", JSON.parse(env.VAPID_PRIVATE_JWK),
    {name:"ECDSA",namedCurve:"P-256"}, false, ["sign"]);
  const token = jwt({typ:"JWT",alg:"ES256"}) + "." + jwt({
    aud:new URL(endpoint).origin, exp:Math.floor(Date.now()/1000)+3600, sub:env.VAPID_SUBJECT
  });
  const signature = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"}, signingKey, utf8.encode(token));
  const result = await post(endpoint, {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(5000),
    headers:{TTL:"600", Urgency:"normal", Authorization:"vapid t="+token+"."+encode(signature)+", k="+env.VAPID_PUBLIC_KEY}
  });
  // A stale endpoint is removed. Temporary failures do not discard opt-ins.
  return result.status === 404 || result.status === 410;
}

export function emptyRoom() {
  return {expires:null, next:1, items:[], files:[], devices:[], writes:[]};
}

// Keep the original history in place. Only the overflow is a rolling window.
// For existing rooms the first entries still on disk become the saved history.
export function maintain(room,now) {
  const changed=room.expires!==null;
  room.expires=null;
  if (room.owner || room.ticket || room.link==="pending") return changed;
  room.files??=[];
  const count=room.items.length+room.files.length;
  if (room.items.length>SAVED_MESSAGES)
    room.items=room.items.filter((m,i)=>i<SAVED_MESSAGES || m.at+DAY>now);
  if (room.files.length>SAVED_FILES)
    room.files=room.files.filter((f,i)=>i<SAVED_FILES || f.at+DAY>now);
  return changed || count!==room.items.length+room.files.length;
}
export function nextAlarm(room) {
  const deadlines=[room.items?.[SAVED_MESSAGES],room.files?.[SAVED_FILES]]
    .filter(Boolean).map(entry=>entry.at+DAY);
  return deadlines.length ? Math.min(...deadlines) : null;
}

// PIN records live in a separate namespace. Reserve one applicant per PIN.
// Each side polls using its own independent, random session credential.
function pinRequest(record,op,{device,publicKey,packet}) {
  const gone=()=>({response:fail(410,"Pairing unavailable. Get a new PIN.")});
  if (typeof device!=="string" || !/^[\w-]{22}$/.test(device)) return {response:invalid()};
  if (op==="pin-start" || op==="pin-match") {
    if (typeof publicKey!=="string" || !/^[\w-]{87}$/.test(publicKey)) return {response:invalid()};
  }
  if (op==="pin-start") {
    if (record) return {response:fail(409,"PIN already reserved.")};
    const room={expires:null,owner:device,publicKey};
    return {room,response:json(lifetime(room))};
  }
  if (!record?.owner) return gone();
  const {owner,applicant}=record;
  if (op==="pin-match") {
    if (applicant || device===owner || publicKey===record.publicKey) return gone();
    record.expires=null;
    record.applicant=device;
    record.peer=publicKey;
    return {room:record,response:json({...lifetime(record),peer:record.publicKey})};
  }
  if (device!==owner && device!==applicant) return gone();
  if (op==="pin-cancel" && !record.packet) return {remove:true,response:json({cancelled:true})};
  if (op==="pin-poll") {
    if (device===owner) return {response:json({peer:record.peer})};
    if (!record.packet) return {response:json({})};
    return {remove:true,response:json({packet:record.packet})};
  }
  if (op!=="pin-approve" || device!==owner || !applicant || record.packet) return gone();
  if (typeof packet?.id!=="string" || !/^[\w-]{16}$/.test(packet.id) ||
      typeof packet.box!=="string" || !/^[\w-]{24,512}$/.test(packet.box)) return {response:invalid()};
  record.packet={id:packet.id,box:packet.box};
  return {room:record,response:json({approved:true})};
}

// Mutate only this room. Adapters serialize updates before dispatching pushes.
// The device handle is private to the requesting browser and never in history.
export function transact(room, op, args, env, now = Date.now(), readBox) {
  if (op.startsWith("pin-")) return pinRequest(room,op,args);
  const reject = response => ({response});
  if (!room) {
    if (op !== "create") return reject(fail(410,"This room is unavailable or the invite is invalid."));
    room = emptyRoom(now);
    if (args.suite!==undefined && args.suite!==2) return reject(invalid());
    if (args.suite===2) room.suite=2;
    if (args.ticket !== undefined) {
      const {id,box}=args.ticket || {};
      if (typeof id!=="string" || !/^[\w-]{16}$/.test(id) || typeof box !== "string" || !/^[\w-]{24,512}$/.test(box)) return reject(invalid());
      room = {ticket:{id,box},expires:null};
    } else if (args.link === true) {
      room.link = "pending";
    } else if (args.group !== undefined) {
      const {id,box}=args.group || {};
      if (typeof id!=="string" || !/^[\w-]{16}$/.test(id) || typeof box!=="string" || !/^[\w-]{24,512}$/.test(box)) return reject(invalid());
      room.group={id,box};
    }
    return {room, response:json(lifetime(room))};
  }
  if (op === "create") return reject(fail(409,"Room already exists."));
  const {device, id, box, endpoint, after} = args;
  if (typeof device !== "string" || !/^[\w-]{22}$/.test(device)) return reject(invalid());
  // Consume the encrypted ticket in the same transaction that reads it.
  if (room.ticket && op === "claim") return {remove:true,response:json(room.ticket)};
  if (room.ticket || op === "claim") return reject(fail(410,"Pairing code unavailable."));
  if (op === "disconnect" && room.link) {
    if (args.cancel && room.link!=="pending") return reject(fail(409,"Already linked."));
    return {remove:true,response:json({disconnected:true})};
  }
  if (room.link === "pending" && op !== "sync") return reject(fail(409,"Scan the device code first."));
  if (room.suite===2 && args.client!==2 && ["sync","send","file","files"].includes(op))
    return reject(fail(409,"Update Relay to use this Blackbox room."));
  const changed=maintain(room,now);
  if (op === "sync") {
    if (!Number.isSafeInteger(after) || after < 0) return reject(invalid());
    const activate=args.activate===true && room.link==="pending";
    if (activate) {room.link="paired";room.expires=null;}
    const info = {suite:room.suite??1,link:room.link,group:room.group,...lifetime(room),alerts:room.devices.some(d => d.device === device)};
    // Legacy clients can only accept 100 entries per poll.
    const items=room.items.filter(i=>i.seq>after).slice(0,args.history===true ? 2*SAVED_MESSAGES : SAVED_MESSAGES);
    const savedThrough=room.items[Math.min(room.items.length,SAVED_MESSAGES)-1]?.seq ?? 0;
    const recentFrom=room.items[SAVED_MESSAGES]?.seq ?? room.next;
    const files=room.files.map(({id,name,meta,size,at},i)=>({id,name,meta,size,at,saved:i<SAVED_FILES}));
    return {room:(changed || activate) ? room : undefined,response:json({...info,
      first:room.items[0]?.seq ?? room.next,savedThrough,recentFrom,items,files})};
  }
  if(op==="files"){
    const id=args.id;
    if(typeof id!=="string"||!/^[\w-]{16}$/.test(id))return reject(invalid());
    const file=(room.files||[]).find(f=>f.id===id);
    const box=file && (file.box ?? readBox?.(id));
    return box ? {response:json({...file,box})} : reject(fail(404,"File unavailable."));
  }
  if(op==="file"){
    const {id,name,size,iv,box}=args;
    let meta;
    if (room.suite===2) {
      if (name!=="attachment" || typeof args.meta?.id!=="string" || !/^[\w-]{16}$/.test(args.meta.id) ||
          typeof args.meta.box!=="string" || !/^[\w-]{24,1024}$/.test(args.meta.box)) return reject(invalid());
      meta={id:args.meta.id,box:args.meta.box};
    }
    if(typeof id!=="string"||!/^[\w-]{16}$/.test(id)||typeof name!=="string"||name.length>120||/[\/\\\x00-\x1f]/.test(name)||name.startsWith(".")||typeof size!=="number"||!Number.isInteger(size)||size<1||size>1024*1024||typeof iv!=="string"||!/^[\w-]{16}$/.test(iv)||typeof box!=="string"||box.length>1400000||!/^[\w-]+$/.test(box)||Math.abs(box.length-Math.ceil((size+16)*4/3))>3)return reject(invalid());
    if((room.files||[]).some(f=>f.id===id))return reject(fail(409,"File already uploaded."));
    if(room.files.length>=2*SAVED_FILES)return reject(fail(409,"Eight recent files are still available. Try again when one expires."));
    room.writes=room.writes.filter(t=>now-t<60000);
    if(room.writes.length>=60)return reject(crowded());
    room.files=[...(room.files||[]),{id,name,meta,size,iv,box,at:now}];
    room.writes.push(now);
    return {room,response:json({id})};
  }
  if (op === "unsubscribe") {
    room.devices = room.devices.filter(s => s.device !== device);
    return {room,response:json({alerts:false})};
  }
  room.writes = room.writes.filter(t => now - t < 60000);
  if (room.writes.length >= 60) return reject(crowded());
  if (op === "subscribe") {
    if (!env.VAPID_PRIVATE_JWK || !env.VAPID_PUBLIC_KEY) return reject(fail(503,"Push is unavailable."));
    if (!pushURL(endpoint)) return reject(fail(400,"This push provider is unsupported."));
    const others = room.devices.filter(s => s.device !== device && s.endpoint !== endpoint);
    if (others.length >= 12) return reject(fail(409,"This room has reached its notification limit."));
    room.devices = [...others, {device,endpoint}];
    room.writes.push(now);
    return {room,response:json({alerts:true})};
  }
  if (op !== "send" || typeof id !== "string" || !/^[\w-]{16}$/.test(id) ||
      typeof box !== "string" || box.length < 24 || box.length > 5484 || !base64.test(box)) return reject(invalid());
  const existing = room.items.find(item => item.id === id);
  if (existing) return reject(existing.box === box ? json({seq:existing.seq}) : fail(409,"Message conflict."));
  room.writes.push(now);
  const item = {seq:room.next++, id, box, at:now};
  room.items.push(item);
  if (room.items.length>2*SAVED_MESSAGES) room.items.splice(SAVED_MESSAGES,1);
  const targets = room.devices.filter(s => s.device !== device);
  return {room, response:json({seq:item.seq}), targets};
}

export async function deliver(targets, env, remove, send = notify) {
  await Promise.allSettled(targets.map(async ({endpoint,device}) => {
    if (await send(endpoint,env)) await remove(device,endpoint);
  }));
}
