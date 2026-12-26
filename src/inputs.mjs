import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";

export const FORMATS = [
  "ios.phone.6.9",
  "ios.phone.6.5",
  "ios.phone.6.3",
  "ios.phone.6.1",
  "ios.phone.duo-inner",
  "ios.phone.duo-outer",
  "ios.tablet.13",
  "ios.tablet.12.9",
  "ios.tablet.11",
  "ios.tablet.10.5",
  "android.phone",
  "android.tablet7",
  "android.tablet10",
];

const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_BASE_URL = "https://dashboard.applaunchflow.com";

function input(env, name) {
  return (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
}

function required(env, name) {
  const value = input(env, name);
  if (!value) throw new Error(`Set the "${name}" input.`);
  return value;
}

function list(value) {
  return [...new Set(value.split(/[\s,]+/).filter(Boolean))].sort();
}

function uuid(name, value) {
  if (!UUID.test(value))
    throw new Error(`"${name}" must be an AppLaunchFlow ID, for example 3f2b8c1e-5a47-4d0f-9b6e-2c7d1a9e4f30.`);
  return value.toLowerCase();
}

function baseUrl(env) {
  const value = (env.APPLAUNCHFLOW_BASE_URL ?? "").trim() || DEFAULT_BASE_URL;
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local)
    throw new Error("APPLAUNCHFLOW_BASE_URL must use https.");
  return url.origin;
}

export function readInputs(env) {
  const apiKey = required(env, "api-key");
  const projectId = uuid("project-id", required(env, "project-id"));
  const variant = input(env, "variant-id");
  const variantId = variant ? uuid("variant-id", variant) : undefined;

  const formats = list(required(env, "formats"));
  const unknown = formats.filter((format) => !FORMATS.includes(format));
  if (unknown.length)
    throw new Error(`Unknown format: ${unknown.join(", ")}. Use one of: ${FORMATS.join(", ")}.`);

  const languages = list(required(env, "languages"));
  const invalid = languages.filter((language) => !LANGUAGE.test(language));
  if (invalid.length)
    throw new Error(`Invalid language: ${invalid.join(", ")}. Use codes such as en, de or pt-BR.`);
  if (languages.length > 40) throw new Error("Export up to 40 languages at a time.");

  const timeoutMinutes = Number(input(env, "timeout-minutes") || 30);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 120)
    throw new Error('"timeout-minutes" must be between 1 and 120.');

  const workspace = resolve(env.GITHUB_WORKSPACE || process.cwd());
  const output = resolve(workspace, input(env, "output") || "store-screenshots");
  if (!output.startsWith(workspace + sep))
    throw new Error('"output" must be a folder inside the workspace.');

  const release = input(env, "release-id") || `run-${env.GITHUB_RUN_ID || "local"}`;
  const idempotencyKey = createHash("sha256")
    .update(
      JSON.stringify([
        env.GITHUB_REPOSITORY || "local",
        release,
        projectId,
        variantId ?? null,
        formats,
        languages,
      ]),
    )
    .digest("hex");

  return {
    apiKey,
    baseUrl: baseUrl(env),
    projectId,
    variantId,
    formats,
    languages,
    output,
    workspace,
    idempotencyKey,
    timeoutMs: timeoutMinutes * 60_000,
  };
}
