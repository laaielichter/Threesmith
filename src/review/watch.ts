import { watch } from "node:fs";

/** True for paths a review watch ignores: dependencies and Threesmith's own state folder. */
export function ignoredWatchPath(path: string): boolean {
  return /(^|[\\/])(node_modules|\.threesmith)([\\/]|$)/.test(path);
}

export interface WatchRunner {
  /** Tell the runner that `file` changed. Runs are coalesced for `delay` ms. */
  changed(file: string): void;
  stop(): void;
}

/**
 * Calls `run` once after a quiet period of `delay` ms, with the last changed file.
 * Kept apart from the file system so tests can drive it directly.
 */
export function createWatchRunner(run: (file: string) => void, delay = 100): WatchRunner {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = "";
  return {
    changed(file: string) {
      if (ignoredWatchPath(file)) return;
      last = file;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        run(last);
      }, delay);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** Watches `root` (recursively when the platform allows it) and sends file changes to `runner`. */
export function watchFiles(root: string, runner: WatchRunner): () => void {
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    watcher = watch(root, { recursive: true }, (_event, filename) => {
      if (filename) runner.changed(String(filename));
    });
  } catch {
    try {
      watcher = watch(root, (_event, filename) => {
        if (filename) runner.changed(String(filename));
      });
    } catch {
      watcher = undefined;
    }
  }
  return () => {
    runner.stop();
    watcher?.close();
  };
}
