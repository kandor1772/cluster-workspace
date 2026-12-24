// Test only the newly deployed site, in two disposable Chrome profiles.
import {createRequire} from "node:module";
import assert from "node:assert/strict";
const {chromium} = createRequire(import.meta.url)("playwright");
const origin = process.argv[2];
assert.match(origin,/^https:\/\/cluster-control-relay\.[a-z0-9-]+\.workers\.dev$/);
// Use a new non-incognito profile for Web Push. An empty user data path
// makes Playwright create a temporary directory and clean it up on close.
const browser = await chromium.launch({channel:"chrome",headless:true});
const phone = await chromium.launchPersistentContext("",{channel:"chrome",headless:true,
  ignoreDefaultArgs:["--disable-background-networking"],
  viewport:{width:390,height:844},hasTouch:true,isMobile:true,permissions:["notifications"]});
const errors = [];
try {
  const desk = await browser.newContext({permissions:["clipboard-read","clipboard-write"]});
  const a = await desk.newPage(), b = await phone.newPage();
  for (const page of [a,b]) {
    page.setDefaultTimeout(14000);
    page.on("pageerror",err => errors.push(err.name));
  }
  await a.goto(origin);
  await a.click("#create");
  await a.click("#copyInvite");
  const link = await a.evaluate(() => navigator.clipboard.readText());
  assert.ok(link.startsWith(origin+"/#join="));
  await b.goto(link);
  await b.waitForFunction(() => !!navigator.serviceWorker?.controller);
  await b.locator("#composer").waitFor();
  assert.equal(await b.evaluate(() => location.hash),"");
  async function send(from,to,message) {
    await from.fill("#draft",message);
    await from.click("#send");
    await to.getByText(message,{exact:true}).waitFor();
  }
  await send(a,b,"Private test from desktop");
  await send(b,a,"Private test from mobile");
  assert.deepEqual(errors,[]);
  console.log("PASS: permanent HTTPS app, real invite and two-way browser exchange");
  if (process.argv.includes("--push")) {
    console.log("Test profile notification permission:",await b.evaluate(() => Notification.permission));
    b.on("response",res => {if (res.url() === origin+"/api/subscribe") console.log("Relay subscription HTTP status",res.status());});
    await b.click("#alerts");
    await b.click("#confirm");
    try {
      await b.waitForFunction(() => document.querySelector("#alerts span").textContent === "Alerts on" ||
        document.querySelector("#banner").textContent.length > 0,{}, {timeout:90000});
      assert.equal(await b.locator("#alerts span").textContent(),"Alerts on");
    } catch {
      console.log("Notification subscription not established:",(await b.locator("#banner").textContent()).slice(0,140));
      throw Error("The test browser could not subscribe.");
    }
    try {
      console.log("PASS: registered a real push subscription in a disposable profile");
      await send(a,b,"Notification test");
      await b.waitForFunction(async () => {
        const reg = await navigator.serviceWorker.ready;
        const list = await reg.getNotifications();
        return list.some(note => note.title === "Cluster Relay" && note.body === "You have a new private message.");
      },{},{timeout:40000});
      console.log("PASS: generic Web Push notification received by Chrome");
    } finally {
      await b.click("#alerts");
      await b.click("#confirm");
      await b.getByText("Alerts off",{exact:true}).waitFor();
      console.log("PASS: test subscription removed");
    }
  }
} finally {
  await phone.close();
  await browser.close();
}
