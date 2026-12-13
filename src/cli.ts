import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSkillRouter } from "./skills/router.ts";

const USAGE = `Usage:
  pi-harness-skills discover [policy options]
  pi-harness-skills recommend <query> [--phase <phase>] [--stack <name>] [--limit <n>] [policy options]
  pi-harness-skills resolve <skill-id> [policy options]

Policy options:
  --exclude-name <name>    Exclude a skill by canonical name (repeatable)
  --exclude-path <path>    Exclude a skill path (repeatable)

All commands return metadata as JSON. Recommendations and path resolution never activate or load a skill body.
`;

const VALUE_OPTIONS = new Set([
  "--phase",
  "--stack",
  "--limit",
  "--exclude-name",
  "--exclude-path",
]);

type ParsedArguments = {
  positional: string[];
  options: Map<string, string[]>;
};

function parseArguments(args: string[]): ParsedArguments {
  const positional: string[] = [];
  const options = new Map<string, string[]>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg?.startsWith("--")) {
      if (arg) positional.push(arg);
      continue;
    }
    if (!VALUE_OPTIONS.has(arg)) throw new Error(`Unknown option: ${arg}`);
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    const values = options.get(arg) ?? [];
    values.push(value);
    options.set(arg, values);
    index += 1;
  }
  return { positional, options };
}

function optionValue(options: Map<string, string[]>, name: string): string | undefined {
  const values = options.get(name) ?? [];
  if (values.length > 1) throw new Error(`${name} may only be specified once`);
  return values[0];
}

export async function runCli(args: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return 0;
  }

  if (!["discover", "recommend", "resolve"].includes(command)) {
    process.stderr.write(`${USAGE}\nUnknown command: ${command}\n`);
    return 2;
  }

  try {
    const parsed = parseArguments(rest);
    const router = await createSkillRouter({
      libraryRoot: join(homedir(), ".agents", "library"),
      policyExcludedNames: parsed.options.get("--exclude-name") ?? [],
      policyExcludedPaths: parsed.options.get("--exclude-path") ?? [],
    });
    try {
      if (command === "discover") {
        if (parsed.positional.length > 0) throw new Error("discover does not accept positional arguments");
        process.stdout.write(`${JSON.stringify({ operation: "discover", skills: router.discover() }, null, 2)}\n`);
        return 0;
      }
      if (command === "recommend") {
        const query = parsed.positional.join(" ").trim();
        if (!query) throw new Error("recommend requires a query");
        const phase = optionValue(parsed.options, "--phase");
        const limitValue = optionValue(parsed.options, "--limit");
        const limit = limitValue === undefined ? undefined : Number(limitValue);
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) throw new Error("--limit must be a non-negative integer");
        const result = router.recommend(query, {
          ...(phase ? { phase } : {}),
          ...(parsed.options.has("--stack") ? { stack: parsed.options.get("--stack") } : {}),
          ...(limit === undefined ? {} : { limit }),
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }
      const skillId = parsed.positional.join(" ").trim();
      if (!skillId) throw new Error("resolve requires a skill id");
      process.stdout.write(`${JSON.stringify(router.resolve(skillId), null, 2)}\n`);
      return 0;
    } finally {
      router.close();
    }
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runCli().then((status) => {
    process.exitCode = status;
  });
}
