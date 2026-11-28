import type { ParsedAgentFrontmatter, AgentDefinition } from "./types.mjs";
import { TOOLS, THINKING, PLUGINS } from "./constants.mjs";
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join, basename } from "node:path";

/** Parse frontmatter and prompt body from an agent markdown file content. */
export function parseAgentFrontmatter(
  content: string,
  defaultName?: string,
): ParsedAgentFrontmatter | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(content);
  const frontmatterText = m?.[1];
  const promptBody = m?.[2];
  if (frontmatterText === undefined || promptBody === undefined) return null;
  const fm: Record<string, string> = {};
  for (const match of frontmatterText.matchAll(/^(\w+):\s*(.*)$/gm)) {
    const key = match[1];
    const value = match[2];
    if (key !== undefined && value !== undefined) {
      fm[key] = value.trim();
    }
  }
  const tools = fm.tools
    ? [
        ...new Set(
          fm.tools
            .split(",")
            .flatMap((t) => TOOLS[t.trim().toLowerCase()] ?? []),
        ),
      ]
    : null;
  const effort = fm.effort;
  const thinking =
    effort !== undefined && THINKING.has(effort) ? effort : undefined;
  const configuredName = fm.name;
  const name =
    configuredName !== undefined && configuredName.length > 0
      ? configuredName
      : defaultName;
  const result: ParsedAgentFrontmatter = {
    description: fm.description ?? "",
    tools,
    prompt: promptBody.trim(),
  };
  if (name !== undefined) {
    result.name = name;
  }
  if (thinking !== undefined) {
    result.thinking = thinking;
  }
  return result;
}

/** Load the Claude-format agents every plugin ships (`agents/*.md`). */
export function loadAgents(root: string = PLUGINS): AgentDefinition[] {
  const agents: AgentDefinition[] = [];
  for (const plugin of readdirSync(root)) {
    const dir = join(root, plugin, "agents");
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".md"))) {
      const parsed = parseAgentFrontmatter(
        readFileSync(join(dir, file), "utf8"),
        basename(file, ".md"),
      );
      if (!parsed) continue;
      const agent: AgentDefinition = {
        name: parsed.name ?? basename(file, ".md"),
        description: parsed.description,
        tools: parsed.tools,
        prompt: parsed.prompt,
      };
      if (parsed.thinking !== undefined) {
        agent.thinking = parsed.thinking;
      }
      agents.push(agent);
    }
  }
  return agents;
}
