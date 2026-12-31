import { describe, expect, it } from "vitest";
import { COMPLETION_SHELLS, completionScript } from "../src/completion.js";
import { buildProgram } from "../src/program.js";

const program = buildProgram();

describe("shell completion", () => {
  for (const shell of COMPLETION_SHELLS) {
    it(`lists every command and option in the ${shell} script`, () => {
      const script = completionScript(program, shell);
      for (const c of program.commands) {
        expect(script, `${shell} ${c.name()}`).toMatch(new RegExp(`(^|[\\s'":])${c.name()}($|[\\s'":])`));
        for (const o of c.options) {
          const flag = o.long ?? o.short ?? "";
          expect(script, `${shell} ${c.name()} ${flag}`).toContain(flag);
        }
      }
    });
  }

  it("builds the scripts from the program, so a new command shows up by itself", () => {
    const copy = buildProgram();
    copy.command("new-thing").description("A command added later").option("--new-flag <n>", "a new option");
    for (const shell of COMPLETION_SHELLS) {
      const script = completionScript(copy, shell);
      expect(script, shell).toContain("new-thing");
      expect(script, shell).toContain("--new-flag");
    }
  });
});
