#!/usr/bin/env node
import { buildProgram } from "./program.js";

// `threesmith model kinds | head -1` closes the pipe while we are still writing;
// the next write raises EPIPE on stdout. Stop quietly like other command line
// tools; any other stdout error is a real problem and is thrown as before.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

buildProgram()
  .parseAsync(process.argv)
  .catch((e: unknown) => {
    // a library can reject with nothing at all: say that, not "undefined"
    const message = e instanceof Error && e.message ? e.message : e === undefined || e === null || e === "" ? "the command failed without a message" : String(e);
    process.stderr.write(`threesmith: ${message}\n`);
    process.exitCode = 2;
  });
