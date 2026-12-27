import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readZip } from "./zip.mjs";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_ENTRIES = 802;
const EXTRA_FILES = ["manifest.json", "checksums.sha256"];
const IMAGE_PATH =
  /^fastlane\/(?:screenshots\/[A-Za-z0-9-]+|metadata\/android\/[A-Za-z0-9-]+\/images\/(?:phoneScreenshots|sevenInchScreenshots|tenInchScreenshots))\/[A-Za-z0-9_.-]+\.png$/;

export async function assertFree(output) {
  const existing = await readdir(output).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (existing.length)
    throw new Error(`The folder ${output} already has files in it. Choose another "output" folder.`);
}

function verifyFiles(archive, manifest) {
  const listed = new Set(manifest.files.map((file) => file.path));
  if (listed.size !== manifest.files.length) throw new Error("The export lists the same screenshot twice.");
  for (const name of archive.keys())
    if (!listed.has(name) && !EXTRA_FILES.includes(name))
      throw new Error(`The export holds a file that is not listed: ${name}`);

  return manifest.files.map((file) => {
    if (!IMAGE_PATH.test(file.path) || file.path.includes(".."))
      throw new Error(`The export holds an unexpected path: ${file.path}`);
    const read = archive.get(file.path);
    if (!read) throw new Error(`The export is missing ${file.path}.`);
    const data = read();
    if (data.length !== file.sizeBytes || createHash("sha256").update(data).digest("hex") !== file.sha256)
      throw new Error(`${file.path} does not match its checksum.`);
    return { path: file.path, data };
  });
}

export async function savePackage(buffer, manifest, output) {
  if (manifest?.schemaVersion !== 1 || manifest.valid !== true || !manifest.files?.length)
    throw new Error("The export did not pass its own checks. Open the project in AppLaunchFlow and try again.");
  await assertFree(output);

  const archive = readZip(buffer, { maxEntries: MAX_ENTRIES, maxEntryBytes: MAX_IMAGE_BYTES });
  const files = verifyFiles(archive, manifest);

  await mkdir(dirname(output), { recursive: true });
  const staging = await mkdtemp(join(dirname(output), `.${basename(output)}-`));
  try {
    for (const { path, data } of files) {
      const target = join(staging, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    await writeFile(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    await rm(output, { recursive: true, force: true });
    await rename(staging, output);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  const has = (prefix) => files.some((file) => file.path.startsWith(prefix));
  return {
    count: files.length,
    iosPath: has("fastlane/screenshots/") ? join(output, "fastlane/screenshots") : "",
    androidPath: has("fastlane/metadata/android/") ? join(output, "fastlane/metadata/android") : "",
  };
}
