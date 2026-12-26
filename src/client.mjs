import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const REQUEST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_ATTEMPTS = 4;
const MAX_PACKAGE_BYTES = 2 * 1024 ** 3;
const ACTIVE = new Set(["queued", "dispatching", "rendering"]);

const UNSETTLED = new Set(["idempotency_in_progress", "request_outcome_unknown"]);

const START_NEW_RUN =
  "Running this job again repeats this result. After you fix the project, start a new workflow run, or change release-id if you set one.";

const HELP = {
  401: "Check that the api-key input holds a current AppLaunchFlow API key.",
  403: "The API key needs permission to read and create exports, and the project must belong to its account.",
  404: `Check the project-id and variant-id inputs. ${START_NEW_RUN}`,
  422: START_NEW_RUN,
};

const CODE_HELP = {
  idempotency_conflict: "This release-id was already used with other settings. Pick a new release-id.",
  idempotency_in_progress: "Run the job again in a few minutes to continue this export.",
  request_outcome_unknown:
    "Run the job again to check this export. If this message repeats, contact AppLaunchFlow support with the request ID.",
  missing_language: `Languages use the codes from AppLaunchFlow, for example en instead of en-US and de instead of de-DE. ${START_NEW_RUN}`,
};

export class ApiError extends Error {
  constructor(status, problem) {
    const code = typeof problem?.code === "string" ? problem.code : "";
    const reason = problem?.detail || problem?.title || `Request failed with status ${status}`;
    const hint = code.startsWith("api_") ? "" : (CODE_HELP[code] ?? HELP[status] ?? "");
    super([reason, hint].filter(Boolean).join(" "));
    this.requestId = problem?.requestId;
  }
}

function retryDelay(response, attempt, unit) {
  const header = Number(response?.headers.get("retry-after"));
  const seconds = Number.isFinite(header) && header > 0 ? header : 2 ** attempt;
  return Math.min(60, Math.max(1, seconds)) * unit;
}

export function createClient({ apiKey, baseUrl, secondMs = 1000 }) {
  async function request(path, init = {}) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(`${baseUrl}/api/v1${path}`, {
          ...init,
          headers: {
            accept: "application/json",
            "user-agent": "applaunchflow-action/1",
            ...init.headers,
            authorization: `Bearer ${apiKey}`,
          },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS)
          throw new Error("Could not reach AppLaunchFlow. Run the job again to continue this export.", {
            cause: error,
          });
        await sleep(retryDelay(undefined, attempt, secondMs));
        continue;
      }
      if (response.ok) return (await response.json()).data;
      const problem = await response.json().catch(() => null);
      const retryable = response.status === 429 || response.status >= 500 || UNSETTLED.has(problem?.code);
      if (retryable && attempt < MAX_ATTEMPTS) {
        await sleep(retryDelay(response, attempt, secondMs));
        continue;
      }
      throw new ApiError(response.status, problem);
    }
  }

  return {
    createRender({ projectId, variantId, formats, languages, idempotencyKey }) {
      return request("/renders", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify({
          projectId,
          ...(variantId ? { variantId } : {}),
          formats,
          languages,
          package: "fastlane",
        }),
      });
    },

    async waitForRender(id, { timeoutMs, onStatus }) {
      const deadline = Date.now() + timeoutMs;
      let last = "";
      while (true) {
        const render = await request(`/renders/${encodeURIComponent(id)}`);
        if (render.status !== last) onStatus?.(render.status);
        last = render.status;
        if (render.status === "succeeded") return render;
        if (!ACTIVE.has(render.status))
          throw new Error(
            `The export ended as ${render.status}${render.errorCode ? ` (${render.errorCode})` : ""}. Export ID: ${id}. ${START_NEW_RUN}`,
          );
        if (Date.now() + 5 * secondMs > deadline)
          throw new Error(
            `The export is still running. Run the job again to continue it, or raise timeout-minutes. Export ID: ${id}.`,
          );
        await sleep(5 * secondMs);
      }
    },

    getManifest(id) {
      return request(`/renders/${encodeURIComponent(id)}/manifest`);
    },

    async downloadPackage(id) {
      const { url, sha256, sizeBytes } = await request(`/renders/${encodeURIComponent(id)}/download`);
      if (!(sizeBytes > 0 && sizeBytes <= MAX_PACKAGE_BYTES))
        throw new Error("The export package has an unexpected size.");
      for (let attempt = 1; ; attempt++) {
        try {
          const response = await fetch(url, {
            redirect: "error",
            signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
          });
          if (!response.ok) throw new Error(`status ${response.status}`);
          const data = Buffer.from(await response.arrayBuffer());
          if (data.length !== sizeBytes) throw new Error("wrong size");
          if (createHash("sha256").update(data).digest("hex") !== sha256) throw new Error("wrong checksum");
          return data;
        } catch (error) {
          if (attempt >= MAX_ATTEMPTS)
            throw new Error(`The export package could not be downloaded (${error.message}).`, { cause: error });
          await sleep(2 ** attempt * secondMs);
        }
      }
    },
  };
}
