import {localServer} from "../local.mjs";
import {request} from "node:http";
import {once} from "node:events";
import {random} from "../public/crypto.mjs";
import assert from "node:assert/strict";

// Exercise the public-facing adapter without creating a tunnel or using DNS.
const {server,setOrigin} = localServer({share:true});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const host = "test.invalid", token = random(32), device = random(16);
function visit(path,body,hostname=host) {
  return new Promise((resolve,reject) => {
    const req = request({
      host:"127.0.0.1",port:server.address().port,path,method:body ? "POST":"GET",
      headers:{host:hostname,origin:"https://"+host,"content-type":"application/json",authorization:"Bearer "+token}
    },res => {
      let data = "";
      res.on("data",chunk => data += chunk);
      res.on("end",() => resolve({status:res.statusCode,data}));
    });
    req.on("error",reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
try {
  assert.equal((await visit("/")).status,403);
  setOrigin("https://"+host);
  assert.equal((await visit("/",undefined,"other.invalid")).status,403);
  assert.equal((await visit("/")).status,200);
  assert.equal((await visit("/api/create",{device})).status,200);
  assert.equal((await visit("/api/sync",{device,after:0})).status,200);
  for (const path of ["/control","/api/control","/keys.mjs","/local.mjs","/../Panel.swift","/inbox-files","/api/info/other"]) {
    assert.equal((await visit(path)).status,404);
  }
  assert.equal(JSON.parse((await visit("/api/info")).data).pushKey.length,87);
  console.log("PASS: loopback adapter with simulated public Host and Origin, allowed assets and isolated room API");
} finally {server.close();}
