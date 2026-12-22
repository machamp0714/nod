import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PSTACK_ROLES = [
  "interrogate reviewers",
  "arena runners",
  "arena cross-judge pool",
  "swarm workers",
] as const;

export type PstackRole = (typeof PSTACK_ROLES)[number];

export type ModelRoles = Readonly<Record<string, unknown>> | undefined;

interface RoleLine {
  number: number;
  keys: string[];
}

export interface ConfigRole {
  lines: RoleLine[];
  problems: string[];
}

export interface ProjectConfig {
  path: string | null;
  roles: Map<PstackRole, ConfigRole>;
  problems: string[];
}

export function readConfiguredRoleValue(key: string, modelRoles: ModelRoles) {
  const exists = modelRoles !== undefined && Object.hasOwn(modelRoles, key);
  const value = exists ? modelRoles[key] : undefined;
  if (/^@|[/:]|^\*$/.test(key)) {
    return { value, problem: "モデルの直接指定や別名ではなく、modelRoles のキーだけを書いてください。" };
  }
  if (!exists) return { value, problem: "このキーは modelRoles にありません。" };
  return { value };
}

function parseConfig(path: string, text: string): ProjectConfig {
  const roles = new Map<PstackRole, ConfigRole>();
  const problems: string[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const number = index + 1;
    const colon = line.indexOf(":");
    const name = line.slice(0, colon === -1 ? undefined : colon).trimEnd();
    const role = PSTACK_ROLES.find((role) => role === name);
    if (!role) {
      problems.push(`${path}:${number}: 未知の設定行: ${raw} — この行を削除するか、先頭に # を付けてコメントにしてください。`);
      continue;
    }

    let group = roles.get(role);
    if (!group) {
      group = { lines: [], problems: [] };
      roles.set(role, group);
    }
    const scope = `${path}:${number}: ${role}:`;
    const first = group.lines[0];
    if (first) group.problems.push(`${scope} ${first.number} 行目と役割の行が重複しています。`);

    const value = colon === -1 ? "" : line.slice(colon + 1).trim();
    const keys = value ? value.split(",").map((key) => key.trim()) : [];
    group.lines.push({ number, keys });
    if (keys.length === 0) {
      group.problems.push(`${scope} 値がありません。modelRoles のキーを書いてください。`);
      continue;
    }
    const empty = keys.indexOf("");
    if (empty !== -1) {
      group.problems.push(`${scope} ${empty + 1} 番目の要素が空です。`);
    } else if (role === "arena runners" && keys.length < 2) {
      group.problems.push(`${scope} modelRoles のキーを 2 つ以上書いてください。`);
    } else if (role === "swarm workers" && keys.length !== 1) {
      group.problems.push(`${scope} modelRoles のキーを 1 つだけ書いてください。`);
    }
  }
  return { path, roles, problems };
}

export function readProjectConfig(cwd: string): ProjectConfig {
  const path = join(cwd, ".pstack", "config.md");
  let text: string;
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return { path: null, roles: new Map(), problems: [] };
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { path, roles: new Map(), problems: [`${path}: 設定ファイルを読めません${code ? ` (${code})` : ""}。`] };
  }
  return parseConfig(path, text);
}
