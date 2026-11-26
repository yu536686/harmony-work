import { useEffect, useState } from "react";
import { ChevronRight, CircleAlert, Ellipsis, Folder, FolderPlus, LoaderCircle, Pin, Smartphone, Trash2 } from "lucide-react";
import type { ChatProject } from "../../utils/chatProjects";
import type { Session } from "../../services/tauri";
import SidebarSection, { SidebarDisclosure } from "../SidebarSection";

interface GlobalSessionRailProps {
  collapsed: boolean;
  projects: ChatProject[];
  activeProjectId: string | null;
  activeSessionId: string | null;
  runningBySession?: Record<string, boolean>;
  outcomesBySession?: Record<string, "unread" | "error">;
  labels: { projects: string; createProject: string; emptyProject: string; removeProject?: string };
  onProjectSelect: (project: ChatProject) => void;
  onSelect: (id: string) => void;
  onDelete: (event: React.MouseEvent, id: string, title: string) => void;
  onSessionMenu?: (event: React.MouseEvent<HTMLElement>, session: Session, project: ChatProject) => void;
  pinned?: ReadonlySet<string>;
  onRemoveProject: (project: ChatProject) => void;
  onCreateProject: () => void;
  t: (key: string, options?: Record<string, unknown>) => string;
  imFooter?: React.ReactNode;
}

export default function GlobalSessionRail({
  collapsed,
  projects,
  activeProjectId,
  activeSessionId,
  runningBySession = {},
  outcomesBySession = {},
  labels,
  onProjectSelect,
  onSelect,
  onDelete,
  onSessionMenu,
  pinned,
  onRemoveProject,
  onCreateProject,
  t,
  imFooter,
}: GlobalSessionRailProps) {
  const [projectsExpanded, setProjectsExpanded] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(projects.filter((project) => project.sessions.length > 0).map((project) => project.id)),
  );

  useEffect(() => {
    if (!activeProjectId) return;
    setExpanded((current) => {
      if (current.has(activeProjectId)) return current;
      const next = new Set(current);
      next.add(activeProjectId);
      return next;
    });
  }, [activeProjectId]);

  if (collapsed) return null;

  const toggleProject = (project: ChatProject) => {
    if (project.id !== activeProjectId) onProjectSelect(project);
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(project.id)) next.delete(project.id);
      else next.add(project.id);
      return next;
    });
  };

  return (
    <section className="global-session-rail">
      <SidebarSection label={labels.projects} icon={Folder} expanded={projectsExpanded}
        onToggle={() => setProjectsExpanded(value => !value)} action={
        <button type="button" className="sidebar-section-action" onClick={onCreateProject} aria-label={labels.createProject} title={labels.createProject}>
          <FolderPlus size={15} strokeWidth={1.8} aria-hidden="true" />
        </button>
      }>
      <div className="project-tree" role="tree" aria-label={labels.projects}>
        {projects.map((project) => {
          const isExpanded = expanded.has(project.id);
          const isActive = project.id === activeProjectId;
          const rows = pinned ? [...project.sessions].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id))) : project.sessions;
          return (
            <div key={project.id} className="project-tree-group" role="treeitem" aria-expanded={isExpanded}>
              <div className="project-tree-folder-row">
                <button
                  type="button"
                  className={`project-tree-folder ${isActive ? "active" : ""}`}
                  aria-expanded={isExpanded}
                  onClick={() => toggleProject(project)}
                  title={project.path ?? project.name}
                >
                  <ChevronRight className="sidebar-disclosure-chevron" data-expanded={isExpanded} size={14} aria-hidden="true" />
                  <Folder size={15} strokeWidth={1.8} />
                  <span>{project.name}</span>
                  {project.sessions.length > 0 && <small>{project.sessions.length}</small>}
                </button>
                {!project.system && project.path && (
                  <button
                    type="button"
                    className="project-tree-remove"
                    aria-label={labels.removeProject ?? "Remove project"}
                    title={labels.removeProject ?? "Remove project"}
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemoveProject(project);
                    }}
                  >
                    <Trash2 size={12} strokeWidth={1.8} />
                  </button>
                )}
              </div>
              <SidebarDisclosure expanded={isExpanded}>
                <div className="project-tree-children" role="group">
                  {rows.map((session) => {
                    const sessionRunning =
                      runningBySession[session.id] === true ||
                      (runningBySession[session.id] === undefined &&
                        session.status === "running" &&
                        !outcomesBySession[session.id]);
                    return (
                    <div key={session.id} className={`project-session-row ${session.id === activeSessionId ? "active" : ""}`}
                      onContextMenu={event => onSessionMenu?.(event, session, project)}>
                      <button
                        type="button"
                        className="project-session-select"
                        onClick={() => onSelect(session.id)}
                        title={session.title}
                        aria-label={`${session.title || t("chat.defaultTitle")}${sessionRunning ? "，正在执行" : outcomesBySession[session.id] === "error" ? "，执行出错" : outcomesBySession[session.id] === "unread" ? "，有未读结果" : ""}`}
                      >
                        <span className="project-session-indicator" aria-hidden="true">
                          {sessionRunning ? (
                            <LoaderCircle className="project-session-spinner" size={12} strokeWidth={2.2} />
                          ) : outcomesBySession[session.id] === "error" ? (
                            <CircleAlert className="project-session-error" size={12} strokeWidth={2.2} />
                          ) : outcomesBySession[session.id] === "unread" ? (
                            <span className="project-session-unread" />
                          ) : pinned?.has(session.id) ? <Pin size={12} /> : null}
                        </span>
                        <span>{session.title || t("chat.defaultTitle")}</span>{session.source === "mobile" && <small className="mobile-source-badge"><Smartphone size={10} /> 手机端</small>}
                      </button>
                      <button
                        type="button"
                        className="project-session-delete"
                        aria-label={t(onSessionMenu ? "chat.sessionMenu" : "chat.deleteChat")}
                        title={t(onSessionMenu ? "chat.sessionMenu" : "chat.deleteChat")}
                        aria-haspopup={onSessionMenu ? "menu" : undefined}
                        onClick={(event) => onSessionMenu ? onSessionMenu(event, session, project) : onDelete(event, session.id, session.title || t("chat.defaultTitle"))}
                      >
                        {onSessionMenu ? <Ellipsis size={15} /> : <Trash2 size={12} strokeWidth={1.8} />}
                      </button>
                    </div>
                  );
                  })}
                  {project.sessions.length === 0 && <div className="project-tree-empty">{labels.emptyProject}</div>}
                  {project.kind === "im" && imFooter}
                </div>
              </SidebarDisclosure>
            </div>
          );
        })}
      </div>
      </SidebarSection>
    </section>
  );
}
