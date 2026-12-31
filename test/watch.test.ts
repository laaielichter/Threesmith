import { afterEach, describe, expect, it, vi } from "vitest";
import { createWatchRunner, ignoredWatchPath } from "../src/review/watch.js";

describe("review watch", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores node_modules and .threesmith paths", () => {
    expect(ignoredWatchPath("node_modules/three/build/three.module.js")).toBe(true);
    expect(ignoredWatchPath("src/node_modules/a.js")).toBe(true);
    expect(ignoredWatchPath(".threesmith/review-last.json")).toBe(true);
    expect(ignoredWatchPath("src\\node_modules\\a.js")).toBe(true);
    expect(ignoredWatchPath("src/main.js")).toBe(false);
    expect(ignoredWatchPath("src/node_modules_helper.js")).toBe(false);
  });

  it("collects a burst of saves into one run with the last file", () => {
    vi.useFakeTimers();
    const runs: string[] = [];
    const runner = createWatchRunner((file) => runs.push(file), 100);
    runner.changed("src/a.js");
    vi.advanceTimersByTime(50);
    runner.changed("src/b.js");
    vi.advanceTimersByTime(99);
    expect(runs).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(runs).toEqual(["src/b.js"]);
    runner.changed("node_modules/x.js");
    vi.advanceTimersByTime(200);
    expect(runs).toEqual(["src/b.js"]);
  });

  it("does not run after stop and can run again for a later save", () => {
    vi.useFakeTimers();
    const runs: string[] = [];
    const runner = createWatchRunner((file) => runs.push(file), 100);
    runner.changed("src/a.js");
    runner.stop();
    vi.advanceTimersByTime(200);
    expect(runs).toEqual([]);
    runner.changed("src/a.js");
    vi.advanceTimersByTime(100);
    expect(runs).toEqual(["src/a.js"]);
  });
});
