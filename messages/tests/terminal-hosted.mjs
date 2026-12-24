// Opt-in live check. A new private room with two in-memory clients.
// No access to real saved invites. No clipboard, Web Push or other recipients.
import assert from "node:assert/strict";
import {Rooms,configuredOrigin} from "../terminal/rooms.mjs";

const origin=configuredOrigin();
const memory={load:()=>({rooms:[]}),save:()=>{}};
const received=[];
const mac=new Rooms(origin,memory,()=>{},(_,n)=>received.push(n));
const peer=new Rooms(origin,memory);
const main=await mac.join();
const other=await peer.join(origin+"/#join="+main.seed);
await mac.send(main,"Private connection check");
await peer.sync(other);
assert.equal(other.messages.at(-1).text,"Private connection check");
assert.equal(other.messages.at(-1).mine,false);
await peer.send(other,"Connection verified");
await mac.sync(main);
await mac.sync(main);
assert.equal(main.messages.at(-1).text,"Connection verified");
assert.deepEqual(received,[1]);
console.log("PASS hosted room creation, invite, two-way messaging and a single incoming event.");
