/** The `name:` declared in a SKILL.md YAML frontmatter block, if any. */
export function frontmatterName(skillMd: string): string | undefined {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMd)?.[1];
  const line = block?.split(/\r?\n/).find((l) => /^name\s*:/.test(l));
  const value = line
    ?.replace(/^name\s*:\s*/, '')
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2');
  return value ? value : undefined;
}
