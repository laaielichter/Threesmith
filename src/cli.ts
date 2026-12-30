#!/usr/bin/env node
import { buildProgram } from "./program.js";
import { handleBrokenPipe } from "./pipe.js";

// A reader that stops early (`threesmith model kinds | head -1`) closes the pipe: stop quietly, do not print a stack trace.
handleBrokenPipe(process.stdout, (code) => process.exit(code));

buildProgram()
  .parseAsync(process.argv)
  .catch((e: unknown) => {
    // a library can reject with nothing at all: say that, not "undefined"
    const message = e instanceof Error && e.message ? e.message : e === undefined || e === null || e === "" ? "the command failed without a message" : String(e);
    process.stderr.write(`threesmith: ${message}\n`);
    process.exitCode = 2;
  });
