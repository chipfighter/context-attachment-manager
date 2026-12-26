// Intercept both outbound paths before runProxy starts. The mock reconstructs
// the provider's context from accepted frames and checks every WAV and PNG.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage } from "node:http";
import { registerHooks } from "node:module";
import { createConnection } from "node:net";
import { decodeBody, type connectUpstream as connect } from "../../plugin/src/core/engine/transport.ts";
import { sendUpstream as send } from "../../plugin/src/core/engine/upstream.ts";
import { WsDecoder, wsFrame } from "../../plugin/src/core/engine/ws-frames.ts";
import { loopbackRequest } from "./v20-replay-host.ts";
export * from "../../plugin/src/core/engine/transport.ts";

type Json = Record<string, any>;
let port = 0;
export const connectUpstream: typeof connect = async (_via, host, _signal, target = 443, secure = true) => {
  assert(port && host === "chatgpt.com" && target === 443 && secure);
  const socket = createConnection({ host: "127.0.0.1", port });
  await once(socket, "connect");
  return socket;
};
export const sendUpstream: typeof send = (target, out, signal) => {
  assert(port && target.host === "chatgpt.com" && target.port === 443 && target.secure);
  return send({ host: "127.0.0.1", port, secure: false, via: null }, out, signal);
};

export async function mockPeer(account: string, model: string, engine: number) {
  const delta = process.env.CAM_AUDIO_WS === "1";
  const ext = process.env.CAM_VIDEO_TRIAL === "1" ? ".mp4" : ".wav";
  const originals = ["old", "new"].map(name => readFileSync(name + ext));
  const video = ext === ".mp4" ? (await import("./c5-host-video.ts")).videoChecks(originals) : undefined;
  const file = "take" + ext, path = "project/" + file;
  const tool = video ? "cam_view_clip" : "cam_listen";
  const groups = [[1], [2], [1, 2]];
  const calls = groups.map((_, i) => {
    const clip = { file, ...video?.spec };
    const clips = i < 2 ? [clip] : groups[i].map(revision => ({ ...clip, revision }));
    return { type: "custom_tool_call", name: "exec", namespace: "functions", status: "completed",
      id: "ctc_" + i, call_id: "call_" + i,
      input: "const r=await tools.mcp__codex_attachment_manager__" + tool + "(" + JSON.stringify({ clips }) +
        ");text(r.content[0].text);" };
  });
  const frames: Json[] = [];
  let warmups = 0, upgrades = 0, refused = 0, thread = "", turn = "", context: Json[] = [];
  function check(req: IncomingMessage) {
    assert(req.socket.localAddress === "127.0.0.1" && req.socket.remoteAddress === "127.0.0.1");
    assert(req.headers.host === "chatgpt.com" && !req.headers.origin);
    if (req.url !== "/backend-api/codex/responses") return false;
    assert(req.headers.authorization === "Bearer c5-offline" && req.headers["chatgpt-account-id"] === account);
    return true;
  }
  function respond(req: IncomingMessage, data: Buffer, emit: (event: Json) => void) {
    const ws = req.method === "GET", q = JSON.parse(data.toString());
    const n = frames.length, warm = q.generate === false;
    const id = warm ? "resp_warm" : "resp_" + n;
    if (ws) assert.equal(q.type, "response.create");
    if (warm) {
      assert(ws && !n && !q.input.length && !warmups);
      warmups++;
    } else {
      assert(n <= calls.length && q.model === model && q.stream);
      const meta = ws ? q.client_metadata : JSON.parse(String(req.headers["x-codex-turn-metadata"]));
      thread ||= meta.thread_id;
      turn ||= meta.turn_id;
      assert(meta.thread_id === thread && meta.turn_id === turn);
      assert.equal(q.client_metadata.session_id, thread);
      assert.equal(q.client_metadata.root_turn_id, turn);
      assert.equal(JSON.parse(q.client_metadata["x-codex-turn-metadata"]).turn_id, turn);
      if (ws && n) {
        assert.equal(q.previous_response_id, "resp_" + (n - 1));
        assert.equal(q.input.length, 1);
        assert.equal(q.input[0].type, "custom_tool_call_output");
        context.push(...q.input);
      } else {
        assert(!q.previous_response_id || (ws && warmups && q.previous_response_id === "resp_warm"));
        assert(q.input.some((i: Json) => i.role === "user"));
        context = q.input.slice();
      }
      const outputs = context.filter(i => i.type === "custom_tool_call_output");
      assert.equal(outputs.length, n);
      for (const [i, result] of outputs.entries()) {
        const call = context[context.indexOf(result) - 1];
        assert(call.id === calls[i].id && call.input === calls[i].input && call.call_id === calls[i].call_id);
        assert.equal(result.call_id, calls[i].call_id);
        assert(Array.isArray(result.output));
        if (video) { video.check(result.output, groups[i]); continue; }
        const audio = result.output.filter((p: Json) => p.type === "input_audio");
        assert.equal(audio.length, groups[i].length);
        for (const [j, part] of audio.entries()) {
          const revision = groups[i][j];
          const label = result.output[result.output.indexOf(part) - 1];
          assert(label.text.startsWith("Attached #" + (j + 1) + " revision " + revision + " "));
          assert(part.audio_url === "data:audio/wav;base64," + originals[revision-1].toString("base64"));
        }
      }
      const audio = data.toString().split('"audio_url"').length - 1;
      assert.equal(audio, ws && n ? groups[n - 1].length : groups.slice(0, n).flat().length);
      const images = data.toString().split('"image_url"').length - 1;
      assert.equal(images, video ? audio * video.spec.limit : 0);
      frames.push({ wire: ws ? "ws" : "http", prev: q.previous_response_id, audio, ...(video && { images }), bytes: data.length });
      if (n < 2) writeFileSync(path, originals[n]);
    }
    const response = { id, model, status: "in_progress", output: [] };
    emit({ type: "response.created", response });
    const output: Json[] = [];
    if (!warm) {
      const item = calls[n] ?? { type: "message", id: "msg_ack", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: video ? "CLIP_MATCH" : "WAV_MATCH", annotations: [] }] };
      output.push(item);
      context.push(item);
      emit({ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } });
      emit({ type: "response.output_item.done", output_index: 0, item });
    }
    emit({ type: "response.completed", response: { ...response, status: "completed", output } });
  }
  const server = createServer(async (req, res) => {
    if (!check(req)) { res.writeHead(404).end(); return; }
    assert.equal(req.method, "POST");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = decodeBody(Buffer.concat(chunks), req.headers["content-encoding"]);
    assert(data);
    res.writeHead(200, { "content-type": "text/event-stream" });
    respond(req, data, e => res.write("event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n"));
    res.end();
  });
  server.on("upgrade", (req, socket, head) => {
    assert(check(req) && req.headers["sec-websocket-extensions"]?.includes("permessage-deflate"));
    upgrades++;
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
      "Sec-WebSocket-Accept: " + accept + "\r\nSec-WebSocket-Extensions: permessage-deflate; client_no_context_takeover; server_no_context_takeover\r\n\r\n");
    const decoder = new WsDecoder({ masked: true, deflate: true, noContext: true, maxBytes: 4 * 1024 ** 2 });
    socket.on("error", () => socket.destroy());
    socket.once("end", () => socket.end());
    socket.once("close", () => decoder.finish());
    function read(chunk: Buffer) {
      for (const m of decoder.push(chunk)) {
        if (m.opcode === 8) return socket.end(wsFrame(8, m.data, { masked: false }));
        if (m.opcode === 9) { socket.write(wsFrame(10, m.data, { masked: false })); continue; }
        assert.equal(m.opcode, 1);
        respond(req, m.data, e => socket.write(wsFrame(1, Buffer.from(JSON.stringify(e)), { masked: false, deflate: true })));
      }
    }
    socket.on("data", read);
    read(head);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  port = address.port;
  const proxy = new URL("../../plugin/src/proxy.ts", import.meta.url).href;
  const hooks = new Set(["./core/engine/upstream.ts", "./core/engine/transport.ts"]);
  registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL !== proxy || !hooks.delete(specifier)) return next(specifier, context);
    return { shortCircuit: true, url: import.meta.url };
  } });
  const { runProxy } = await import(proxy);
  assert(!hooks.size);
  await runProxy();
  process.on("uncaughtException", reason => { console.error(reason); process.exit(1); });
  process.on("unhandledRejection", reason => { console.error(reason); process.exit(1); });
  // Offline CLI requests may omit auth. Supply only synthetic identity
  // headers and the local Host. Pass bodies and WebSocket frames unchanged.
  function forward(req: IncomingMessage) {
    assert(loopbackRequest(req) && !req.headers["chatgpt-account-id"]);
    assert(!req.headers.authorization || req.headers.authorization === "Bearer c5-offline");
    return request({ host: "127.0.0.1", port: engine, path: req.url, method: req.method,
      headers: { ...req.headers, host: "127.0.0.1:" + engine, authorization: "Bearer c5-offline", "chatgpt-account-id": account } });
  }
  const bridge = createServer((req, res) => {
    if (!loopbackRequest(req) || req.method !== "POST") { res.writeHead(404).end(); return; }
    const out = forward(req);
    out.on("response", reply => { res.writeHead(reply.statusCode!, reply.headers); reply.pipe(res); });
    req.pipe(out);
  });
  bridge.on("upgrade", (req, client, head) => {
    const out = forward(req);
    client.on("error", () => client.destroy());
    out.on("response", reply => {
      assert.equal(reply.statusCode, 426);
      refused++;
      reply.resume();
      client.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    });
    out.on("upgrade", (reply, socket, start) => {
      const lines = Object.entries(reply.headers).map(([k, v]) => k + ": " + v);
      client.write("HTTP/1.1 101 Switching Protocols\r\n" + lines.join("\r\n") + "\r\n\r\n");
      if (start.length) client.write(start);
      if (head.length) socket.write(head);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => client.destroy());
      client.on("close", () => socket.destroy());
      socket.pipe(client).pipe(socket);
    });
    out.end();
  });
  await new Promise<void>(resolve => bridge.listen(0, "127.0.0.1", resolve));
  const local = bridge.address();
  assert(local && typeof local === "object");
  return { chat: "http://127.0.0.1:" + local.port, report(expectedThread: string, expectedTurn: string) {
    assert(thread === expectedThread && turn === expectedTurn && upgrades === 1);
    assert.equal(refused, delta ? 0 : 1);
    assert.deepEqual(frames.map(r => r.wire), Array(calls.length + 1).fill(delta ? "ws" : "http"));
    return { ...(video && { tool }), delta, upgrades, refused, warmups, frames };
  } };
}
