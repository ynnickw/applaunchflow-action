import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readInputs } from "../src/inputs.mjs";
import { report, run } from "../src/main.mjs";
import { IMAGES, KEY, PROJECT, RENDER, VARIANT, manifestFor, packageFor, sha256, startServer } from "./helpers.mjs";

async function setup(t, serverOptions, overrides = {}) {
  const server = await startServer(serverOptions);
  t.after(server.close);
  const workspace = await mkdtemp(join(tmpdir(), "alf-action-"));
  const env = {
    GITHUB_WORKSPACE: workspace,
    GITHUB_REPOSITORY: "acme/app",
    GITHUB_RUN_ID: "42",
    GITHUB_OUTPUT: join(workspace, "outputs.txt"),
    GITHUB_STEP_SUMMARY: join(workspace, "summary.md"),
    APPLAUNCHFLOW_BASE_URL: server.base,
    "INPUT_API-KEY": KEY,
    "INPUT_PROJECT-ID": PROJECT,
    INPUT_FORMATS: "ios.phone.6.9\nandroid.phone",
    INPUT_LANGUAGES: "en, de",
    INPUT_OUTPUT: "store-screenshots",
    ...overrides,
  };
  const logs = [];
  return { env, logs, server, workspace, start: () => run(env, { log: (line) => logs.push(line), secondMs: 1 }) };
}

test("exports, verifies and saves the Fastlane folders", async (t) => {
  const { env, logs, server, workspace, start } = await setup(t);
  await start();

  for (const [path, data] of IMAGES)
    assert.deepEqual(await readFile(join(workspace, "store-screenshots", path)), data);
  assert.equal(JSON.parse(await readFile(join(workspace, "store-screenshots/manifest.json"))).projectId, PROJECT);

  const create = server.calls[0];
  assert.deepEqual(create.body, {
    projectId: PROJECT,
    formats: ["android.phone", "ios.phone.6.9"],
    languages: ["de", "en"],
    package: "fastlane",
  });
  assert.match(create.headers["idempotency-key"], /^[a-f0-9]{64}$/);
  assert.equal(server.calls.find((call) => call.path === "/file.zip").headers.authorization, undefined);

  const outputs = await readFile(env.GITHUB_OUTPUT, "utf8");
  assert.match(outputs, new RegExp(`render-id<<.*\\n${RENDER}\\n`));
  assert.match(outputs, /screenshot-count<<.*\n3\n/);
  assert.match(outputs, /ios-path<<.*\n.*store-screenshots\/fastlane\/screenshots\n/);
  assert.match(outputs, /android-path<<.*\n.*store-screenshots\/fastlane\/metadata\/android\n/);
  assert.match(await readFile(env.GITHUB_STEP_SUMMARY, "utf8"), /3 store screenshots exported/);
  assert.equal(logs[0], `::add-mask::${KEY}`);
  assert.equal(logs.slice(1).some((line) => line.includes(KEY)), false);
});

test("a re-run reuses the export, a new run or other settings do not", () => {
  const env = {
    GITHUB_REPOSITORY: "acme/app",
    GITHUB_RUN_ID: "42",
    "INPUT_API-KEY": KEY,
    "INPUT_PROJECT-ID": PROJECT,
    INPUT_FORMATS: "ios.phone.6.9, android.phone",
    INPUT_LANGUAGES: "en",
  };
  const key = (changes) => readInputs({ ...env, ...changes }).idempotencyKey;
  assert.equal(key({}), key({ INPUT_FORMATS: "android.phone\nios.phone.6.9", GITHUB_RUN_ATTEMPT: "2" }));
  assert.notEqual(key({}), key({ GITHUB_RUN_ID: "43" }));
  assert.notEqual(key({}), key({ INPUT_LANGUAGES: "de" }));
  assert.equal(
    key({ "INPUT_RELEASE-ID": "v2.1", GITHUB_RUN_ID: "1" }),
    key({ "INPUT_RELEASE-ID": "v2.1", GITHUB_RUN_ID: "2" }),
  );
});

test("rejects wrong inputs before any request", () => {
  const env = {
    "INPUT_API-KEY": KEY,
    "INPUT_PROJECT-ID": PROJECT,
    INPUT_FORMATS: "ios.phone.6.9",
    INPUT_LANGUAGES: "en",
  };
  const cases = [
    [{ "INPUT_API-KEY": "" }, /"api-key"/],
    [{ "INPUT_PROJECT-ID": "my-app" }, /"project-id" must be an AppLaunchFlow ID/],
    [{ "INPUT_VARIANT-ID": "main" }, /"variant-id"/],
    [{ INPUT_FORMATS: "ios.phone.7" }, /Unknown format: ios\.phone\.7/],
    [{ INPUT_LANGUAGES: "English" }, /Invalid language: English/],
    [{ INPUT_OUTPUT: "../elsewhere" }, /inside the workspace/],
    [{ INPUT_OUTPUT: "." }, /inside the workspace/],
    [{ "INPUT_TIMEOUT-MINUTES": "0" }, /between 1 and 120/],
    [{ APPLAUNCHFLOW_BASE_URL: "http://example.com" }, /https/],
  ];
  for (const [changes, message] of cases) assert.throws(() => readInputs({ ...env, ...changes }), message);
});

test("waits out rate limits and short outages", async (t) => {
  const { server, start } = await setup(t, {
    routes: {
      "POST /api/v1/renders": ({ seen, send }) =>
        seen === 1 ? (send(429, { status: 429, code: "rate_limited" }, { "retry-after": "1" }), true) : false,
      [`GET /api/v1/renders/${RENDER}/manifest`]: ({ seen, send }) => (seen === 1 ? (send(503, {}), true) : false),
    },
  });
  assert.equal((await start()).count, 3);
  const creates = server.calls.filter((call) => call.method === "POST");
  assert.equal(creates.length, 2);
  assert.equal(creates[0].headers["idempotency-key"], creates[1].headers["idempotency-key"]);
});

test("waits for an export request that is still being saved", async (t) => {
  for (const code of ["idempotency_in_progress", "request_outcome_unknown"]) {
    const { server, start } = await setup(t, {
      routes: {
        "POST /api/v1/renders": ({ seen, send }) =>
          seen === 1 ? (send(409, { status: 409, code }, { "retry-after": "5" }), true) : false,
      },
    });
    assert.equal((await start()).count, 3);
    const creates = server.calls.filter((call) => call.method === "POST");
    assert.equal(creates.length, 2);
    assert.equal(creates[0].headers["idempotency-key"], creates[1].headers["idempotency-key"]);
  }
});

test("explains each request conflict", async (t) => {
  const cases = [
    ["idempotency_conflict", 1, /Pick a new release-id/],
    ["idempotency_in_progress", 4, /again in a few minutes/],
    ["request_outcome_unknown", 4, /contact AppLaunchFlow support/],
  ];
  for (const [code, attempts, message] of cases) {
    const { server, start } = await setup(t, {
      routes: { "POST /api/v1/renders": ({ send }) => (send(409, { status: 409, code }), true) },
    });
    await assert.rejects(start(), (error) => {
      assert.match(error.message, message);
      assert.equal(error.message.includes("Pick a new release-id"), code === "idempotency_conflict");
      return true;
    });
    assert.equal(server.calls.length, attempts);
  }
});

test("explains API errors and never retries them", async (t) => {
  const quota = await setup(t, {
    routes: {
      "POST /api/v1/renders": ({ send }) => {
        send(402, {
          status: 402,
          code: "api_export_quota_exhausted",
          title: "Export limit reached",
          detail: "Your plan has no API exports left this month.",
          requestId: "req_1",
        });
        return true;
      },
    },
  });
  await assert.rejects(quota.start(), (error) => {
    const lines = [];
    report(error, (line) => lines.push(line));
    assert.match(lines[0], /^::error title=AppLaunchFlow::Your plan has no API exports left this month\. Request ID: req_1\.$/);
    return true;
  });
  assert.equal(quota.server.calls.length, 1);

  const storeCode = await setup(t, {
    routes: {
      "POST /api/v1/renders": ({ send }) => {
        send(422, {
          status: 422,
          code: "missing_language",
          title: "missing language",
          detail: "Save the en-US translation on this variant before rendering.",
        });
        return true;
      },
    },
  });
  await assert.rejects(storeCode.start(), /for example en instead of en-US.*start a new workflow run/);

  const wrongKey = await setup(t, {}, { "INPUT_API-KEY": "alf_other" });
  await assert.rejects(wrongKey.start(), /Check that the api-key input/);
});

test("reports a failed export", async (t) => {
  const { start } = await setup(t, {
    routes: {
      [`GET /api/v1/renders/${RENDER}`]: ({ send }) => {
        send(200, { id: RENDER, status: "failed", errorCode: "render_failed" });
        return true;
      },
    },
  });
  await assert.rejects(start(), /ended as failed \(render_failed\).*start a new workflow run/);
});

test("stops waiting at the timeout", async (t) => {
  const { server, env } = await setup(
    t,
    {
      routes: {
        [`GET /api/v1/renders/${RENDER}`]: ({ send }) => {
          send(200, { id: RENDER, status: "rendering" });
          return true;
        },
      },
    },
    { "INPUT_TIMEOUT-MINUTES": "1" },
  );
  await assert.rejects(run(env, { log: () => {}, secondMs: 15_000 }), /still running/);
  assert.equal(server.calls.length, 2);
});

test("refuses packages that do not match their list", async (t) => {
  const changed = structuredClone(manifestFor());
  changed.files[1].sha256 = sha256("something else");
  const extra = [...IMAGES, ["fastlane/screenshots/en-US/02.png", Buffer.from("extra")]];
  const outside = [["fastlane/screenshots/../../evil.png", Buffer.from("x"), "ios", "ios.phone.6.9"]];
  const cases = [
    [{ manifest: changed, archive: packageFor(changed) }, /does not match its checksum/],
    [{ archive: packageFor(manifestFor(), extra) }, /not listed: fastlane\/screenshots\/en-US\/02\.png/],
    [{ archive: packageFor(manifestFor(), IMAGES.slice(1)) }, /is missing/],
    [{ manifest: manifestFor(outside), archive: packageFor(manifestFor(outside), outside) }, /unexpected path/],
    [{ archive: packageFor(manifestFor(), IMAGES, { mode: 0o120777 }) }, /link instead of file/],
    [{ archive: packageFor(manifestFor(), IMAGES, { corrupt: IMAGES[1][0] }) }, /wrong file size/],
    [{ archive: Buffer.from("not a zip archive at all, really") }, /no directory/],
  ];
  for (const [options, message] of cases) {
    const { start, workspace } = await setup(t, options);
    await assert.rejects(start(), message);
    assert.deepEqual((await readdir(workspace)).filter((name) => name.includes("screenshots")), []);
  }
});

test("keeps files that are already in the output folder", async (t) => {
  const { server, start, workspace } = await setup(t);
  await mkdir(join(workspace, "store-screenshots"));
  await writeFile(join(workspace, "store-screenshots/mine.png"), "mine");
  await assert.rejects(start(), /already has files in it/);
  assert.equal(server.calls.length, 0);
  assert.equal(await readFile(join(workspace, "store-screenshots/mine.png"), "utf8"), "mine");
});

test("refuses an export from another screenshot set", async (t) => {
  const { start } = await setup(t, {}, { "INPUT_VARIANT-ID": VARIANT.replace("7a", "8b") });
  await assert.rejects(start(), /another project or screenshot set/);
});

test("the entry point fails the step with one readable line", async () => {
  const entry = fileURLToPath(new URL("../src/index.mjs", import.meta.url));
  const result = await new Promise((done) =>
    execFile(process.execPath, [entry], { env: { PATH: process.env.PATH } }, (error, stdout, stderr) =>
      done({ code: error?.code, stdout, stderr }),
    ),
  );
  assert.equal(result.code, 1);
  assert.equal(result.stdout.trim(), '::error title=AppLaunchFlow::Set the "api-key" input.');
  assert.equal(result.stderr, "");
});

test("action.yml and the code use the same inputs", async () => {
  const yaml = await readFile(new URL("../action.yml", import.meta.url), "utf8");
  const section = yaml.slice(yaml.indexOf("inputs:"), yaml.indexOf("outputs:"));
  const declared = [...section.matchAll(/^ {2}([a-z-]+):$/gm)].map((match) => match[1]);
  const source = await readFile(new URL("../src/inputs.mjs", import.meta.url), "utf8");
  const used = new Set([...source.matchAll(/(?:input|required)\(env, "([a-z-]+)"\)/g)].map((match) => match[1]));
  assert.deepEqual([...used].sort(), declared.sort());
});
