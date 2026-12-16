// Software Factory — bb plugin frontend: the Factory board.
//
// One page in bb's navigation. Each visible project gets a lane of stage
// columns with its factory jobs as cards. The header has a project filter
// (checkbox dropdown) and a refresh button. The navigation badge counts jobs
// that need a person.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { Job, ProjectBoard, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const STAGES = [
  ["spec", "Spec"],
  ["design", "Design"],
  ["build", "Build"],
  ["checks", "Checks"],
  ["review", "Review"],
  ["approve", "Approve"],
  ["needs-human", "Needs you"],
  ["pr-open", "PR open"],
  ["merged", "Merged"],
  ["closed", "Closed"],
] as const;

type Boards = { projects: ProjectBoard[]; hidden: string[]; scannedAt: number };

/** All boards, refetched whenever the server publishes a change. */
function useBoards() {
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<Boards | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refetch = useCallback(() => {
    rpc.call("boards_list").then(
      (result) => {
        setData(result);
        setError(null);
      },
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    );
  }, [rpc]);
  useEffect(() => {
    refetch();
  }, [refetch]);
  useRealtime("boards-changed", refetch);
  return { rpc, data, error, refetch };
}

function needsYou(projects: ProjectBoard[], hidden: string[]): number {
  return projects
    .filter((p) => !hidden.includes(p.id))
    .reduce((sum, p) => sum + p.jobs.filter((j) => j.stage === "needs-human").length, 0);
}

function useNeedsYouBadge() {
  const { data } = useBoards();
  if (!data) return null;
  const count = needsYou(data.projects, data.hidden);
  if (count === 0) return null;
  return {
    count,
    tone: "critical" as const,
    label: `${count} factory ${count === 1 ? "job needs" : "jobs need"} you`,
  };
}

function Chip({ children, tone }: { children: ReactNode; tone?: "good" | "bad" | "muted" }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[11px] leading-4",
        tone === "bad"
          ? "bg-destructive/15 text-destructive"
          : tone === "good"
            ? "bg-primary/15 text-foreground"
            : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function toneOf(value: string): "good" | "bad" | "muted" {
  const v = value.toLowerCase();
  if (v === "pass" || v === "green") return "good";
  if (v === "changes" || v === "red" || v === "blocked" || v === "high") return "bad";
  return "muted";
}

function JobCard({ job, onOpen }: { job: Job; onOpen: () => void }) {
  const stuck = job.stage === "needs-human";
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "w-full rounded-md border bg-card p-2 text-left text-xs shadow-xs transition-colors hover:bg-accent",
        stuck ? "border-destructive" : "border-border",
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium text-foreground">{job.title || job.id}</span>
        {job.priority ? <span className="shrink-0 font-mono text-muted-foreground">{job.priority}</span> : null}
      </div>
      <div className="truncate font-mono text-[11px] text-muted-foreground">{job.id}</div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {job.builderModel ? <Chip>{job.builderModel}</Chip> : null}
        {job.round ? <Chip>round {job.round}</Chip> : null}
        {job.checks ? <Chip tone={toneOf(job.checks)}>checks {job.checks}</Chip> : null}
        {job.risk === "high" ? <Chip tone="bad">risky</Chip> : null}
        {job.escalatedToOpus ? <Chip>→ opus</Chip> : null}
        {job.upgraded ? <Chip>upgraded</Chip> : null}
        {job.reviews.map((r) => (
          <Chip key={r.name} tone={toneOf(r.verdict)}>
            {r.name} {r.verdict.toLowerCase()}
          </Chip>
        ))}
      </div>
      {job.stopReason || job.note ? (
        <p className={cn("mt-1.5 line-clamp-3", stuck ? "text-destructive" : "text-muted-foreground")}>
          {[job.stopReason, job.note].filter(Boolean).join(": ")}
        </p>
      ) : null}
    </button>
  );
}

function JobDialog({
  project,
  job,
  onClose,
}: {
  project: ProjectBoard;
  job: Job;
  onClose: () => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [files, setFiles] = useState<{ path: string; content: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    rpc
      .call("job_files", { projectId: project.id, checkoutKey: job.checkoutKey, jobId: job.id })
      .then(
        (result) => live && setFiles(result.files),
        (cause: unknown) => live && setError(cause instanceof Error ? cause.message : String(cause)),
      );
    return () => {
      live = false;
    };
  }, [rpc, project.id, job.checkoutKey, job.id]);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{job.title || job.id}</DialogTitle>
          <DialogDescription>
            {project.name} · {job.id} · {job.priority || "no priority"} · {job.stage} · {job.checkoutLabel}
          </DialogDescription>
        </DialogHeader>
        {job.pr ? (
          <a href={job.pr} target="_blank" rel="noreferrer" className="text-sm text-primary underline">
            Open pull request
          </a>
        ) : null}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {files === null && !error ? <p className="text-sm text-muted-foreground">Loading job files…</p> : null}
        {files?.length === 0 ? <p className="text-sm text-muted-foreground">No files yet.</p> : null}
        {files?.map((file) => (
          <section key={file.path} className="space-y-1">
            <h3 className="font-mono text-xs font-medium text-muted-foreground">{file.path}</h3>
            <pre className="whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs">{file.content}</pre>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}

function SetupNotice({ project }: { project: ProjectBoard }) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  if (project.setup === "configured" || project.setup === "unknown") return null;
  if (project.setup === "installed") {
    return (
      <p className="text-xs text-muted-foreground">
        Factory files added. Start a thread in this project and run <code>/factory setup</code>.
      </p>
    );
  }
  const install = () => {
    setState("busy");
    rpc.call("install", { projectId: project.id }).then(
      (r) =>
        setState(
          `Added ${r.created.length} files, kept ${r.skipped.length} existing` +
            (r.failed.length ? `, ${r.failed.length} failed: ${r.failed[0]?.error}` : "") +
            ". Next: run /factory setup in a thread.",
        ),
      (cause: unknown) => setState(cause instanceof Error ? cause.message : String(cause)),
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>The factory is not set up in this project.</span>
      <Button size="sm" variant="outline" disabled={state === "busy"} onClick={install}>
        <Icon name="Plus" className="size-3.5" />
        Add factory files
      </Button>
      {state !== "idle" && state !== "busy" ? <span>{state}</span> : null}
    </div>
  );
}

function ProjectLane({ project, onOpen }: { project: ProjectBoard; onOpen: (job: Job) => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const byStage = useMemo(() => {
    const map = new Map<string, Job[]>();
    for (const job of project.jobs) {
      const known = STAGES.some(([id]) => id === job.stage);
      const stage = known ? job.stage : "spec";
      map.set(stage, [...(map.get(stage) ?? []), job]);
    }
    return map;
  }, [project.jobs]);
  const stuck = byStage.get("needs-human")?.length ?? 0;
  const active = project.jobs.filter((j) => !["merged", "closed"].includes(j.stage)).length;
  return (
    <section className="rounded-lg border border-border">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="flex items-center gap-1.5 text-sm font-medium"
          aria-expanded={!collapsed}
        >
          <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} className="size-4" />
          {project.name}
        </button>
        <span className="text-xs text-muted-foreground">
          {project.jobs.length} jobs · {active} active
          {project.checkouts > 1 ? ` · ${project.checkouts} checkouts` : ""}
        </span>
        {stuck ? <Chip tone="bad">{stuck} need you</Chip> : null}
      </header>
      {collapsed ? null : (
        <div className="space-y-2 p-3">
          <SetupNotice project={project} />
          {project.error ? <p className="text-xs text-destructive">{project.error}</p> : null}
          {project.jobs.length === 0 ? (
            project.setup === "configured" ? (
              <p className="text-xs text-muted-foreground">
                No jobs yet. Run <code>/factory P3 &lt;feature&gt;</code> in a thread.
              </p>
            ) : null
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {STAGES.map(([id, label]) => {
                const jobs = byStage.get(id) ?? [];
                return (
                  <div
                    key={id}
                    className={cn(
                      "flex w-44 shrink-0 flex-col gap-1.5 rounded-md p-1.5",
                      id === "needs-human" && jobs.length ? "bg-destructive/10" : "bg-muted/50",
                    )}
                  >
                    <div className="flex items-center justify-between px-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      <span>{label}</span>
                      <span>{jobs.length || ""}</span>
                    </div>
                    {jobs.map((job) => (
                      <JobCard key={job.id} job={job} onOpen={() => onOpen(job)} />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function BoardPage() {
  const { data, error } = useBoards();
  const [open, setOpen] = useState<{ project: ProjectBoard; job: Job } | null>(null);
  const visible = data?.projects.filter((p) => !data.hidden.includes(p.id)) ?? [];
  // Projects with jobs first, then the rest by name.
  visible.sort((a, b) => Number(b.jobs.length > 0) - Number(a.jobs.length > 0) || a.name.localeCompare(b.name));
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="box-border w-full space-y-3 px-4 pb-6 pt-3 md:px-5 md:pt-4">
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {data === null && !error ? <p className="text-sm text-muted-foreground">Reading project boards…</p> : null}
        {data !== null && visible.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
            No projects shown. Pick some from the Projects menu above.
          </p>
        ) : null}
        {visible.map((project) => (
          <ProjectLane key={project.id} project={project} onOpen={(job) => setOpen({ project, job })} />
        ))}
      </div>
      {open ? <JobDialog project={open.project} job={open.job} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

function HeaderControls() {
  const { rpc, data, refetch } = useBoards();
  const projects = data?.projects ?? [];
  const hidden = data?.hidden ?? [];
  const setHidden = (next: string[]) => {
    rpc.call("hidden_set", { projectIds: next }).then(refetch, refetch);
  };
  const shown = projects.length - projects.filter((p) => hidden.includes(p.id)).length;
  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm">
            <Icon name="ListFilter" className="size-4" />
            Projects {data ? `${shown}/${projects.length}` : ""}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-96 w-64 overflow-y-auto">
          <DropdownMenuLabel>Show projects</DropdownMenuLabel>
          <DropdownMenuItem onSelect={(e) => (e.preventDefault(), setHidden([]))}>Show all</DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(e) => (e.preventDefault(), setHidden(projects.filter((p) => p.jobs.length === 0).map((p) => p.id)))}
          >
            Only projects with jobs
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {projects.map((p) => (
            <DropdownMenuCheckboxItem
              key={p.id}
              checked={!hidden.includes(p.id)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(checked) =>
                setHidden(checked === true ? hidden.filter((id) => id !== p.id) : [...hidden, p.id])
              }
            >
              <span className="truncate">{p.name}</span>
              {p.jobs.length ? <span className="ml-auto pl-2 text-xs text-muted-foreground">{p.jobs.length}</span> : null}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button variant="ghost" size="sm" aria-label="Refresh" onClick={refetch}>
        <Icon name="RefreshCw" className="size-4" />
      </Button>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "board",
    title: "Factory",
    icon: "software-factory/kanban",
    path: "board",
    component: BoardPage,
    headerContent: HeaderControls,
    experimental_useBadge: useNeedsYouBadge,
  });
});
