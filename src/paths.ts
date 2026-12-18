import { basename, dirname } from "node:path";

/** Les binaires et le navigateur sont fournis par la factory hôte. */
export function toolingRoot() {
  const cwd = process.cwd();
  return process.env.FACTORY_ROOT ?? (basename(cwd) === "factory" ? dirname(cwd) : cwd);
}
