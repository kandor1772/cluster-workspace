// Mac adapter. Loopback only. A temporary HTTPS tunnel requires an explicit --share.
// Only the fixed set of web assets and the encrypted room API are reachable.
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {pathToFileURL} from "node:url";
import {pushKeys} from "./keys.mjs";
import {security, handle, transact, deliver, crowded, fail, maintain} from "./relay.mjs";

const assets = new Map(Object.entries({
  "/":"text/html; charset=utf-8", "/app.mjs":"text/javascript", "/crypto.mjs":"text/javascript",
  "/style.css":"text/css", "/sw.js":"text/javascript", "/manifest.webmanifest":"application/manifest+json",
  "/icon-192.png":"image/png", "/icon-512.png":"image/png"
}));

export function localServer({share=false, env=pushKeys(), sendPush}={}) {
  const rooms = new Map();
  const limits = new Map();
  let origin = "";
  function cleanup() {
    for (const r of rooms.values()) maintain(r,Date.now());
    for (const [ip,entry] of limits) if (entry.until <= Date.now()) limits.delete(ip);
  }
  const interval = setInterval(cleanup, 30000);
  interval.unref();
  function route(name,op,args) {
    if ((op === "create" || op==="pin-start") && rooms.size >= 100) return crowded();
    const result = transact(rooms.get(name), op, args, env);
    if (result.remove) rooms.delete(name);
    else if (result.room) rooms.set(name,result.room);
    if (result.targets?.length) {
      void deliver(result.targets, env, (device,endpoint) => {
        const room = rooms.get(name);
        if (room) room.devices = room.devices.filter(s => s.device !== device || s.endpoint !== endpoint);
      }, sendPush);
    }
    return result.response;
  }
  async function dispatch(req) {
    const expected = origin || (!share && "http://127.0.0.1:" + server.address().port);
    if (!expected || req.headers.host !== new URL(expected).host || !req.url.startsWith("/") ||
        req.url.startsWith("//") || req.url.includes("\\")) return fail(403,"Invalid host.");
    const url = new URL(req.url, expected);
    if (url.origin !== expected) return fail(403,"Invalid origin.");
    if (req.method === "GET" && assets.has(url.pathname)) {
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      return new Response(readFileSync(new URL("./public"+path,import.meta.url)), {
        headers:{...security,"Content-Type":assets.get(url.pathname)}
      });
    }
    if (!url.pathname.startsWith("/api/")) return fail(404,"Unknown route.");
    const ip = share ? req.headers["cf-connecting-ip"] || "tunnel" : "local";
    const previous = limits.get(ip);
    const entry = previous?.until > Date.now() ? previous : {until:Date.now()+60000,count:0,creates:0};
    limits.set(ip,entry);
    if (++entry.count > 300 || (["/api/create","/api/pin-start","/api/pin-match"].includes(url.pathname) && ++entry.creates > 8)) return crowded();
    const options = {method:req.method,headers:req.headers};
    if (req.method === "POST") Object.assign(options,{body:req,duplex:"half"});
    return handle(new Request(url, options), env, route);
  }
  const server = createServer({requestTimeout:10000,headersTimeout:8000},async (req,res) => {
    try {
      const result = await dispatch(req);
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
  server.on("close", () => clearInterval(interval));
  return {server,setOrigin:url => {origin=url;}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const share = process.argv.includes("--share");
  const {server,setOrigin} = localServer({share});
  let tunnel;
  function quit() {
    if (tunnel) tunnel.kill("SIGTERM");
    server.close();
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 1000).unref();
  }
  process.on("SIGTERM",quit);
  process.on("SIGINT",quit);
  if (process.argv.includes("--panel")) {
    process.stdin.resume();
    process.stdin.once("end",quit);
  }
  server.listen(Number(process.env.RELAY_PORT || 0),"127.0.0.1",() => {
    const local = "http://127.0.0.1:" + server.address().port;
    if (!share) { console.log(local); return; }
    tunnel = spawn("/opt/homebrew/bin/cloudflared",["tunnel","--no-autoupdate","--url",local],{
      stdio:["ignore","ignore","pipe"]
    });
    let announced = false;
    tunnel.stderr.on("data",chunk => {
      const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/.exec(String(chunk))?.[0];
      if (announced || !url) return;
      announced = true;
      setOrigin(url);
      console.log(url);
    });
    tunnel.on("error",quit);
    tunnel.on("exit",() => {tunnel=undefined; quit(); process.stdin.unref?.();});
  });
}
