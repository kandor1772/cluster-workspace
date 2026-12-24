// Launch only an isolated, temporary browser profile against loopback.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdirSync} from "node:fs";
import {localServer} from "../local.mjs";
const {chromium} = createRequire(import.meta.url)("playwright");
const alerts = [];
const {server} = localServer({sendPush:async url => {alerts.push(url);return false;}});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin = "http://127.0.0.1:"+server.address().port;
const browser = await chromium.launch({channel:"chrome",headless:true});
const errors = [], wire = [];
mkdirSync(".playwright",{recursive:true});
try {
  const desk = await browser.newContext({viewport:{width:1200,height:790},permissions:["clipboard-read","clipboard-write"]});
  const mobile = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  // Permission and push transport are mocked. The real service worker registers.
  await mobile.addInitScript(() => {
    let subscription;
    Object.defineProperty(Notification,"permission",{get:() => window.allowed ? "granted" : "default"});
    Notification.requestPermission = async () => { window.allowed = true; return "granted"; };
    PushManager.prototype.getSubscription = async () => subscription;
    PushManager.prototype.subscribe = async opts => {
      if (opts.applicationServerKey.length !== 65) throw Error("invalid key");
      subscription = {endpoint:"https://web.push.apple.com/fake",unsubscribe:async () => {
        subscription = null;
        window.unsubscribed = true;
        return true;
      }};
      return subscription;
    };
  });
  const a = await desk.newPage(), b = await mobile.newPage();
  for (const p of [a,b]) {
    p.setDefaultTimeout(8000);
    p.on("pageerror", err => errors.push(err.message));
    p.on("request", req => wire.push(req.url().split("#")[0]+(req.postData()||"")+JSON.stringify(req.headers())));
    p.on("console", msg => {if (msg.type() === "error") console.log("browser",msg.text().slice(0,120));});
    await p.goto(origin);
    await p.waitForFunction(() => !!navigator.serviceWorker?.controller);
    await p.evaluate(() => document.getElementById("banner").hidden = true);
  }
  const mac=await a.evaluate(()=>navigator.platform.startsWith("Mac"));
  assert.equal(await a.locator("#macApps").isVisible(),mac);
  assert.deepEqual(await a.locator("#macApps a").evaluateAll(links=>links.map(a=>a.getAttribute("href"))),
    ["cove-mac://open","cerberus-lab://open"]);
  await a.screenshot({path:".playwright/home.png"});
  await b.screenshot({path:".playwright/phone.png",fullPage:true});
  await a.fill("#name","Pilot");
  await a.click("#create");
  await a.locator("#room").waitFor();
  assert.equal(await a.locator("#macApps").isVisible(),false);
  await a.click("#copyInvite");
  const link = await a.evaluate(() => navigator.clipboard.readText());
  assert.ok(link.startsWith(origin+"/#join="));
  const send = async (page,msg) => {
    await page.fill("#draft",msg);
    await page.click("#send");
    await page.locator("article.mine p").filter({hasText:msg}).first().waitFor();
  };
  const phrase = "Confidential test 🔒 <b>plain text</b>";
  await send(a,phrase);
  await b.goto(link);
  await b.getByText(phrase,{exact:true}).waitFor();
  assert.equal(await b.locator("article b").count(),0);
  assert.equal(await b.evaluate(() => location.hash),"");
  assert.equal(await b.evaluate(() => localStorage.length),0);
  assert.equal(alerts.length,0);
  await b.click("#alerts");
  await b.click("#confirm");
  await b.getByText("Alerts on",{exact:true}).waitFor();
  assert.equal(await b.evaluate(() => localStorage.length),1);
  await send(b,"Reply from a phone");
  await a.getByText("Reply from a phone",{exact:true}).waitFor();
  assert.equal(alerts.length,0);
  await send(a,"Another private note");
  await b.getByText("Another private note",{exact:true}).waitFor();
  assert.deepEqual(alerts,["https://web.push.apple.com/fake"]);
  await b.screenshot({path:".playwright/chat.png"});
  assert.equal(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  await b.click("#alerts");
  await b.click("#confirm");
  await b.getByText("Alerts off",{exact:true}).waitFor();
  assert.equal(await b.evaluate(() => !!window.unsubscribed),true);
  assert.equal(await b.evaluate(() => localStorage.length),0);
  await send(a,"Alerts disabled");
  assert.equal(alerts.length,1);
  await b.click("#leave");
  await b.click("#confirm");
  await b.locator("#home").waitFor();
  assert.equal(await b.evaluate(() => sessionStorage.length),0);
  await b.fill("#invite",link);
  await b.click("#join button");
  await b.getByText("Alerts disabled",{exact:true}).waitFor();
  await mobile.setOffline(true);
  await b.fill("#draft","Connection recovery check");
  await b.click("#send");
  await b.getByText(/Send unconfirmed/).waitFor();
  assert.equal(await b.inputValue("#draft"),"Connection recovery check");
  await mobile.setOffline(false);
  await b.click("#send");
  await a.getByText("Connection recovery check",{exact:true}).waitFor();
  await b.click("#alerts");
  await b.click("#confirm");
  await b.getByText("Alerts on",{exact:true}).waitFor();
  await b.click("#back");
  await mobile.setOffline(true);
  await b.click("#list button.text");
  await b.click("#confirm");
  await b.locator("#recent").waitFor({state:"hidden"});
  assert.equal(await b.evaluate(() => localStorage.length + sessionStorage.length),0);
  const hosted = await browser.newContext({viewport:{width:360,height:780},serviceWorkers:"block"});
  const start = await hosted.newPage();
  await start.addInitScript(() => {
    navigator.share = async data => window.shared = data.url;
  });
  // Simulate the HTTPS app origin, serving every request from the loopback adapter.
  await start.route("**/*",async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "relay.example") return route.abort();
    const response = await fetch(origin+url.pathname);
    return route.fulfill({status:response.status,body:Buffer.from(await response.arrayBuffer()),
      contentType:response.headers.get("content-type")});
  });
  await start.goto("https://relay.example/");
  await start.click("#shareApp",{timeout:5000});
  assert.equal(await start.evaluate(() => window.shared),"https://relay.example/");
  assert.equal(await start.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  await start.screenshot({path:".playwright/share.png",fullPage:true});
  assert.ok(!wire.some(line => [phrase,"Pilot","Reply from a phone",link.split("=")[1]].some(item => line.includes(item))));
  assert.deepEqual(errors,[]);
  console.log("PASS: desktop and mobile, encryption, reply, opt-in, opt-out, forget, retry, rejoin and clean app link");
} finally {
  await browser.close();
  server.close();
}
