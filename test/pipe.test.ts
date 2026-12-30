import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { handleBrokenPipe } from "../src/pipe.js";

describe("broken stdout pipe (#173)", () => {
  it("exits with 0 on EPIPE", () => {
    const stream = new EventEmitter();
    const exits: number[] = [];
    handleBrokenPipe(stream, (code) => exits.push(code));
    stream.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    expect(exits).toEqual([0]);
  });

  it("rethrows any other stream error", () => {
    const stream = new EventEmitter();
    handleBrokenPipe(stream, () => {});
    const other = Object.assign(new Error("write ENOSPC"), { code: "ENOSPC" });
    expect(() => stream.emit("error", other)).toThrow(other);
  });
});
