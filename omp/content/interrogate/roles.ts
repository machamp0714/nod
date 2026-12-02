export const INTERROGATE_ROUTES = [
  { name: "InterrogateFable", key: "interrogate-fable" },
  { name: "InterrogateOpus", key: "interrogate-opus" },
  { name: "InterrogateAstra", key: "interrogate-astra" },
] as const;

const CONCRETE_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const CONCRETE_EFFORT_SET: ReadonlySet<string> = new Set(CONCRETE_EFFORTS);
const ROLE_VALUE_FORMAT = "別のロールの別名ではなく、1つの具体的な provider/model:effort を設定してください。";
export const MISSING_EFFORT_PROBLEM = "effort がありません。provider/model:effort を設定してください。";

export function isConcreteEffort(value: string): boolean {
  return CONCRETE_EFFORT_SET.has(value);
}

export function parseInterrogateRoleValue(value: unknown) {
  if (value === undefined || value === null || value === "") return { problem: "未設定です。" };
  if (Array.isArray(value) || (typeof value === "string" && value.includes(","))) {
    return { problem: `候補列は使えません。${ROLE_VALUE_FORMAT}` };
  }
  if (typeof value !== "string" || /[\s*?[\]{}\\]/.test(value)) return { problem: ROLE_VALUE_FORMAT };

  const slash = value.indexOf("/");
  const provider = value.slice(0, slash);
  if (slash < 1 || !/^[\w.-]+$/.test(provider) || provider === "pi") return { problem: ROLE_VALUE_FORMAT };

  // Model IDs can have a namespace (/) or a version qualifier (:).
  const selector = value.slice(slash + 1);
  const colon = selector.lastIndexOf(":");
  const id = colon === -1 ? selector : selector.slice(0, colon);
  if (!id || id.startsWith("/") || id.endsWith("/")) return { problem: ROLE_VALUE_FORMAT };

  const model = { provider, id };
  const effort = colon === -1 ? "" : selector.slice(colon + 1);
  if (!effort) return { model, problem: MISSING_EFFORT_PROBLEM };
  if (!isConcreteEffort(effort)) {
    return {
      model,
      modelIdWithoutEffort: selector,
      problem: `具体的な effort を指定してください（${CONCRETE_EFFORTS.join("、")}）。`,
    };
  }
  return { model, effort };
}
