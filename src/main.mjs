import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { relative } from "node:path";
import { createClient } from "./client.mjs";
import { readInputs } from "./inputs.mjs";
import { assertFree, savePackage } from "./package.mjs";

function escape(value) {
  return String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

async function setOutputs(env, values) {
  if (!env.GITHUB_OUTPUT) return;
  const lines = Object.entries(values).map(([name, value]) => {
    const marker = `end-${randomUUID()}`;
    return `${name}<<${marker}\n${value}\n${marker}\n`;
  });
  await appendFile(env.GITHUB_OUTPUT, lines.join(""));
}

function summary(manifest, folder) {
  const rows = new Map();
  for (const file of manifest.files) {
    const key = `${file.platform === "android" ? "Google Play" : "App Store"} | ${file.format} | ${file.locale}`;
    rows.set(key, (rows.get(key) ?? 0) + 1);
  }
  return [
    `### ${manifest.files.length} store screenshots exported`,
    "",
    "| Store | Size | Language | Screenshots |",
    "| --- | --- | --- | --- |",
    ...[...rows].map(([key, count]) => `| ${key} | ${count} |`),
    "",
    `Saved in \`${folder}\`.`,
    "",
  ].join("\n");
}

export async function run(env, { log = console.log, secondMs } = {}) {
  const secret = (env["INPUT_API-KEY"] ?? "").trim();
  if (secret) log(`::add-mask::${escape(secret)}`);

  const inputs = readInputs(env);
  await assertFree(inputs.output);
  const client = createClient({ apiKey: inputs.apiKey, baseUrl: inputs.baseUrl, secondMs });

  const created = await client.createRender(inputs);
  log(`Export ${created.id} started.`);
  await setOutputs(env, { "render-id": created.id });

  const render = await client.waitForRender(created.id, {
    timeoutMs: inputs.timeoutMs,
    onStatus: (status) => log(`Status: ${status}`),
  });
  const manifest = await client.getManifest(render.id);
  if (manifest.projectId !== inputs.projectId || (inputs.variantId && manifest.variantId !== inputs.variantId))
    throw new Error("The export belongs to another project or screenshot set.");

  const saved = await savePackage(await client.downloadPackage(render.id), manifest, inputs.output);
  const folder = relative(inputs.workspace, inputs.output);
  await setOutputs(env, {
    "screenshot-count": saved.count,
    "output-path": inputs.output,
    "ios-path": saved.iosPath,
    "android-path": saved.androidPath,
  });
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary(manifest, folder));
  log(`Saved ${saved.count} screenshots in ${folder}.`);
  return saved;
}

export function report(error, log = console.log) {
  const request = error.requestId ? ` Request ID: ${error.requestId}.` : "";
  log(`::error title=AppLaunchFlow::${escape(error.message + request)}`);
}
