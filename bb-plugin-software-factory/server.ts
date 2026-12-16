// Software Factory — bb plugin backend.
//
// Reads factory/board.json from every checkout of every bb project (the main
// checkout and each ready worktree), merges the jobs per project, and serves
// them to the Factory board over RPC. A background service rescans on an
// interval and publishes "boards-changed" when anything differs.
//
// It also installs the factory files (template/) into a project, without
// overwriting anything, and can do that for every new project automatically.
import { createHash } from "node:crypto";
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const STAGES = [
  "spec",
  "design",
  "build",
  "checks",
  "review",
  "approve",
  "needs-human",
  "pr-open",
  "merged",
  "closed",
] as const;

const jobSchema = z.object({
  id: z.string(),
  title: z.string(),
  priority: z.string(),
  stage: z.string(),
  round: z.number(),
  checks: z.string(),
  risk: z.string(),
  checkedCommit: z.string(),
  builderModel: z.string(),
  escalatedToOpus: z.boolean(),
  upgraded: z.boolean(),
  reviews: z.array(z.object({ name: z.string(), verdict: z.string() })),
  pr: z.string(),
  note: z.string(),
  stopReason: z.string(),
  branch: z.string(),
  checkoutKey: z.string(),
  checkoutLabel: z.string(),
});
export type Job = z.infer<typeof jobSchema>;

const projectBoardSchema = z.object({
  id: z.string(),
  name: z.string(),
  setup: z.enum(["not-installed", "installed", "configured", "unknown"]),
  checkouts: z.number(),
  jobs: z.array(jobSchema),
  error: z.string().nullable(),
});
export type ProjectBoard = z.infer<typeof projectBoardSchema>;

const projectIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const jobIdSchema = z.string().regex(/^[0-9]{1,6}-[A-Za-z0-9-]{1,80}$/);

export const rpcContract = defineRpcContract({
  boards_list: {
    input: z.null(),
    output: z.object({
      projects: z.array(projectBoardSchema),
      hidden: z.array(z.string()),
      scannedAt: z.number(),
    }),
  },
  hidden_set: {
    input: z.object({ projectIds: z.array(projectIdSchema).max(500) }),
    output: z.object({ hidden: z.array(z.string()) }),
  },
  install: {
    input: z.object({ projectId: projectIdSchema }),
    output: z.object({
      created: z.array(z.string()),
      skipped: z.array(z.string()),
      failed: z.array(z.object({ path: z.string(), error: z.string() })),
    }),
  },
  job_files: {
    input: z.object({
      projectId: projectIdSchema,
      checkoutKey: z.string().regex(/^[a-f0-9]{12}$/),
      jobId: jobIdSchema,
    }),
    output: z.object({
      files: z.array(z.object({ path: z.string(), content: z.string() })),
    }),
  },
});

export const BOARDS_CHANGED = "boards-changed";

const MAX_FILE_BYTES = 200_000;
const MAX_JOB_FILES = 60;

interface Checkout {
  key: string;
  hostId: string;
  path: string;
  label: string;
  isDefault: boolean;
}

type ProjectRecord = {
  id: string;
  name: string;
  kind?: string;
  sources: { hostId: string; path: string; isDefault: boolean }[];
};

function str(value: unknown, max = 500): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function hostJoin(root: string, ...parts: string[]): string {
  // Hosts use POSIX paths unless the root looks like a Windows path.
  return /^[A-Za-z]:\\/.test(root) ? path.win32.join(root, ...parts) : path.posix.join(root, ...parts);
}

function checkoutKey(hostId: string, dir: string): string {
  return createHash("sha256").update(`${hostId}\0${dir}`).digest("hex").slice(0, 12);
}

/** Turns one untrusted board.json job into a Job, or null. */
function toJob(raw: unknown, checkout: Checkout): Job | null {
  if (raw === null || typeof raw !== "object") return null;
  const j = raw as Record<string, unknown>;
  const id = str(j.id, 100);
  if (!jobIdSchema.safeParse(id).success) return null;
  const reviews =
    j.reviews && typeof j.reviews === "object" && !Array.isArray(j.reviews)
      ? Object.entries(j.reviews as Record<string, unknown>)
          .slice(0, 20)
          .map(([name, verdict]) => ({ name: name.slice(0, 40), verdict: str(verdict, 20) }))
      : [];
  return {
    id,
    title: str(j.title, 200),
    priority: str(j.priority, 4),
    stage: str(j.stage, 20) || "spec",
    round: num(j.round),
    checks: str(j.checks, 10),
    risk: str(j.risk, 10),
    checkedCommit: str(j.checkedCommit, 64),
    builderModel: str(j.builderModel, 20),
    escalatedToOpus: j.escalatedToOpus === true,
    upgraded: j.upgraded === true,
    reviews,
    pr: /^https:\/\//.test(str(j.pr)) ? str(j.pr) : "",
    note: str(j.note, 500),
    stopReason: str(j.stopReason, 200),
    branch: str(j.branch, 200),
    checkoutKey: checkout.key,
    checkoutLabel: checkout.label,
  };
}

async function templateRoot(): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.join(here, "template"), path.join(here, "..", "template")]) {
    try {
      await access(path.join(candidate, "factory", "gate.sh"));
      return candidate;
    } catch {
      // try the next one
    }
  }
  throw new Error("The plugin's template/ folder is missing. Run node scripts/sync-template.mjs.");
}

async function templateFiles(root: string, dir = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await templateFiles(root, rel)));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    autoSetupNewProjects: {
      type: "boolean",
      label: "Add the factory to new projects",
      default: true,
    },
    scanSeconds: {
      type: "number",
      label: "Seconds between board scans",
      experimental_schema: z.number().int().min(2).max(300),
      default: 5,
    },
  });

  async function hidden(): Promise<string[]> {
    return (await bb.storage.kv.get<string[]>("hiddenProjects")) ?? [];
  }

  async function listProjects(): Promise<ProjectRecord[]> {
    return (await bb.sdk.projects.list()) as unknown as ProjectRecord[];
  }

  async function checkoutsOf(project: ProjectRecord): Promise<Checkout[]> {
    const found = new Map<string, Checkout>();
    const add = (hostId: string, dir: string | null | undefined, label: string, isDefault: boolean) => {
      if (!dir) return;
      const key = checkoutKey(hostId, dir);
      const existing = found.get(key);
      if (!existing) found.set(key, { key, hostId, path: dir, label, isDefault });
      else if (isDefault) existing.isDefault = true;
    };
    for (const source of project.sources ?? []) {
      add(source.hostId, source.path, "main checkout", source.isDefault);
    }
    for (let offset = 0; offset < 2000; offset += 200) {
      const page = await bb.sdk.environments.list({
        projectId: project.id,
        status: "ready",
        limit: 200,
        offset,
      });
      for (const env of page) {
        add(env.hostId, env.path, env.branchName ?? env.name ?? path.basename(env.path ?? ""), false);
      }
      if (page.length < 200) break;
    }
    return [...found.values()];
  }

  async function readText(hostId: string, file: string): Promise<{ text: string; modifiedAtMs: number } | null> {
    try {
      const result = await bb.sdk.files.read({ hostId, path: file });
      if (result.sizeBytes > MAX_FILE_BYTES) return { text: "(file too large to show)", modifiedAtMs: 0 };
      const text =
        result.contentEncoding === "base64"
          ? Buffer.from(result.content, "base64").toString("utf8")
          : result.content;
      return { text, modifiedAtMs: result.modifiedAtMs ?? 0 };
    } catch {
      return null;
    }
  }

  async function setupState(checkout: Checkout | undefined): Promise<ProjectBoard["setup"]> {
    if (!checkout) return "unknown";
    const gate = await readText(checkout.hostId, hostJoin(checkout.path, "factory/gate.sh"));
    if (!gate) return "not-installed";
    const config = await readText(checkout.hostId, hostJoin(checkout.path, "factory/config.md"));
    return config ? "configured" : "installed";
  }

  async function scanProject(project: ProjectRecord): Promise<ProjectBoard> {
    try {
      const checkouts = await checkoutsOf(project);
      const best = new Map<string, { job: Job; at: number }>();
      await Promise.all(
        checkouts.map(async (checkout) => {
          const board = await readText(checkout.hostId, hostJoin(checkout.path, "factory/board.json"));
          if (!board) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(board.text);
          } catch {
            return;
          }
          const jobs = (parsed as { jobs?: unknown })?.jobs;
          if (!Array.isArray(jobs)) return;
          for (const raw of jobs.slice(0, 500)) {
            const job = toJob(raw, checkout);
            if (!job) continue;
            const previous = best.get(job.id);
            if (!previous || board.modifiedAtMs > previous.at) {
              best.set(job.id, { job, at: board.modifiedAtMs });
            }
          }
        }),
      );
      const jobs = [...best.values()]
        .map((entry) => entry.job)
        .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
      return {
        id: project.id,
        name: project.name,
        setup: await setupState(checkouts.find((c) => c.isDefault) ?? checkouts[0]),
        checkouts: checkouts.length,
        jobs,
        error: null,
      };
    } catch (error) {
      return {
        id: project.id,
        name: project.name,
        setup: "unknown",
        checkouts: 0,
        jobs: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  type Scan = { projects: ProjectBoard[]; scannedAt: number; fingerprint: string };
  let cache: Scan | null = null;
  let inflight: Promise<Scan> | null = null;

  function scan(): Promise<Scan> {
    inflight ??= (async (): Promise<Scan> => {
      try {
        const projects = await Promise.all((await listProjects()).map(scanProject));
        const fingerprint = createHash("sha256").update(JSON.stringify(projects)).digest("hex");
        const changed = cache !== null && cache.fingerprint !== fingerprint;
        const next: Scan = { projects, scannedAt: Date.now(), fingerprint };
        cache = next;
        if (changed) bb.realtime.publish(BOARDS_CHANGED, { scannedAt: next.scannedAt });
        return next;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function install(projectId: string) {
    const project = (await listProjects()).find((p) => p.id === projectId);
    if (!project) throw new Error(`No project ${projectId}`);
    const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
    if (!source) throw new Error(`${project.name} has no local checkout`);
    const root = await templateRoot();
    const created: string[] = [];
    const skipped: string[] = [];
    const failed: { path: string; error: string }[] = [];
    for (const rel of await templateFiles(root)) {
      const target = rel.startsWith("claude/") ? `.${rel}` : rel;
      try {
        const content = await readFile(path.join(root, rel));
        const result = await bb.sdk.files.write({
          hostId: source.hostId,
          path: hostJoin(source.path, target),
          rootPath: source.path,
          content: content.toString("base64"),
          contentEncoding: "base64",
          createParents: true,
          expectedSha256: null,
          mode: target.endsWith(".sh") ? 0o755 : 0o644,
        });
        (result.outcome === "written" ? created : skipped).push(target);
      } catch (error) {
        failed.push({ path: target, error: error instanceof Error ? error.message : String(error) });
      }
    }
    bb.log.info(
      `installed into ${project.name}: ${created.length} created, ${skipped.length} kept, ${failed.length} failed`,
    );
    void scan();
    return { created, skipped, failed };
  }

  /** Installs into projects added after the plugin first saw the list. */
  async function autoSetup(projects: ProjectRecord[]) {
    const seen = await bb.storage.kv.get<string[]>("seenProjects");
    const ids = projects.map((p) => p.id);
    if (seen == null) {
      await bb.storage.kv.set("seenProjects", ids);
      return;
    }
    const fresh = ids.filter((id) => !seen.includes(id));
    if (fresh.length === 0) return;
    await bb.storage.kv.set("seenProjects", [...seen, ...fresh]);
    if (!(await settings.get()).autoSetupNewProjects) return;
    for (const id of fresh) {
      try {
        await install(id);
      } catch (error) {
        bb.log.warn(`could not add the factory to ${id}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  bb.rpc.register(rpcContract, {
    boards_list: async () => {
      const result = cache ?? (await scan());
      return { projects: result.projects, hidden: await hidden(), scannedAt: result.scannedAt };
    },
    hidden_set: async ({ projectIds }) => {
      const next = [...new Set(projectIds)];
      await bb.storage.kv.set("hiddenProjects", next);
      bb.realtime.publish(BOARDS_CHANGED, { hidden: true });
      return { hidden: next };
    },
    install: ({ projectId }) => install(projectId),
    job_files: async ({ projectId, checkoutKey: key, jobId }) => {
      const project = (await listProjects()).find((p) => p.id === projectId);
      if (!project) throw new Error(`No project ${projectId}`);
      const checkout = (await checkoutsOf(project)).find((c) => c.key === key);
      if (!checkout) throw new Error("That checkout is no longer available");
      const jobDir = hostJoin(checkout.path, "factory", "jobs", jobId);
      const listing = await bb.sdk.files.listPaths({
        hostId: checkout.hostId,
        path: jobDir,
        includeFiles: true,
        includeDirectories: false,
      });
      const names = (listing.paths ?? [])
        .map((entry: { path: string }) => entry.path)
        .filter((rel: string) => /^(round-\d+\/)?[A-Za-z0-9._-]+\.md$/.test(rel))
        .sort((a: string, b: string) => {
          const order = (p: string) =>
            p.startsWith("round-")
              ? 10 + Number(p.match(/^round-(\d+)/)?.[1] ?? 0)
              : ["spec.md", "design.md", "build.md", "rework.md"].indexOf(p) + 1 || 9000;
          return order(a) - order(b) || a.localeCompare(b);
        })
        .slice(0, MAX_JOB_FILES);
      const files = [];
      for (const rel of names) {
        const file = await readText(checkout.hostId, hostJoin(jobDir, rel));
        if (file) files.push({ path: rel, content: file.text });
      }
      const decision = files.findIndex((f) => f.path === "decision.md");
      if (decision >= 0) files.push(...files.splice(decision, 1));
      return { files };
    },
  });

  bb.background.service("board-scanner", {
    async start(signal) {
      while (!signal.aborted) {
        try {
          await scan();
          await autoSetup(await listProjects());
        } catch (error) {
          bb.log.warn(`scan failed: ${error instanceof Error ? error.message : error}`);
        }
        const { scanSeconds } = await settings.get();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, scanSeconds * 1000);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
    },
  });
}
