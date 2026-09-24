import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentMode,
  AppSnapshot,
  Language,
  PermissionMode,
  Project,
  ProviderConfig,
  ProviderProtocol,
  RunEvent,
  RuntimeStats,
  Session,
  ThemeMode,
} from "../shared/contracts.js";

const copy = {
  "zh-CN": {
    brand: "TSUNAMI",
    projects: "项目",
    allProjects: "所有项目",
    newSession: "新会话",
    search: "搜索",
    skills: "Skills",
    mcp: "MCP",
    automations: "自动化",
    memory: "记忆",
    stats: "统计",
    plugins: "插件",
    installPlugin: "安装插件",
    enable: "启用",
    disable: "停用",
    settings: "设置",
    welcome: "把想法变成可验证的代码",
    welcomeBody:
      "连接一个模型，选择项目，然后让 TSUNAMI 读取、修改和验证真实文件。",
    addProject: "添加项目",
    openProject: "打开项目",
    noProject: "还没有项目",
    noProjectBody: "从一个本地 Git 或普通文件夹开始。",
    noProvider: "还没有模型连接",
    noProviderBody: "使用 API Key 或本地兼容端点；凭据仅由后台持有。",
    configure: "配置模型",
    inputPlaceholder: "描述要完成的工作…",
    send: "发送",
    plan: "Plan",
    execute: "Execute",
    goal: "Goal",
    ask: "人工审批",
    auto: "自动审批",
    full: "完全权限",
    yolo: "YOLO",
    changes: "Changes",
    files: "Files",
    runDetails: "运行详情",
    emptySession: "这个会话还没有消息",
    hostReady: "后台已连接",
    hostDisconnected: "后台断开",
    light: "浅色",
    dark: "深色",
    system: "跟随系统",
    english: "English",
    chinese: "中文",
    providerName: "连接名称",
    protocol: "协议",
    baseUrl: "Base URL",
    model: "模型 ID",
    apiKey: "API Key（可选）",
    save: "保存",
    test: "测试连接",
    memoryHint: "Vault 会在任务、工作区和验证成果之间保存可追溯上下文。",
    goalTitle: "持久目标",
    createGoal: "创建目标",
    goalPlaceholder: "要持续完成的目标…",
    running: "执行中",
    waiting: "等待审批",
    completed: "已完成",
    failed: "失败",
    stopped: "已停止",
    tool: "工具",
    approval: "需要审批",
    approve: "允许",
    deny: "拒绝",
    connectHint: "后台独立运行，关闭窗口不会停止任务。",
    language: "语言",
    theme: "主题",
    permission: "默认权限",
    openSettings: "打开设置",
    noSkills: "尚未安装 Skills",
    noMcp: "尚未配置 MCP 服务",
    evidence: "证据",
    refresh: "刷新",
    cancel: "取消",
    chatgptLogin: "ChatGPT 登录",
    oauthStarted: "已打开系统浏览器，等待授权…",
    attach: "附件",
    attached: "已添加附件",
    approveRun: "批准执行",
    rejectRun: "拒绝",
    noChanges: "当前没有未提交修改",
    gitStatus: "Git 状态",
    refreshFiles: "刷新文件",
    openFile: "打开文件",
    runTest: "运行验证",
    schedule: "定时任务",
    /* model management */
    models: "模型管理",
    addModel: "添加模型",
    editModel: "编辑",
    deleteModel: "删除",
    activeModel: "当前模型",
    noModels: "还没有模型",
    noModelsBody: "添加一个 API 连接来开始。",
    selectModel: "选择模型",
    enabled: "已启用",
    disabled: "已停用",
    /* skills management */
    installSkill: "安装 Skill",
    uninstallSkill: "卸载",
    diagnose: "诊断",
    skillPath: "本地路径或 Git URL",
    skillScope: "范围",
    global: "全局",
    project: "项目",
    /* mcp management */
    addMcp: "添加 MCP 服务",
    mcpName: "服务名称",
    mcpTransport: "传输协议",
    mcpCommand: "命令 / URL",
    connect: "连接",
    disconnect: "断开",
    connected: "已连接",
    disconnected: "未连接",
    tools: "工具",
    resources: "资源",
    prompts: "提示",
    backToProjects: "返回项目列表",
  },
  "en-US": {
    brand: "TSUNAMI",
    projects: "Projects",
    allProjects: "All projects",
    newSession: "New session",
    search: "Search",
    skills: "Skills",
    mcp: "MCP",
    automations: "Automations",
    memory: "Memory",
    stats: "Statistics",
    plugins: "Plugins",
    installPlugin: "Install plugin",
    enable: "Enable",
    disable: "Disable",
    settings: "Settings",
    welcome: "Turn intent into verifiable code",
    welcomeBody:
      "Connect a model, choose a project, and let TSUNAMI read, change, and verify real files.",
    addProject: "Add project",
    openProject: "Open project",
    noProject: "No projects yet",
    noProjectBody: "Start with a local Git repository or any folder.",
    noProvider: "No model connection",
    noProviderBody:
      "Use an API key or a local compatible endpoint. Credentials stay in the Host.",
    configure: "Configure model",
    inputPlaceholder: "Describe the work to do…",
    send: "Send",
    plan: "Plan",
    execute: "Execute",
    goal: "Goal",
    ask: "Ask approval",
    auto: "Auto approval",
    full: "Full access",
    yolo: "YOLO",
    changes: "Changes",
    files: "Files",
    runDetails: "Run details",
    emptySession: "No messages in this session",
    hostReady: "Host connected",
    hostDisconnected: "Host disconnected",
    light: "Light",
    dark: "Dark",
    system: "System",
    english: "English",
    chinese: "中文",
    providerName: "Connection name",
    protocol: "Protocol",
    baseUrl: "Base URL",
    model: "Model ID",
    apiKey: "API key (optional)",
    save: "Save",
    test: "Test connection",
    memoryHint:
      "Vault keeps traceable context across tasks, workspaces, and verified outcomes.",
    goalTitle: "Persistent goal",
    createGoal: "Create goal",
    goalPlaceholder: "A goal to keep working on…",
    running: "Running",
    waiting: "Waiting for approval",
    completed: "Completed",
    failed: "Failed",
    stopped: "Stopped",
    tool: "Tool",
    approval: "Approval required",
    approve: "Allow",
    deny: "Deny",
    connectHint:
      "The Host runs independently; closing the window does not stop work.",
    language: "Language",
    theme: "Theme",
    permission: "Default permission",
    openSettings: "Open settings",
    noSkills: "No Skills installed",
    noMcp: "No MCP servers configured",
    evidence: "Evidence",
    refresh: "Refresh",
    cancel: "Cancel",
    chatgptLogin: "Sign in with ChatGPT",
    oauthStarted: "System browser opened; waiting for authorization…",
    attach: "Attach",
    attached: "Attached",
    approveRun: "Approve",
    rejectRun: "Deny",
    noChanges: "No uncommitted changes",
    gitStatus: "Git status",
    refreshFiles: "Refresh files",
    openFile: "Open file",
    runTest: "Run verification",
    schedule: "Schedule",
    /* model management */
    models: "Models",
    addModel: "Add model",
    editModel: "Edit",
    deleteModel: "Delete",
    activeModel: "Active model",
    noModels: "No models yet",
    noModelsBody: "Add an API connection to get started.",
    selectModel: "Select model",
    enabled: "Enabled",
    disabled: "Disabled",
    /* skills management */
    installSkill: "Install Skill",
    uninstallSkill: "Uninstall",
    diagnose: "Diagnose",
    skillPath: "Local path or Git URL",
    skillScope: "Scope",
    global: "Global",
    project: "Project",
    /* mcp management */
    addMcp: "Add MCP server",
    mcpName: "Server name",
    mcpTransport: "Transport",
    mcpCommand: "Command / URL",
    connect: "Connect",
    disconnect: "Disconnect",
    connected: "Connected",
    disconnected: "Disconnected",
    tools: "Tools",
    resources: "Resources",
    prompts: "Prompts",
    backToProjects: "Back to projects",
  },
} as const;

type Copy = { [K in keyof (typeof copy)["zh-CN"]]: string };

type View =
  | "workspace"
  | "skills"
  | "mcp"
  | "automations"
  | "memory"
  | "stats"
  | "plugins"
  | "settings";

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | undefined>();
  const [language, setLanguage] = useState<Language>("zh-CN");
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [view, setView] = useState<View>("workspace");
  const [selectedProject, setSelectedProject] = useState<string>();
  const [selectedSession, setSelectedSession] = useState<string>();
  const [mode, setMode] = useState<AgentMode>("execute");
  const [permission, setPermission] = useState<PermissionMode>("auto");
  const [input, setInput] = useState("");
  const [rightPanel, setRightPanel] = useState<
    "changes" | "files" | "runs" | undefined
  >();
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [showProvider, setShowProvider] = useState(false);
  const [editingProvider, setEditingProvider] = useState<
    ProviderConfig | undefined
  >();
  const [showGoal, setShowGoal] = useState(false);
  const [error, setError] = useState<string>();
  const [approval, setApproval] = useState<RunEvent>();
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>();
  const [showSkillInstall, setShowSkillInstall] = useState(false);
  const [showMcpAdd, setShowMcpAdd] = useState(false);
  /** When true, sidebar shows the project list for switching/adding */
  const [showProjectList, setShowProjectList] = useState(false);
  const t = copy[language];

  const refresh = useCallback(async () => {
    try {
      const value = (await window.tsunami.request("snapshot")) as AppSnapshot;
      setSnapshot(value);
      setEvents((current) => {
        const merged = new Map(
          [...current, ...value.events].map((event) => [event.eventId, event]),
        );
        return [...merged.values()]
          .sort((left, right) => left.sequence - right.sequence)
          .slice(-200);
      });
      setLanguage(value.settings.language);
      setTheme(value.settings.theme);
      setPermission(value.settings.permissionMode);
      setSelectedProject(
        (current) =>
          current ?? value.settings.lastProjectId ?? value.projects[0]?.id,
      );
      setSelectedSession((current) => current ?? value.sessions[0]?.id);
      setActiveProviderId((current) => current ?? value.providers[0]?.id);
      setError(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const unsubscribe = window.tsunami.onEvent((event) => {
      setEvents((current) => [...current.slice(-199), event]);
      if (event.type === "approval.created") setApproval(event);
      if (["run.finished", "run.failed", "run.cancelled"].includes(event.type))
        setApproval(undefined);
      if (
        [
          "run.finished",
          "run.failed",
          "project.created",
          "session.created",
          "provider.updated",
          "goal.updated",
        ].includes(event.type)
      )
        void refresh();
      if (
        event.type === "oauth.auth_url" &&
        typeof event.payload.url === "string"
      ) {
        void window.tsunami.openExternal(event.payload.url);
        setError(copy[language].oauthStarted);
      }
      if (event.type === "oauth.device_code") {
        setError(
          `${copy[language].oauthStarted} ${String(event.payload.userCode ?? "")}`,
        );
      }
    });
    return unsubscribe;
  }, [refresh]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  useEffect(() => {
    if (!snapshot) return;
    void Promise.all([
      window.tsunami.request("setSetting", {
        key: "language",
        value: language,
      }),
      window.tsunami.request("setSetting", { key: "theme", value: theme }),
      window.tsunami.request("setSetting", {
        key: "permissionMode",
        value: permission,
      }),
    ]).catch(() => {});
  }, [language, permission, snapshot, theme]);

  const project = snapshot?.projects.find(
    (item) => item.id === selectedProject,
  );
  const sessions = useMemo(
    () =>
      snapshot?.sessions.filter((item) => item.projectId === selectedProject) ??
      [],
    [snapshot?.sessions, selectedProject],
  );
  const session =
    snapshot?.sessions.find((item) => item.id === selectedSession) ??
    sessions[0];
  const messages =
    snapshot?.messages.filter((item) => item.sessionId === session?.id) ?? [];
  const currentRun = snapshot?.runs.find(
    (run) =>
      run.sessionId === session?.id &&
      ["queued", "running", "waiting"].includes(run.status),
  );
  const sessionEvents = events
    .filter(
      (event) =>
        event.sessionId === session?.id || event.runId === currentRun?.id,
    )
    .slice(-40);

  async function addProject(): Promise<void> {
    const rootPath = await window.tsunami.pickProject();
    if (!rootPath) return;
    try {
      const created = (await window.tsunami.request("createProject", {
        rootPath,
      })) as Project;
      const createdSession = await window.tsunami.request("createSession", {
        projectId: created.id,
        title: language === "zh-CN" ? "第一次工作" : "First task",
        mode,
      });
      setSelectedProject(created.id);
      setSelectedSession((createdSession as Session).id);
      setShowProjectList(false);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function newSession(): Promise<void> {
    if (!project) return;
    const created = (await window.tsunami.request("createSession", {
      projectId: project.id,
      title: language === "zh-CN" ? "新会话" : "New session",
      mode,
    })) as Session;
    setSelectedSession(created.id);
    await refresh();
  }
  async function send(): Promise<void> {
    if (!input.trim() || !session || currentRun) return;
    try {
      await window.tsunami.request("sendMessage", {
        sessionId: session.id,
        prompt: input.trim(),
        mode,
        permissionMode: permission,
        providerId: activeProviderId,
      });
      setInput("");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function saveProvider(data: Record<string, unknown>): Promise<void> {
    try {
      await window.tsunami.request("saveProvider", data);
      setShowProvider(false);
      setEditingProvider(undefined);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function deleteProvider(id: string): Promise<void> {
    try {
      await window.tsunami.request("saveProvider", { id, _delete: true });
      if (activeProviderId === id) setActiveProviderId(undefined);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function loginChatGpt(): Promise<void> {
    try {
      const result = (await window.tsunami.request("oauthLogin", {
        method: "browser",
      })) as { ok?: boolean; error?: string };
      if (result.ok) setError(undefined);
      else setError(result.error ?? "ChatGPT login did not complete");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function createGoal(): Promise<void> {
    if (!project || !input.trim()) return;
    await window.tsunami.request("createGoal", {
      projectId: project.id,
      objective: input.trim(),
      acceptanceCriteria: [],
    });
    setInput("");
    setShowGoal(false);
    await refresh();
  }

  async function attachFile(): Promise<void> {
    const file = await window.tsunami.pickFile();
    if (!file) return;
    try {
      await window.tsunami.request("attachFile", {
        sourcePath: file,
        projectId: project?.id,
        sessionId: session?.id,
      });
      setAttachedFiles((current) => [...current, file]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function installPlugin(): Promise<void> {
    const sourcePath = await window.tsunami.pickProject();
    if (!sourcePath) return;
    try {
      await window.tsunami.request("installPlugin", { sourcePath });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function togglePlugin(id: string, enabled: boolean): Promise<void> {
    try {
      await window.tsunami.request("togglePlugin", { id, enabled });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function resolveApproval(allowed: boolean): Promise<void> {
    if (!approval) return;
    await window.tsunami.request("approve", {
      approvalId: String(approval.payload.approvalId ?? ""),
      allowed,
    });
    setApproval(undefined);
  }

  /* --- Skills actions --- */
  async function installSkill(data: {
    source: string;
    scope: string;
  }): Promise<void> {
    try {
      await window.tsunami.request("installSkill", {
        source: data.source,
        scope: data.scope,
        projectId: project?.id,
      });
      setShowSkillInstall(false);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function uninstallSkill(id: string): Promise<void> {
    try {
      await window.tsunami.request("uninstallSkill", { id });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function toggleSkill(id: string, enabled: boolean): Promise<void> {
    try {
      await window.tsunami.request("toggleSkill", { id, enabled });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function diagnoseSkill(id: string): Promise<void> {
    try {
      const result = await window.tsunami.request("skillDiagnostics", { id });
      setError(
        typeof result === "string" ? result : JSON.stringify(result, null, 2),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  /* --- MCP actions --- */
  async function addMcpServer(data: {
    name: string;
    transport: string;
    command: string;
  }): Promise<void> {
    try {
      await window.tsunami.request("configureMcp", {
        action: "add",
        name: data.name,
        transport: data.transport,
        command: data.command,
      });
      setShowMcpAdd(false);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function removeMcpServer(id: string): Promise<void> {
    try {
      await window.tsunami.request("configureMcp", {
        action: "remove",
        id,
      });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function toggleMcpServer(id: string, enabled: boolean): Promise<void> {
    try {
      await window.tsunami.request("configureMcp", {
        action: "toggle",
        id,
        enabled,
      });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function selectProject(id: string) {
    setSelectedProject(id);
    setShowProjectList(false);
    setView("workspace");
    const projectSessions =
      snapshot?.sessions.filter((s) => s.projectId === id) ?? [];
    if (projectSessions.length > 0 && projectSessions[0]) {
      setSelectedSession(projectSessions[0].id);
    } else {
      setSelectedSession(undefined);
    }
    void window.tsunami
      .request("setSetting", { key: "lastProjectId", value: id })
      .catch(() => {});
  }

  if (!snapshot && !error)
    return (
      <div className="loading-screen">
        <span className="wordmark">TSUNAMI</span>
        <span className="loading-dot" />
      </div>
    );
  return (
    <div className="app-shell">
      {/* ─── Sidebar ─── */}
      <aside className="sidebar">
        <div className="sidebar-head">
          <div className="brand-mark">T</div>
          <strong>{t.brand}</strong>
          <span
            className={`host-dot ${snapshot?.host.status === "ready" ? "ready" : ""}`}
            title={
              snapshot?.host.status === "ready"
                ? t.hostReady
                : t.hostDisconnected
            }
          />
        </div>

        {/* Project switcher */}
        <button
          className="project-switcher"
          onClick={() => setShowProjectList(!showProjectList)}
        >
          <span className="project-avatar">
            {project?.name?.slice(0, 1).toUpperCase() ?? "—"}
          </span>
          <span className="truncate">{project?.name ?? t.noProject}</span>
          <span className="chevron">{showProjectList ? "⌃" : "⌄"}</span>
        </button>

        {/* Project list dropdown */}
        {showProjectList && (
          <div className="project-dropdown">
            <div className="section-label">{t.allProjects}</div>
            {snapshot?.projects.map((p) => (
              <button
                key={p.id}
                className={`project-dropdown-item ${p.id === selectedProject ? "selected" : ""}`}
                onClick={() => selectProject(p.id)}
              >
                <span className="project-avatar-small">
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="project-dropdown-info">
                  <span className="truncate">{p.name}</span>
                  <small className="truncate">{p.rootPath}</small>
                </div>
              </button>
            ))}
            <button
              className="project-dropdown-item add-project-item"
              onClick={addProject}
            >
              <span className="project-avatar-small add">＋</span>
              <span>{t.addProject}</span>
            </button>
          </div>
        )}

        {!showProjectList && (
          <>
            <button
              className="new-session"
              onClick={project ? newSession : addProject}
            >
              <span>＋</span>
              {project ? t.newSession : t.addProject}
            </button>
            <nav className="nav-list">
              <button
                className={view === "workspace" ? "active" : ""}
                onClick={() => setView("workspace")}
              >
                <span>⌂</span>
                {t.projects}
              </button>
              <button
                className={view === "skills" ? "active" : ""}
                onClick={() => setView("skills")}
              >
                <span>✦</span>
                {t.skills}
                <small>{snapshot?.skills.length || ""}</small>
              </button>
              <button
                className={view === "mcp" ? "active" : ""}
                onClick={() => setView("mcp")}
              >
                <span>⌘</span>
                {t.mcp}
                <small>{snapshot?.mcpServers.length || ""}</small>
              </button>
              <button
                className={view === "automations" ? "active" : ""}
                onClick={() => setView("automations")}
              >
                <span>◷</span>
                {t.automations}
              </button>
              <button
                className={view === "memory" ? "active" : ""}
                onClick={() => setView("memory")}
              >
                <span>◌</span>
                {t.memory}
              </button>
              <button
                className={view === "stats" ? "active" : ""}
                onClick={() => setView("stats")}
              >
                <span>◫</span>
                {t.stats}
              </button>
              <button
                className={view === "plugins" ? "active" : ""}
                onClick={() => setView("plugins")}
              >
                <span>◇</span>
                {t.plugins}
                <small>{snapshot?.plugins.length || ""}</small>
              </button>
            </nav>
            <div className="sidebar-spacer" />

            {/* Session list for current project */}
            {project && (
              <div className="session-list">
                <div className="section-label">
                  {language === "zh-CN" ? "会话" : "Sessions"}
                  <small className="session-count">
                    {sessions.length || ""}
                  </small>
                </div>
                {sessions.slice(0, 20).map((item) => (
                  <button
                    key={item.id}
                    className={`session-item ${item.id === session?.id ? "selected" : ""}`}
                    onClick={() => {
                      setSelectedSession(item.id);
                      setView("workspace");
                    }}
                  >
                    <span className={`status-pill ${item.status}`} />{" "}
                    <span className="truncate">{item.title}</span>
                  </button>
                ))}
              </div>
            )}
            <button
              className={`nav-settings ${view === "settings" ? "active" : ""}`}
              onClick={() => setView("settings")}
            >
              <span>⚙</span>
              {t.settings}
            </button>
            <div className="sidebar-footer">
              <span className="version">v0.1.0</span>
              <button
                className="icon-button"
                onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                aria-label={t.theme}
              >
                {theme === "dark" ? "☼" : "◐"}
              </button>
            </div>
          </>
        )}
      </aside>

      {/* ─── Main area ─── */}
      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs">
            <button
              className="breadcrumb-btn"
              onClick={() => setShowProjectList(true)}
            >
              {t.projects}
            </button>
            {project && (
              <>
                <span className="slash">/</span>
                <button
                  className="breadcrumb-btn active"
                  onClick={() => setView("workspace")}
                >
                  {project.name}
                </button>
              </>
            )}
            {session && (
              <>
                <span className="slash">/</span>
                <strong>{session.title}</strong>
              </>
            )}
          </div>
          <div className="top-actions">
            {/* Model quick-switch */}
            {snapshot && snapshot.providers.length > 0 && (
              <select
                className="model-switcher"
                value={activeProviderId ?? ""}
                onChange={(e) => setActiveProviderId(e.target.value)}
                aria-label={t.selectModel}
              >
                {snapshot.providers
                  .filter((p) => p.enabled)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.modelId}
                    </option>
                  ))}
              </select>
            )}
            <button
              className="quiet-button"
              onClick={() => setRightPanel("changes")}
            >
              {t.changes}
            </button>
            <button
              className="quiet-button"
              onClick={() => setRightPanel("files")}
            >
              {t.files}
            </button>
            <button
              className="quiet-button"
              onClick={() => setRightPanel("runs")}
            >
              {currentRun ? (
                <>
                  <span className="spinner" /> {t.running}
                </>
              ) : (
                t.runDetails
              )}
            </button>
          </div>
        </header>
        {error && (
          <div className="error-banner">
            <span>!</span>
            {error}
            <button onClick={() => void refresh()}>{t.refresh}</button>
          </div>
        )}
        {approval && (
          <div className="approval-banner">
            <span>!</span>
            <div>
              <strong>{t.approval}</strong>
              <small>
                {String(approval.payload.risk ?? approval.payload.tool ?? "")}
              </small>
            </div>
            <button
              className="secondary-button"
              onClick={() => void resolveApproval(false)}
            >
              {t.rejectRun}
            </button>
            <button
              className="primary-button"
              onClick={() => void resolveApproval(true)}
            >
              {t.approveRun}
            </button>
          </div>
        )}
        {view !== "workspace" ? (
          <AuxiliaryView
            view={view}
            snapshot={snapshot}
            t={t}
            language={language}
            setLanguage={setLanguage}
            theme={theme}
            setTheme={setTheme}
            permission={permission}
            setPermission={setPermission}
            onProvider={() => {
              setEditingProvider(undefined);
              setShowProvider(true);
            }}
            onEditProvider={(p) => {
              setEditingProvider(p);
              setShowProvider(true);
            }}
            onDeleteProvider={deleteProvider}
            onSetActiveProvider={setActiveProviderId}
            activeProviderId={activeProviderId}
            projectId={project?.id}
            onInstallPlugin={installPlugin}
            onTogglePlugin={togglePlugin}
            /* skills */
            onShowSkillInstall={() => setShowSkillInstall(true)}
            onUninstallSkill={uninstallSkill}
            onToggleSkill={toggleSkill}
            onDiagnoseSkill={diagnoseSkill}
            /* mcp */
            onShowMcpAdd={() => setShowMcpAdd(true)}
            onRemoveMcp={removeMcpServer}
            onToggleMcp={toggleMcpServer}
            onRefresh={refresh}
          />
        ) : (
          <>
            {!project ? (
              <Welcome
                t={t}
                onAdd={addProject}
                onProvider={() => setShowProvider(true)}
                hasProvider={Boolean(snapshot?.providers.length)}
              />
            ) : (
              <>
                <section className="conversation-header">
                  <div>
                    <h1>{session?.title ?? t.newSession}</h1>
                    <p>{project.rootPath}</p>
                  </div>
                  <div className="mode-segment">
                    <button
                      className={mode === "plan" ? "selected" : ""}
                      onClick={() => setMode("plan")}
                    >
                      {t.plan}
                    </button>
                    <button
                      className={mode === "execute" ? "selected" : ""}
                      onClick={() => setMode("execute")}
                    >
                      {t.execute}
                    </button>
                    <button
                      className={mode === "goal" ? "selected" : ""}
                      onClick={() => setMode("goal")}
                    >
                      {t.goal}
                    </button>
                  </div>
                </section>
                <section className="conversation-scroll">
                  <div className="conversation-content">
                    {messages.length === 0 && (
                      <div className="empty-session">
                        <div className="empty-orbit">◌</div>
                        <h2>{t.emptySession}</h2>
                        <p>{t.welcomeBody}</p>
                        <div className="suggestions">
                          <button
                            onClick={() =>
                              setInput(
                                language === "zh-CN"
                                  ? "分析这个项目的结构并告诉我从哪里开始。"
                                  : "Analyze this project and tell me where to start.",
                              )
                            }
                          >
                            {language === "zh-CN"
                              ? "分析项目"
                              : "Analyze project"}
                          </button>
                          <button
                            onClick={() =>
                              setInput(
                                language === "zh-CN"
                                  ? "运行现有测试并修复第一个失败。"
                                  : "Run the existing tests and fix the first failure.",
                              )
                            }
                          >
                            {language === "zh-CN" ? "运行测试" : "Run tests"}
                          </button>
                        </div>
                      </div>
                    )}
                    {messages.map((message) => (
                      <MessageRow key={message.id} message={message} t={t} />
                    ))}
                    {sessionEvents.map((event) => (
                      <EventRow key={event.eventId} event={event} t={t} />
                    ))}
                    {currentRun && (
                      <div className="working-row">
                        <span className="spinner" />
                        <span>{t.running}</span>
                        <button
                          onClick={() =>
                            void window.tsunami.request("abortRun", {
                              runId: currentRun.id,
                            })
                          }
                        >
                          {t.stopped}
                        </button>
                      </div>
                    )}
                  </div>
                </section>
                <Composer
                  input={input}
                  setInput={setInput}
                  send={send}
                  mode={mode}
                  setMode={setMode}
                  permission={permission}
                  setPermission={setPermission}
                  t={t}
                  disabled={
                    !session ||
                    Boolean(currentRun) ||
                    !snapshot?.providers.length
                  }
                  onGoal={() => setShowGoal(true)}
                  onAttach={attachFile}
                  attachedFiles={attachedFiles}
                  providers={snapshot?.providers ?? []}
                  activeProviderId={activeProviderId}
                  onProviderChange={setActiveProviderId}
                />
              </>
            )}
          </>
        )}
      </main>
      {rightPanel && (
        <ContextPanel
          panel={rightPanel}
          snapshot={snapshot}
          project={project}
          t={t}
          onClose={() => setRightPanel(undefined)}
        />
      )}
      {showProvider && (
        <ProviderDialog
          t={t}
          existing={editingProvider}
          onClose={() => {
            setShowProvider(false);
            setEditingProvider(undefined);
          }}
          onSave={saveProvider}
          onOAuth={loginChatGpt}
        />
      )}
      {showGoal && (
        <GoalDialog
          t={t}
          onClose={() => setShowGoal(false)}
          onSave={createGoal}
          input={input}
          setInput={setInput}
        />
      )}
      {showSkillInstall && (
        <SkillInstallDialog
          t={t}
          onClose={() => setShowSkillInstall(false)}
          onInstall={installSkill}
        />
      )}
      {showMcpAdd && (
        <McpAddDialog
          t={t}
          onClose={() => setShowMcpAdd(false)}
          onAdd={addMcpServer}
        />
      )}
    </div>
  );
}

/* ─── Welcome ─── */
function Welcome({
  t,
  onAdd,
  onProvider,
  hasProvider,
}: {
  t: Copy;
  onAdd: () => void;
  onProvider: () => void;
  hasProvider: boolean;
}) {
  return (
    <div className="welcome">
      <div className="welcome-symbol">T</div>
      <h1>{t.welcome}</h1>
      <p>{t.welcomeBody}</p>
      <div className="welcome-actions">
        <button className="primary-button" onClick={onAdd}>
          ＋ {t.addProject}
        </button>
        {!hasProvider && (
          <button className="secondary-button" onClick={onProvider}>
            {t.configure}
          </button>
        )}
      </div>
      <div className="welcome-note">
        <span className="host-dot ready" />
        {t.connectHint}
      </div>
    </div>
  );
}

/* ─── MessageRow ─── */
function MessageRow({
  message,
  t,
}: {
  message: AppSnapshot["messages"][number];
  t: Copy;
}) {
  return (
    <article className={`message-row ${message.role}`}>
      <div className="message-meta">
        <span className={`role-dot ${message.role}`} />
        {message.role === "user"
          ? "You"
          : message.role === "tool"
            ? `${t.tool}${message.toolName ? ` · ${message.toolName}` : ""}`
            : "TSUNAMI"}
        <time>{new Date(message.createdAt).toLocaleTimeString()}</time>
      </div>
      <div
        className={`message-body ${message.toolState ? `tool-${message.toolState}` : ""}`}
      >
        {message.toolState && (
          <span className="tool-state">{message.toolState}</span>
        )}
        <pre>{message.text}</pre>
      </div>
    </article>
  );
}

/* ─── EventRow ─── */
function EventRow({ event, t }: { event: RunEvent; t: Copy }) {
  if (
    !event.type.startsWith("tool.") &&
    event.type !== "approval.created" &&
    event.type !== "provider.status"
  )
    return null;
  const payload = event.payload;
  return (
    <div className={`event-row ${event.type}`}>
      <span className="event-icon">
        {event.type === "approval.created"
          ? "!"
          : event.type.startsWith("tool.")
            ? "▸"
            : "·"}
      </span>
      <span>
        {event.type === "approval.created"
          ? t.approval
          : `${t.tool} ${String(payload.tool ?? payload.status ?? "")}`}
      </span>
      <span className="event-detail">
        {typeof payload.result === "string"
          ? payload.result.slice(0, 120)
          : typeof payload.text === "string"
            ? payload.text.slice(0, 120)
            : ""}
      </span>
    </div>
  );
}

/* ─── Composer ─── */
function Composer({
  input,
  setInput,
  send,
  mode,
  setMode,
  permission,
  setPermission,
  t,
  disabled,
  onGoal,
  onAttach,
  attachedFiles,
  providers,
  activeProviderId,
  onProviderChange,
}: {
  input: string;
  setInput: (value: string) => void;
  send: () => Promise<void>;
  mode: AgentMode;
  setMode: (mode: AgentMode) => void;
  permission: PermissionMode;
  setPermission: (mode: PermissionMode) => void;
  t: Copy;
  disabled: boolean;
  onGoal: () => void;
  onAttach: () => Promise<void>;
  attachedFiles: string[];
  providers: ProviderConfig[];
  activeProviderId?: string;
  onProviderChange: (id: string) => void;
}) {
  return (
    <div className="composer-wrap">
      <div className="composer">
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void (mode === "goal" ? onGoal() : send());
            }
          }}
          placeholder={disabled ? t.noProviderBody : t.inputPlaceholder}
          rows={3}
        />
        <div className="composer-toolbar">
          <div className="toolbar-left">
            <button
              className="tool-button"
              type="button"
              onClick={() => void onAttach()}
            >
              ＋ {t.attach}
            </button>
            <button className="tool-button">@ {t.files}</button>
            <span className="toolbar-separator" />
            <select
              value={mode}
              onChange={(event) => setMode(event.target.value as AgentMode)}
              aria-label="Mode"
            >
              <option value="plan">{t.plan}</option>
              <option value="execute">{t.execute}</option>
              <option value="goal">{t.goal}</option>
            </select>
            <select
              value={permission}
              onChange={(event) =>
                setPermission(event.target.value as PermissionMode)
              }
              aria-label="Permission"
            >
              <option value="ask">{t.ask}</option>
              <option value="auto">{t.auto}</option>
              <option value="full">{t.full}</option>
              <option value="yolo">{t.yolo}</option>
            </select>
            {providers.length > 0 && (
              <>
                <span className="toolbar-separator" />
                <select
                  className="model-select-composer"
                  value={activeProviderId ?? ""}
                  onChange={(e) => onProviderChange(e.target.value)}
                  aria-label={t.selectModel}
                >
                  {providers
                    .filter((p) => p.enabled)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.modelId}
                      </option>
                    ))}
                </select>
              </>
            )}
          </div>
          <button
            className="send-button"
            onClick={() => void (mode === "goal" ? onGoal() : send())}
            disabled={disabled || !input.trim()}
          >
            {t.send}
            <span>↵</span>
          </button>
        </div>
      </div>
      <div className="composer-hint">
        <span>/</span> {t.permission}
        {attachedFiles.length > 0 && (
          <span className="attachment-hint">
            {" "}
            · {t.attached}: {attachedFiles.length}
          </span>
        )}
      </div>
    </div>
  );
}

/* ─── ContextPanel ─── */
function ContextPanel({
  panel,
  snapshot,
  project,
  t,
  onClose,
}: {
  panel: "changes" | "files" | "runs";
  snapshot?: AppSnapshot;
  project?: Project;
  t: Copy;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<string>("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    if (!project)
      return () => {
        active = false;
      };
    setLoading(true);
    const load = async () => {
      try {
        const value =
          panel === "files"
            ? await window.tsunami.request("listFiles", {
                projectId: project.id,
              })
            : panel === "changes"
              ? await window.tsunami.request("gitDiff", {
                  projectId: project.id,
                })
              : undefined;
        if (active)
          setDetail(
            typeof value === "string" ? value : JSON.stringify(value, null, 2),
          );
      } catch (reason) {
        if (active)
          setDetail(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [panel, project]);
  return (
    <aside className="context-panel">
      <div className="panel-head">
        <strong>
          {panel === "changes"
            ? t.changes
            : panel === "files"
              ? t.files
              : t.runDetails}
        </strong>
        <button onClick={onClose}>×</button>
      </div>
      {panel === "runs" ? (
        <div className="panel-list">
          {snapshot?.runs.slice(0, 20).map((run) => (
            <div className="run-card" key={run.id}>
              <span className={`status-pill ${run.status}`} />
              <div>
                <strong>{run.status}</strong>
                <small>
                  {run.provider ?? "—"} · {run.model ?? "—"}
                </small>
              </div>
              <time>{new Date(run.startedAt).toLocaleTimeString()}</time>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel-empty">
          <span>{panel === "files" ? "⌘" : "∆"}</span>
          <p>{project ? project.rootPath : t.noProject}</p>
          {loading ? (
            <small className="spinner" />
          ) : (
            <pre className="panel-output">{detail || t.noChanges}</pre>
          )}
        </div>
      )}
    </aside>
  );
}

/* ─── AuxiliaryView ─── */
function AuxiliaryView({
  view,
  snapshot,
  t,
  language,
  setLanguage,
  theme,
  setTheme,
  permission,
  setPermission,
  onProvider,
  onEditProvider,
  onDeleteProvider,
  onSetActiveProvider,
  activeProviderId,
  projectId,
  onInstallPlugin,
  onTogglePlugin,
  onShowSkillInstall,
  onUninstallSkill,
  onToggleSkill,
  onDiagnoseSkill,
  onShowMcpAdd,
  onRemoveMcp,
  onToggleMcp,
  onRefresh,
}: {
  view: View;
  snapshot?: AppSnapshot;
  t: Copy;
  language: Language;
  setLanguage: (language: Language) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  permission: PermissionMode;
  setPermission: (mode: PermissionMode) => void;
  onProvider: () => void;
  onEditProvider: (p: ProviderConfig) => void;
  onDeleteProvider: (id: string) => Promise<void>;
  onSetActiveProvider: (id: string) => void;
  activeProviderId?: string;
  projectId?: string;
  onInstallPlugin: () => Promise<void>;
  onTogglePlugin: (id: string, enabled: boolean) => Promise<void>;
  onShowSkillInstall: () => void;
  onUninstallSkill: (id: string) => Promise<void>;
  onToggleSkill: (id: string, enabled: boolean) => Promise<void>;
  onDiagnoseSkill: (id: string) => Promise<void>;
  onShowMcpAdd: () => void;
  onRemoveMcp: (id: string) => Promise<void>;
  onToggleMcp: (id: string, enabled: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [scheduleInput, setScheduleInput] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [stats, setStats] = useState<RuntimeStats>();
  useEffect(() => {
    if (view !== "stats") return;
    void window.tsunami
      .request("runtimeStats", projectId ? { projectId } : {})
      .then((value) => setStats(value as RuntimeStats));
  }, [projectId, view]);

  /* ─ Stats view ─ */
  if (view === "stats")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">TSUNAMI</span>
          <h1>{t.stats}</h1>
          <p>{t.connectHint}</p>
        </div>
        <div className="settings-grid">
          {[
            [t.running, stats?.runs ?? 0],
            [t.completed, stats?.succeeded ?? 0],
            [t.failed, stats?.failed ?? 0],
            [t.tool, stats?.toolEvents ?? 0],
            ["Tokens", stats?.tokens ?? 0],
            ["Duration (ms)", stats?.durationMs ?? 0],
            [t.approval, stats?.approvals ?? 0],
          ].map(([label, value]) => (
            <section className="settings-card" key={String(label)}>
              <h3>{String(label)}</h3>
              <strong className="stat-value">{String(value)}</strong>
            </section>
          ))}
        </div>
      </div>
    );

  /* ─ Settings view (with full model management) ─ */
  if (view === "settings")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">TSUNAMI</span>
          <h1>{t.settings}</h1>
          <p>{t.connectHint}</p>
        </div>
        <div className="settings-grid">
          <section className="settings-card">
            <h3>{t.language}</h3>
            <div className="choice-row">
              <button
                className={language === "zh-CN" ? "selected" : ""}
                onClick={() => setLanguage("zh-CN")}
              >
                {t.chinese}
              </button>
              <button
                className={language === "en-US" ? "selected" : ""}
                onClick={() => setLanguage("en-US")}
              >
                {t.english}
              </button>
            </div>
          </section>
          <section className="settings-card">
            <h3>{t.theme}</h3>
            <div className="choice-row">
              <button
                className={theme === "light" ? "selected" : ""}
                onClick={() => setTheme("light")}
              >
                {t.light}
              </button>
              <button
                className={theme === "dark" ? "selected" : ""}
                onClick={() => setTheme("dark")}
              >
                {t.dark}
              </button>
              <button
                className={theme === "system" ? "selected" : ""}
                onClick={() => setTheme("system")}
              >
                {t.system}
              </button>
            </div>
          </section>
          <section className="settings-card">
            <h3>{t.permission}</h3>
            <div className="choice-row wrap">
              <button
                className={permission === "ask" ? "selected" : ""}
                onClick={() => setPermission("ask")}
              >
                {t.ask}
              </button>
              <button
                className={permission === "auto" ? "selected" : ""}
                onClick={() => setPermission("auto")}
              >
                {t.auto}
              </button>
              <button
                className={permission === "full" ? "selected" : ""}
                onClick={() => setPermission("full")}
              >
                {t.full}
              </button>
              <button
                className={permission === "yolo" ? "selected" : ""}
                onClick={() => setPermission("yolo")}
              >
                {t.yolo}
              </button>
            </div>
          </section>
          {/* ─ Model Management Section ─ */}
          <section className="settings-card provider-card full-width">
            <div className="provider-card-head">
              <div>
                <h3>{t.models}</h3>
                <p>
                  {snapshot?.providers.length
                    ? `${snapshot.providers.length} ${language === "zh-CN" ? "个模型连接" : "connections"}`
                    : t.noModelsBody}
                </p>
              </div>
              <button className="primary-button" onClick={onProvider}>
                ＋ {t.addModel}
              </button>
            </div>
            {snapshot?.providers && snapshot.providers.length > 0 && (
              <div className="provider-list">
                {snapshot.providers.map((p) => (
                  <div
                    key={p.id}
                    className={`provider-item ${p.id === activeProviderId ? "active" : ""}`}
                  >
                    <button
                      className="provider-select-area"
                      onClick={() => onSetActiveProvider(p.id)}
                      title={t.selectModel}
                    >
                      <span className="provider-radio">
                        {p.id === activeProviderId && (
                          <span className="provider-radio-dot" />
                        )}
                      </span>
                      <div className="provider-info">
                        <strong>{p.name}</strong>
                        <small>
                          {p.protocol} · {p.modelId}
                        </small>
                        <small className="provider-url">{p.baseUrl}</small>
                      </div>
                    </button>
                    <div className="provider-actions">
                      <span
                        className={`provider-status ${p.enabled ? "on" : "off"}`}
                      >
                        {p.enabled ? t.enabled : t.disabled}
                      </span>
                      <button
                        className="quiet-button"
                        onClick={() => onEditProvider(p)}
                      >
                        {t.editModel}
                      </button>
                      <button
                        className="quiet-button danger"
                        onClick={() => void onDeleteProvider(p.id)}
                      >
                        {t.deleteModel}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );

  /* ─ Skills view ─ */
  if (view === "skills")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">WORKSPACE</span>
          <h1>{t.skills}</h1>
          <p>
            {language === "zh-CN"
              ? "安装和管理 Skills。支持本地目录或固定 Git commit。"
              : "Install and manage Skills. Supports local directories or pinned Git commits."}
          </p>
        </div>
        <div className="automation-compose">
          <button className="primary-button" onClick={onShowSkillInstall}>
            ＋ {t.installSkill}
          </button>
          <button className="secondary-button" onClick={() => void onRefresh()}>
            {t.refresh}
          </button>
        </div>
        <div className="aux-list">
          {snapshot?.skills && snapshot.skills.length > 0 ? (
            snapshot.skills.map((skill) => (
              <div className="aux-item skill-item" key={skill.id}>
                <span className="aux-item-icon">✦</span>
                <div className="aux-item-body">
                  <strong>{skill.name}</strong>
                  <small>{skill.description || skill.path}</small>
                  <div className="skill-meta">
                    <span className={`tag ${skill.scope}`}>
                      {skill.scope === "global" ? t.global : t.project}
                    </span>
                    <span className={`tag ${skill.enabled ? "on" : "off"}`}>
                      {skill.enabled ? t.enabled : t.disabled}
                    </span>
                  </div>
                </div>
                <div className="aux-item-actions">
                  <button
                    className="quiet-button"
                    onClick={() => void onToggleSkill(skill.id, !skill.enabled)}
                  >
                    {skill.enabled ? t.disable : t.enable}
                  </button>
                  <button
                    className="quiet-button"
                    onClick={() => void onDiagnoseSkill(skill.id)}
                  >
                    {t.diagnose}
                  </button>
                  <button
                    className="quiet-button danger"
                    onClick={() => void onUninstallSkill(skill.id)}
                  >
                    {t.uninstallSkill}
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="empty-card">
              <span>✦</span>
              <p>{t.noSkills}</p>
            </div>
          )}
        </div>
      </div>
    );

  /* ─ MCP view ─ */
  if (view === "mcp")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">WORKSPACE</span>
          <h1>{t.mcp}</h1>
          <p>
            {language === "zh-CN"
              ? "管理 Model Context Protocol 服务。支持 stdio、Streamable HTTP 和 SSE。"
              : "Manage Model Context Protocol servers. Supports stdio, Streamable HTTP, and SSE."}
          </p>
        </div>
        <div className="automation-compose">
          <button className="primary-button" onClick={onShowMcpAdd}>
            ＋ {t.addMcp}
          </button>
          <button className="secondary-button" onClick={() => void onRefresh()}>
            {t.refresh}
          </button>
        </div>
        <div className="aux-list">
          {snapshot?.mcpServers && snapshot.mcpServers.length > 0 ? (
            snapshot.mcpServers.map((server) => (
              <div className="aux-item mcp-item" key={server.id}>
                <span className="aux-item-icon">⌘</span>
                <div className="aux-item-body">
                  <strong>{server.name}</strong>
                  <div className="mcp-meta">
                    <span className="tag">{server.transport}</span>
                    <span className={`tag ${server.connected ? "on" : "off"}`}>
                      {server.connected ? t.connected : t.disconnected}
                    </span>
                  </div>
                  <div className="mcp-stats">
                    <small>
                      {t.tools}: {server.tools}
                    </small>
                    <small>
                      {t.resources}: {server.resources}
                    </small>
                    <small>
                      {t.prompts}: {server.prompts}
                    </small>
                  </div>
                </div>
                <div className="aux-item-actions">
                  <button
                    className="quiet-button"
                    onClick={() => void onToggleMcp(server.id, !server.enabled)}
                  >
                    {server.enabled ? t.disable : t.enable}
                  </button>
                  <button
                    className="quiet-button danger"
                    onClick={() => void onRemoveMcp(server.id)}
                  >
                    {t.deleteModel}
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="empty-card">
              <span>⌘</span>
              <p>{t.noMcp}</p>
            </div>
          )}
        </div>
      </div>
    );

  /* ─ Generic views: automations, memory, plugins ─ */
  const title =
    view === "automations"
      ? t.automations
      : view === "plugins"
        ? t.plugins
        : t.memory;
  const items =
    view === "automations"
      ? snapshot?.schedules
      : view === "memory"
        ? snapshot?.memories
        : view === "plugins"
          ? snapshot?.plugins
          : [];
  async function createSchedule(): Promise<void> {
    if (!projectId || !scheduleInput.trim()) return;
    setScheduleBusy(true);
    try {
      await window.tsunami.request("createSchedule", {
        projectId,
        name: scheduleInput.trim().slice(0, 60),
        template: scheduleInput.trim(),
        intervalMs: 60 * 60 * 1000,
      });
      setScheduleInput("");
    } finally {
      setScheduleBusy(false);
    }
  }
  return (
    <div className="aux-view">
      <div className="aux-head">
        <span className="eyebrow">WORKSPACE</span>
        <h1>{title}</h1>
        <p>
          {view === "memory"
            ? t.memoryHint
            : view === "plugins"
              ? t.connectHint
              : t.connectHint}
        </p>
      </div>
      {view === "automations" && projectId && (
        <div className="automation-compose">
          <input
            value={scheduleInput}
            onChange={(event) => setScheduleInput(event.target.value)}
            placeholder={t.inputPlaceholder}
          />
          <button
            className="primary-button"
            disabled={scheduleBusy || !scheduleInput.trim()}
            onClick={() => void createSchedule()}
          >
            {t.schedule}
          </button>
        </div>
      )}
      {view === "plugins" && (
        <div className="automation-compose">
          <button
            className="primary-button"
            onClick={() => void onInstallPlugin()}
          >
            ＋ {t.installPlugin}
          </button>
        </div>
      )}
      <div className="aux-list">
        {items?.length ? (
          items.map((item) => (
            <div className="aux-item" key={(item as { id: string }).id}>
              <span className="aux-item-icon">◌</span>
              <div>
                <strong>
                  {(item as { name?: string; objective?: string; key?: string })
                    .name ??
                    (item as { objective?: string }).objective ??
                    (item as { key?: string }).key}
                </strong>
                <small>
                  {(
                    item as {
                      description?: string;
                      status?: string;
                      content?: string;
                    }
                  ).description ??
                    (item as { status?: string }).status ??
                    (item as { content?: string }).content}
                </small>
              </div>
              {view === "plugins" && (
                <button
                  className="secondary-button"
                  onClick={() =>
                    void onTogglePlugin(
                      String((item as { id: string }).id),
                      !(item as { enabled: boolean }).enabled,
                    )
                  }
                >
                  {(item as { enabled: boolean }).enabled
                    ? t.disable
                    : t.enable}
                </button>
              )}
            </div>
          ))
        ) : (
          <div className="empty-card">
            <span>◌</span>
            <p>
              {view === "plugins"
                ? t.installPlugin
                : view === "memory"
                  ? t.memoryHint
                  : t.connectHint}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── ProviderDialog (supports create + edit) ─── */
function ProviderDialog({
  t,
  existing,
  onClose,
  onSave,
  onOAuth,
}: {
  t: Copy;
  existing?: ProviderConfig;
  onClose: () => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
  onOAuth: () => Promise<void>;
}) {
  const [protocol, setProtocol] = useState<ProviderProtocol>(
    existing?.protocol ?? "openai-responses",
  );
  const [name, setName] = useState(existing?.name ?? "OpenAI");
  const [baseUrl, setBaseUrl] = useState(
    existing?.baseUrl ?? "https://api.openai.com/v1",
  );
  const [modelId, setModelId] = useState(existing?.modelId ?? "gpt-4.1-mini");
  const [apiKey, setApiKey] = useState("");
  const isEdit = Boolean(existing);
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">MODEL CONNECTION</span>
            <h2>{isEdit ? t.editModel : t.configure}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <label>
          {t.providerName}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t.protocol}
          <select
            value={protocol}
            onChange={(event) => {
              const value = event.target.value as ProviderProtocol;
              setProtocol(value);
              if (!isEdit) {
                setName(
                  value === "anthropic"
                    ? "Anthropic"
                    : value === "openai-chat"
                      ? "OpenAI Chat"
                      : value === "openai-codex"
                        ? "ChatGPT / Codex"
                        : "OpenAI Responses",
                );
                setBaseUrl(
                  value === "anthropic"
                    ? "https://api.anthropic.com"
                    : value === "openai-codex"
                      ? "https://chatgpt.com/backend-api"
                      : "https://api.openai.com/v1",
                );
              }
            }}
          >
            <option value="openai-responses">OpenAI Responses</option>
            <option value="openai-chat">OpenAI Chat Completions</option>
            <option value="anthropic">Anthropic Messages</option>
            <option value="openai-codex">ChatGPT / Codex OAuth</option>
          </select>
        </label>
        <label>
          {t.baseUrl}
          <input
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
          />
        </label>
        <label>
          {t.model}
          <input
            value={modelId}
            onChange={(event) => setModelId(event.target.value)}
          />
        </label>
        {protocol !== "openai-codex" && (
          <label>
            {t.apiKey}
            <input
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder="sk-…"
            />
          </label>
        )}
        {protocol === "openai-codex" && (
          <button
            className="secondary-button oauth-button"
            type="button"
            onClick={() => void onOAuth()}
          >
            {t.chatgptLogin}
          </button>
        )}
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            onClick={() =>
              void onSave({
                id: existing?.id ?? `provider-${Date.now()}`,
                name,
                protocol,
                baseUrl,
                modelId,
                apiKey: apiKey || undefined,
                tools: true,
                images: true,
                reasoning: protocol !== "openai-chat",
                parallelTools: true,
              })
            }
          >
            {t.save}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── GoalDialog ─── */
function GoalDialog({
  t,
  onClose,
  onSave,
  input,
  setInput,
}: {
  t: Copy;
  onClose: () => void;
  onSave: () => Promise<void>;
  input: string;
  setInput: (value: string) => void;
}) {
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">GOAL</span>
            <h2>{t.createGoal}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={t.goalPlaceholder}
          rows={5}
        />
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            onClick={() => void onSave()}
            disabled={!input.trim()}
          >
            {t.createGoal}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── SkillInstallDialog ─── */
function SkillInstallDialog({
  t,
  onClose,
  onInstall,
}: {
  t: Copy;
  onClose: () => void;
  onInstall: (data: { source: string; scope: string }) => Promise<void>;
}) {
  const [source, setSource] = useState("");
  const [scope, setScope] = useState<"global" | "project">("project");
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">SKILL</span>
            <h2>{t.installSkill}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <label>
          {t.skillPath}
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="C:\\skills\\my-skill  or  https://github.com/…@commit"
          />
        </label>
        <label>
          {t.skillScope}
          <div className="choice-row" style={{ marginTop: 4 }}>
            <button
              className={scope === "project" ? "selected" : ""}
              onClick={() => setScope("project")}
            >
              {t.project}
            </button>
            <button
              className={scope === "global" ? "selected" : ""}
              onClick={() => setScope("global")}
            >
              {t.global}
            </button>
          </div>
        </label>
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={!source.trim()}
            onClick={() => void onInstall({ source: source.trim(), scope })}
          >
            {t.installSkill}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── McpAddDialog ─── */
function McpAddDialog({
  t,
  onClose,
  onAdd,
}: {
  t: Copy;
  onClose: () => void;
  onAdd: (data: {
    name: string;
    transport: string;
    command: string;
  }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<
    "stdio" | "streamable-http" | "sse"
  >("stdio");
  const [command, setCommand] = useState("");
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">MCP SERVER</span>
            <h2>{t.addMcp}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <label>
          {t.mcpName}
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-server"
          />
        </label>
        <label>
          {t.mcpTransport}
          <select
            value={transport}
            onChange={(e) =>
              setTransport(
                e.target.value as "stdio" | "streamable-http" | "sse",
              )
            }
          >
            <option value="stdio">stdio</option>
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE</option>
          </select>
        </label>
        <label>
          {t.mcpCommand}
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={
              transport === "stdio"
                ? "npx -y @modelcontextprotocol/server-filesystem …"
                : "http://localhost:8080/mcp"
            }
          />
        </label>
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={!name.trim() || !command.trim()}
            onClick={() =>
              void onAdd({
                name: name.trim(),
                transport,
                command: command.trim(),
              })
            }
          >
            {t.addMcp}
          </button>
        </div>
      </div>
    </div>
  );
}
