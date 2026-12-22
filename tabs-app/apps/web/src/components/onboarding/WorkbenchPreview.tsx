import "./workbench-preview.css";
import { useId, useState } from "react";
import { PreviewContent } from "./PreviewContent";
import { GithubIcon, GlobeIcon, PlusIcon, RocketIcon, WorkflowIcon, XIcon } from "lucide-react";
import { AssistantBubbleIcon } from "../AssistantBubbleIcon";

const PROJECTS = ["Project 1", "Project 2", "Project 3"] as const;
const TOOLS = [
  { name: "Code", icon: WorkflowIcon },
  { name: "Agents", icon: AssistantBubbleIcon },
  { name: "Dock", icon: RocketIcon },
  { name: "Git", icon: GithubIcon },
  { name: "Browser", icon: GlobeIcon },
] as const;

export function WorkbenchPreview({ mode = "light" }: { readonly mode?: "light" | "dark" }) {
  const [project, setProject] = useState<(typeof PROJECTS)[number]>("Project 1");
  const [toolsByProject, setToolsByProject] = useState<Record<string, number>>({
    "Project 1": 0,
    "Project 2": 1,
    "Project 3": 4,
  });
  const toolIndex = toolsByProject[project] ?? 0;
  const panelId = useId();
  const tool = TOOLS[toolIndex]!;
  const light = mode === "light";
  return (
    <div
      data-slot="onboarding-workbench-preview"
      data-preview-mode={mode}
      className={`@container/preview min-w-0 overflow-hidden rounded-lg border shadow-xl shadow-black/10 ${light ? "border-black/10 bg-[#faf9f7] text-neutral-800" : "border-white/15 bg-[#202020] text-neutral-200"}`}
    >
      <div
        role="group"
        aria-label="Explore example projects"
        className={`flex items-end gap-1 border-b px-3 pt-3 ${light ? "border-black/10 bg-[#f0eeeb]/90" : "border-white/10 bg-white/5"}`}
      >
        {PROJECTS.map((name) => {
          const isActive = project === name;
          return (
            <button
              key={name}
              data-slot="workspace-project-tab"
              data-active={isActive ? "true" : undefined}
              type="button"
              aria-pressed={isActive}
              aria-controls={panelId}
              onClick={() => setProject(name)}
              className={`relative flex min-w-0 flex-1 items-center justify-between gap-2.5 rounded-t-xl rounded-b-none border px-3 py-2.5 text-xs font-medium @max-[400px]/preview:justify-center @max-[400px]/preview:px-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-3px] ${
                isActive
                  ? light
                    ? "-mb-px border-black/10 border-b-white bg-white !text-neutral-900 shadow-sm font-semibold z-10"
                    : "-mb-px border-white/15 border-b-[#292929] bg-[#292929] !text-white font-semibold z-10"
                  : light
                    ? "border-transparent !text-neutral-600 hover:!text-neutral-900 hover:bg-black/5"
                    : "border-transparent !text-white/60 hover:!text-white hover:bg-white/5"
              }`}
            >
              <span className="truncate">{name}</span>
              <XIcon
                aria-hidden="true"
                className={`size-3 shrink-0 @max-[400px]/preview:hidden ${light ? "!text-neutral-400 group-hover:!text-neutral-600" : "!text-white/40"}`}
              />
            </button>
          );
        })}
        <PlusIcon
          aria-hidden="true"
          className={`mb-2.5 ml-1 mr-1 size-4 shrink-0 @max-[400px]/preview:hidden ${light ? "!text-neutral-500 hover:!text-neutral-800" : "!text-white/60 hover:!text-white"}`}
        />
      </div>
      <div
        className={`border-b px-2.5 py-3 ${light ? "border-black/10 bg-white/80" : "border-white/10 bg-black/10"}`}
      >
        <div
          role="group"
          aria-label="Explore project tools"
          className={`flex items-center gap-0.5 overflow-x-auto rounded-full border p-1 [scrollbar-width:none] ${light ? "border-black/10 bg-[#f4f3ef] shadow-[inset_0_1px_3px_#00000012]" : "border-white/15 bg-white/5"}`}
          style={{
            backgroundImage: `radial-gradient(circle, ${light ? "#00000020" : "#ffffff25"} 0.8px, transparent 1px)`,
            backgroundSize: "6px 6px",
          }}
        >
          {TOOLS.map((item, index) => {
            const ToolIcon = item.icon;
            const isToolActive = toolIndex === index;
            return (
              <button
                key={item.name}
                title={item.name}
                type="button"
                aria-pressed={isToolActive}
                aria-controls={panelId}
                onClick={() => setToolsByProject((current) => ({ ...current, [project]: index }))}
                className={`inline-flex shrink-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2 py-2 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] ${
                  isToolActive
                    ? light
                      ? "bg-white !text-neutral-900 shadow-sm font-semibold"
                      : "bg-white/20 !text-white shadow-sm font-semibold"
                    : light
                      ? "!text-neutral-600 hover:!text-neutral-900 hover:bg-black/5"
                      : "!text-white/65 hover:!text-white hover:bg-white/5"
                }`}
              >
                <ToolIcon aria-hidden="true" className="size-3.5 stroke-[1.7]" />
                <span className="@max-[400px]/preview:sr-only">{item.name}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div
        id={panelId}
        className={`@max-[384px]/preview:[&_aside]:hidden ${light ? "bg-white/80" : "bg-black/10"}`}
        aria-live="polite"
        aria-atomic="true"
      >
        <PreviewContent tool={tool.name} light={light} project={project} />
      </div>
      <div
        className={`flex justify-between border-t px-5 py-3 text-[10px] text-[var(--preview-muted)] ${light ? "border-black/8" : "border-white/10"}`}
      >
        <span>Interactive preview</span>
        <span>{light ? "Light" : "Dark"} · Monotone</span>
      </div>
    </div>
  );
}
