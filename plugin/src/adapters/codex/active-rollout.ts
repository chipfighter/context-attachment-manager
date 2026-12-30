import { closeSync, fstatSync, openSync, type Stats } from "node:fs";

// Local to a worker or managed connection. Borrow only for synchronous
// append checks, never to authorize an attachment or read an inherited cut.
// The caller must still resolve the path, stat it and check both boundaries.
const MAX_OPEN = 8;
let count = 0;
export class ActiveRollout {
  private open?: { file:string; fd:number; timer:NodeJS.Timeout };
  private closed = false;

  private release() {
    if (!this.open) return;
    const {timer,fd} = this.open;
    this.open = undefined;
    count--;
    clearTimeout(timer);
    try { closeSync(fd); } catch { /* Discard without reusing a failed descriptor. */ }
  }

  close() {
    this.closed = true;
    this.release();
  }

  borrow(file: string, observed: Stats): number | undefined {
    if (this.closed || !observed.ino || !observed.isFile() || observed.nlink !== 1) return;
    if (this.open?.file !== file) this.release();
    if (!this.open) {
      if (count >= MAX_OPEN) return;
      const fd = openSync(file,"r");
      this.open = {file,fd,timer:setTimeout(()=>this.release(),15_000).unref()};
      count++;
    }
    try {
      const actual = fstatSync(this.open.fd);
      if (actual.ino === observed.ino && actual.dev === observed.dev &&
          actual.birthtimeMs === observed.birthtimeMs && actual.nlink === observed.nlink &&
          actual.size === observed.size && actual.ctimeMs === observed.ctimeMs &&
          actual.mtimeMs === observed.mtimeMs) {
        this.open.timer.refresh();
        return this.open.fd;
      }
    } catch { /* A stale descriptor falls back to a fresh open. */ }
    this.release();
  }
}
