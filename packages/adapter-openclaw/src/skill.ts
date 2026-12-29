/**
 * OpenClaw skips a skill whose SKILL.md has no non-empty `description` ("Skipping invalid skill");
 * the name is optional, it falls back to the folder. Verified against OpenClaw 2026.12.22.
 */

/** A `---` block on the very first line, closed by a later `---` line. */
const FRONTMATTER = /^\uFEFF?---[^\S\n]*\n(?:([\s\S]*?)\n)??---[^\S\n]*(?:\n|$)/;

/** A top-level `description` key, quoted or not; YAML needs a space before an inline value. */
const DESCRIPTION = /^(["']?)description\1[ \t]*:(?=[ \t]|$)(.*)$/m;

const COMMENT = /(?:^|[ \t])#.*$/;
const EMPTY_QUOTES = /^(["'])\s*\1$/;
const BLOCK_SCALAR = /^[|>][+-]?[1-9]?[+-]?$/;

/** The value continues on an indented line, possibly after blank ones. */
const INDENTED_TEXT = /^(?:[ \t]*\n)*[ \t]+\S/;

/** Whether OpenClaw will find a description in this SKILL.md, and so load the skill. */
export function hasOpenClawDescription(skillMd: string): boolean {
  const block = FRONTMATTER.exec(skillMd.replace(/\r\n?/g, '\n'));
  const yaml = block?.[1];
  if (yaml === undefined) return false;
  const line = DESCRIPTION.exec(yaml);
  if (line === null) return false;
  const inline = (line[2] as string).replace(COMMENT, '').trim();
  if (inline !== '' && !BLOCK_SCALAR.test(inline)) return !EMPTY_QUOTES.test(inline);
  return INDENTED_TEXT.test(yaml.slice(line.index + line[0].length + 1));
}
