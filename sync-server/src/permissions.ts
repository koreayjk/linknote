export type Role = "reader" | "editor" | "admin";

export const ROLES: readonly Role[] = ["reader", "editor", "admin"];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export function canRead(role: Role | null): boolean {
  return role !== null && isRole(role);
}

export function canWrite(role: Role | null): boolean {
  return role === "editor" || role === "admin";
}

export function canManageMembers(role: Role | null): boolean {
  return role === "admin";
}
