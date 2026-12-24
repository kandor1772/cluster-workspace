import {DurableObject} from "cloudflare:workers";
import {security, handle, transact, deliver, crowded, fail, maintain, nextAlarm} from "./relay.mjs";

export class ChatRoom extends DurableObject {
  read() {
    const row = this.ctx.storage.sql.exec("SELECT data FROM room WHERE id=1").toArray()[0];
    return row ? JSON.parse(row.data) : null;
  }
  save(room) {
    // File ciphertext can be 1.4 MB each. Keep it out of the bounded chat row.
    // Older rows containing inline ciphertext migrate in the same transaction.
    const sql=this.ctx.storage.sql;
    this.ctx.storage.transactionSync(()=>{
      if (room.files?.length) {
        sql.exec("CREATE TABLE IF NOT EXISTS payloads(id TEXT PRIMARY KEY, box TEXT)");
        for (const file of room.files) if (file.box) {
          sql.exec("INSERT OR REPLACE INTO payloads VALUES(?, ?)",file.id,file.box);
          delete file.box;
        }
        const ids=room.files.map(f=>f.id);
        sql.exec("DELETE FROM payloads WHERE id NOT IN ("+ids.map(()=>"?").join(",")+")",...ids);
      }
      sql.exec("INSERT OR REPLACE INTO room VALUES(1, ?)", JSON.stringify(room));
    });
  }
  async schedule(room) {
    const time=nextAlarm(room);
    if (time===null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(time);
  }
  async alarm() {
    const room = this.read();
    if (room) {
      if (maintain(room,Date.now())) this.save(room);
      await this.schedule(room);
    } else {
      await this.ctx.storage.deleteAll();
    }
  }
  async run(op, args) {
    // No await between reading and writing. SQLite operations run in the object's input gate.
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS room(id INTEGER PRIMARY KEY, data TEXT)");
    const result = transact(this.read(),op,args,this.env,Date.now(),id=>
      this.ctx.storage.sql.exec("SELECT box FROM payloads WHERE id=?",id).toArray()[0]?.box);
    if (result.remove) {
      this.ctx.storage.transactionSync(()=>{
        this.ctx.storage.sql.exec("DROP TABLE IF EXISTS payloads");
        this.ctx.storage.sql.exec("DELETE FROM room WHERE id=1");
      });
      await this.ctx.storage.deleteAlarm();
    } else if (result.room) {
      this.save(result.room);
      await this.schedule(result.room);
    }
    if (result.targets?.length) {
      this.ctx.waitUntil(deliver(result.targets, this.env, (device, endpoint) => {
        const room = this.read();
        if (!room) return;
        room.devices = room.devices.filter(d => d.device !== device || d.endpoint !== endpoint);
        this.save(room);
      }));
    }
    return result.response;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" && !["localhost","127.0.0.1"].includes(url.hostname)) {
      return fail(403, "HTTPS required.");
    }
    if (url.pathname.startsWith("/api/")) {
      const key = request.headers.get("CF-Connecting-IP") || "local";
      const limiter = ["/api/create","/api/pin-start","/api/pin-match"].includes(url.pathname) ? env.CREATES : env.REQUESTS;
      if (!(await limiter.limit({key})).success) return crowded();
      return handle(request, env, (name, op, data) => env.ROOMS.getByName(name).run(op, data));
    }
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body,asset);
    for (const [name, value] of Object.entries(security)) response.headers.set(name, value);
    return response;
  }
};
