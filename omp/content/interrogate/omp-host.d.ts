// OMP supplies these modules in-process, including in its compiled binary.
declare module "@oh-my-pi/pi-coding-agent/config/model-settings" {
  export const cfgModelRoles: { readonly id: "modelRoles" };
}

declare module "@oh-my-pi/pi-coding-agent/config/settings" {
  import type { cfgModelRoles } from "@oh-my-pi/pi-coding-agent/config/model-settings";

  export function findScopedSettings(): { rawValue(setting: typeof cfgModelRoles): unknown } | undefined;
}
