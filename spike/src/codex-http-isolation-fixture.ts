// Preloaded in the synthetic engine and all its workers. Route TLS only to
// the test's local h2c server and pause the first marked rollout read in place.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join } from "node:path";
import tls from "node:tls";
import { isMainThread } from "node:worker_threads";
import zlib from "node:zlib";

const port = Number(process.env.CAM_TEST_UPSTREAM_PORT);
const root = process.env.CAM_DATA_DIR;
const marker = process.env.CAM_TEST_ROLLOUT_MARKER;
if (!port || !root || !marker) throw Error("missing isolation fixture");
if (!isMainThread && fs.existsSync(join(root, "no-worker"))) process.exit(1);
const compress = zlib.zstdCompress;
zlib.zstdCompress = ((data: Buffer, done: (error: Error | null, out?: Buffer) => void) => {
  if (fs.existsSync(join(root!, "no-compression"))) return done(new Error("test encoder failure"));
  return compress(data, done);
}) as typeof zlib.zstdCompress;
tls.connect = ((_options: tls.ConnectionOptions, ready: () => void) =>
  Object.assign(net.connect(port, "127.0.0.1", ready), { alpnProtocol: "h2" })) as typeof tls.connect;

const read = fs.readSync;
const entered = join(root, "entered"), release = join(root, "release");
fs.readSync = ((fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
  const count = read(fd, buffer, offset, length, position);
  if (count >= marker.length && Buffer.isBuffer(buffer) &&
      buffer.subarray(offset, offset + count).includes(marker) && !fs.existsSync(entered)) {
    fs.writeFileSync(entered, "");
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 60_000;
    while (!fs.existsSync(release)) {
      if (Date.now() > deadline) throw Error("isolation gate abandoned");
      Atomics.wait(wait, 0, 0, 20);
    }
  }
  return count;
}) as typeof fs.readSync;
syncBuiltinESMExports();
