import { cfgModelRoles } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { findScopedSettings } from "@oh-my-pi/pi-coding-agent/config/settings";

export function readModelRoles(): Record<string, unknown> | undefined {
  // OMP binds the calling session's settings to extension callbacks. Read the
  // merged raw record; getModelRole() would turn an array into a string.
  const roles = findScopedSettings()?.rawValue(cfgModelRoles);
  if (roles && typeof roles === "object" && !Array.isArray(roles)) return roles as Record<string, unknown>;
}
