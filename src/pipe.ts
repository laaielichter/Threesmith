/** Stop quietly when the reader of stdout closes the pipe (EPIPE); rethrow any other stream error. */
export function handleBrokenPipe(stream: NodeJS.EventEmitter, exit: (code: number) => void): void {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") exit(0);
    else throw err;
  });
}
