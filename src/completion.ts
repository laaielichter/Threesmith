import type { Command } from "commander";

/** Shells that `threesmith completion` can write a script for. */
export const COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

interface CmdInfo {
  name: string;
  description: string;
  options: { flags: string; description: string }[];
  commands: CmdInfo[];
}

function info(c: Command): CmdInfo {
  return {
    name: c.name(),
    description: c.description(),
    options: c.options.map((o) => ({ flags: o.flags, description: o.description })),
    commands: c.commands.map(info),
  };
}

/** Every command name, including subcommands, with the names an argument can start with. */
function allNames(commands: CmdInfo[]): string[] {
  return commands.flatMap((c) => [c.name, ...allNames(c.commands)]);
}

/** Option words without the value placeholder, so `--limit <n>` completes as `--limit`. */
function optWords(c: CmdInfo): string[] {
  return c.options.flatMap((o) => o.flags.split(/[\s,|]+/).filter((w) => w.startsWith("-")).map((w) => w.replace(/[<>=].*$/, "")));
}

const sq = (s: string) => s.replace(/'/g, "'\\''");
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function bash(program: CmdInfo): string {
  const names = allNames(program.commands).join(" ");
  const cases = program.commands
    .map((c) => {
      const words = [...allNames(c.commands), ...optWords(c), ...c.commands.flatMap(optWords)].join(" ");
      return `    ${c.name}) COMPREPLY=( $(compgen -W "${words}" -- "$cur") ) ;;`;
    })
    .join("\n");
  return `# bash completion for threesmith
# Install: threesmith completion bash >> ~/.bashrc
_threesmith_complete() {
  local cur="\${COMP_WORDS[COMP_CWORD]}"
  if [ "\${COMP_CWORD}" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "${names}" -- "$cur") )
    return
  fi
  case "\${COMP_WORDS[1]}" in
${cases}
  esac
}
complete -F _threesmith_complete threesmith
`;
}

function zsh(program: CmdInfo): string {
  const cmdLines = program.commands
    .map((c) => `    '${sq(c.name)}:${sq(oneLine(c.description))}'`)
    .join("\n");
  const cases = program.commands
    .map((c) => {
      const words = [...allNames(c.commands), ...optWords(c), ...c.commands.flatMap(optWords)].join(" ");
      return `    ${c.name}) _values 'words' ${words.split(" ").map((w) => `'${sq(w)}'`).join(" ")} ;;`;
    })
    .join("\n");
  return `# compdef threesmith
# Install: threesmith completion zsh > "\${fpath[1]}/_threesmith"
_threesmith() {
  local -a commands
  commands=(
${cmdLines}
  )
  if (( CURRENT == 2 )); then
    _describe 'command' commands
    return
  fi
  case "\${words[2]}" in
${cases}
  esac
}
compdef _threesmith threesmith
`;
}

function fish(program: CmdInfo): string {
  const lines: string[] = [];
  for (const c of program.commands) {
    lines.push(`complete -c threesmith -f -n "__fish_use_subcommand" -a "${c.name}" -d '${sq(oneLine(c.description))}'`);
    for (const w of [...allNames(c.commands), ...optWords(c), ...c.commands.flatMap(optWords)]) {
      lines.push(`complete -c threesmith -f -n "__fish_seen_subcommand_from ${c.name}" -a "${w}"`);
    }
  }
  return `# fish completion for threesmith
# Install: threesmith completion fish > ~/.config/fish/completions/threesmith.fish
${lines.join("\n")}
`;
}

/** A shell completion script built from the program itself, so new commands appear without editing the script. */
export function completionScript(program: Command, shell: CompletionShell): string {
  const tree = info(program);
  if (shell === "bash") return bash(tree);
  if (shell === "zsh") return zsh(tree);
  return fish(tree);
}
