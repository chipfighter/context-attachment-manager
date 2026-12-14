// Passive loopback meter for the synthetic signed-in CLI benchmark only.
// Never persist headers, request contents, output, ids or tool arguments.
import { createServer, connect, type Socket } from "node:net";
import { once } from "node:events";
import { zstdDecompressSync, inflateRawSync, constants } from "node:zlib";
import { findImages } from "../../plugin/src/adapters/protocols/openai-responses/images.ts";

export async function meter(port: number) {
  const rows: Record<string, any>[] = [], sockets = new Set<Socket>();
  let number = 0;
  const server = createServer(client => {
    const engine = connect(port, "127.0.0.1");
    const stop = () => { client.destroy(); engine.destroy(); sockets.delete(client); };
    sockets.add(client);
    for (const s of [engine, client]) { s.on("close", stop); s.on("error", stop); }
    let reading = true, ws = false, n = 0;
    let dictionary = Buffer.alloc(0) as Buffer;
    let firstTurn: string | undefined;
    let pending = Buffer.alloc(0) as Buffer;
    client.on("data", (buf: Buffer) => {
      if (!reading) return;
      pending = pending.length ? Buffer.concat([pending, buf]) : buf;
      if (!ws) {
        const end = pending.indexOf("\r\n\r\n");
        if (end < 0) return;
        const headers = pending.toString("latin1", 0, end);
        if (!/^GET .*responses\b/.test(headers) || !/upgrade: websocket/i.test(headers)) {
          reading = false; pending = Buffer.alloc(0); return;
        }
        n = ++number;
        rows.push({ n, upgrade:true, deflate:/permessage-deflate/i.test(headers), turn:/x-codex-turn-metadata/i.test(headers) });
        pending = pending.subarray(end + 4);
        ws = true;
      }
      while (pending.length >= 2) {
        const op = pending[0] & 15;
        let size = pending[1] & 127;
        const offset = size === 127 ? 10 : size === 126 ? 4 : 2;
        if (pending.length < offset + 4) return;
        if (size === 127) size = Number(pending.readBigUInt64BE(2));
        else if (size === 126) size = pending.readUInt16BE(2);
        if (!(pending[1] & 128) || size > 32*1024**2) { reading=false; return; }
        const bytes = offset + 4 + size;
        if (pending.length < bytes) return;
        const row: Record<string,any> = { n, op, bytes, bits: pending[0] >> 4 };
        rows.push(row);
        let data = Buffer.from(pending.subarray(offset + 4, bytes)) as Buffer;
        for (let i = 0; i < size; i++) data[i] ^= pending[offset + (i & 3)];
        pending = pending.subarray(bytes);
        if (op !== 1 && op !== 2) continue;
        try {
          if (row.bits & 4) {
            data = inflateRawSync(Buffer.concat([data, Buffer.from([0,0,255,255])]), { finishFlush: constants.Z_SYNC_FLUSH, dictionary });
            dictionary = Buffer.from(Buffer.concat([dictionary,data.subarray(-32768)]).subarray(-32768));
          }
          if (data.length > 4 && data.readUInt32LE() === 0xfd2fb528) { row.zstd = true; data = zstdDecompressSync(data); }
          const j = JSON.parse(data.toString());
          const input = Array.isArray(j.input) ? j.input : [];
          const images = findImages(input);
          if (j.generate !== false) firstTurn ??= j.client_metadata?.turn_id;
          Object.assign(row, { create: j.type === "response.create", generate: j.generate !== false, prev: !!j.previous_response_id,
            firstTurn: firstTurn === j.client_metadata?.turn_id, turn: !!j.client_metadata?.turn_id, thread: !!j.client_metadata?.thread_id,
            length: input.length, images: images.length, base64: images.reduce((a,i)=>a+i.base64Chars,0),
            kinds: input.slice(-5).map((i:any)=>i.type), fields: Object.keys(j), metadata: Object.keys(j.client_metadata ?? {}) });
        } catch { row.opaque = true; }
      }
    });
    client.pipe(engine); engine.pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("meter unavailable");
  return { port: addr.port, rows, disconnect: () => { for (const s of sockets) s.destroy(); },
    close() { server.close(); for (const s of sockets) s.destroy(); } };
}
