// Shared loopback transport for the synthetic media experiments. Never persist request bodies or credentials.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { once } from "node:events";
import { AppServer } from "./appserver.ts";
import { forwardHeaders, routeOf } from "../../plugin/src/proxy.ts";
import { decodeBody, encodeBody, outboundProxy, parseBody } from "../../plugin/src/core/engine/transport.ts";
import { closeConnections, sendUpstream } from "../../plugin/src/core/engine/upstream.ts";

type Json = Record<string, any>;

export type Trial = {
  step: number; compact?: boolean; requests: number; bytes: number; wire: number; status: number;
  meter?: { input: number; cached: number | null }; encoding?: string; endpoint?: string;
};

export function compactUsage(text: string): Trial["meter"] {
  const entries = text.startsWith("{") ? [text] : text.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5));
  for (const entry of entries.reverse()) {
    let data: Json;
    try { data = JSON.parse(entry); } catch { continue; }
    const usage = data?.usage ?? data?.response?.usage;
    if (Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens > 0) {
      const cached = usage.input_tokens_details?.cached_tokens ?? usage.cached_input_tokens;
      return { input: usage.input_tokens, cached: Number.isSafeInteger(cached) ? cached : null };
    }
  }
}

export async function withMediaServer<T extends Trial>(
  mode: string, model: string, current: () => T | undefined,
  compose: (input: Json[], trial: T) => Json[], execute: (app: AppServer, root: string) => Promise<void>,
) {
  const parent = resolve("local/av-cache");
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, mode + "-"));
  const work = join(root, "empty");
  mkdirSync(work);
  const endpoint = "/backend-api/codex/responses";
  const host = "chatgpt.com";
  const target = { host, port: 443, secure: true, via: outboundProxy(process.env, undefined, host) };
  const catalogue = JSON.parse(readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"), "utf8"));
  assert(catalogue.models.some((m: Json) => m.slug === model), "Model missing in the local Codex catalog");
  const relay = createServer({ maxHeaderSize: 256 * 1024 }, async (req, res) => {
    const trial = current();
    const path = req.url ?? "";
    const isCompact = path === endpoint + "/compact" || path === "/backend-api/codex/compact";
    if (req.method === "GET" && req.url?.startsWith("/backend-api/codex/models")) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ models: catalogue.models }));
      return;
    }
    if (!trial || req.method !== "POST" || (path !== endpoint && !(trial.compact && isCompact)) || routeOf(path, req.headers)?.host !== host) {
      res.writeHead(404).end(); return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const encoding = req.headers["content-encoding"];
      const body = parseBody(Buffer.concat(chunks), encoding).parsed?.json;
      assert(body && body.model === model && (body.reasoning?.effort === "low" || (trial.compact && body.reasoning?.effort == null)) && !body.previous_response_id,
        JSON.stringify({ model: body?.model, effort: body?.reasoning?.effort, encoding, previous: !!body?.previous_response_id }));
      trial.endpoint = path.split("/").at(-1);
      trial.encoding = encoding ?? "identity";
      body.input = compose(body.input, trial);
      if (mode === "video") body.tools = [...(body.tools ?? []), { type: "video_read", execution: "client" }];
      const decoded = Buffer.from(JSON.stringify(body));
      const wire = encodeBody(decoded, encoding);
      assert.equal(++trial.requests, 1, "unexpected extra request");
      trial.bytes = decoded.length;
      trial.wire = wire.length;
      const headers = forwardHeaders(req.headers, host);
      headers["content-length"] = String(wire.length);
      const signal = AbortSignal.timeout(90_000);
      const answer = await sendUpstream(target, { method: "POST", path, headers, body: wire }, signal);
      trial.status = answer.status;
      if (trial.compact && answer.status === 200) {
        // /compact can return usage in JSON even when the desktop token counter is unchanged.
        const chunks: Buffer[] = [];
        for await (const bytes of answer.body) chunks.push(bytes);
        const raw = Buffer.concat(chunks);
        const decoded = decodeBody(raw, answer.headers["content-encoding"] as string | undefined);
        if (decoded) trial.meter = compactUsage(decoded.toString("utf8"));
        res.writeHead(answer.status, answer.headers).end(raw);
        return;
      }
      res.writeHead(answer.status, answer.headers);
      res.on("close", () => { if (!res.writableFinished) answer.cancel(); });
      answer.body.on("error", () => res.destroy()).pipe(res);
    } catch (err) {
      console.error(String(err).slice(0, 300));
      if (!res.headersSent) res.writeHead(400);
      res.end("fixture relay failed");
    }
  });
  relay.on("clientError", (error, socket) => { if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") console.warn(error.name); socket.destroy(); });
  relay.on("upgrade", (_, socket) => socket.end("HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const addr = relay.address();
  assert(addr && typeof addr === "object");
  const config = [
    'openai_base_url="http://localhost:' + addr.port + '/backend-api/codex"', "features.respect_system_proxy=true",
    "notify=[]", 'web_search="disabled"', 'model_reasoning_effort="low"', "features.shell_tool=false", "features.multi_agent=false",
    ...["node_repl", "blender", "codegraph", "drawio"].map(key => "mcp_servers." + key + ".enabled=false"),
    ...["computer-use@openai-bundled", "unified-computer-use@openai-bundled", "chrome@openai-bundled",
      "browser@openai-bundled", "codex-app-tools@openai-bundled", "codex-attachment-manager@codex-attachment-manager"]
      .map(key => "plugins." + key + ".enabled=false"),
  ];
  const app = new AppServer("codex", config.flatMap(c => ["-c", c]), { NO_PROXY: undefined, no_proxy: undefined }, join(root, "app.log"));
  console.log("Run:", root);
  try {
    await app.initialize({ experimentalApi: true });
    await execute(app, root);
  } finally {
    relay.close();
    relay.closeAllConnections();
    closeConnections();
    await app.stop();
  }
}
