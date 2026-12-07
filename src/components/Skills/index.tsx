import { useEffect, useState, useCallback } from "react";
import { listen } from "@tauri-apps/api/event";
import { useDispatch, useSelector } from "react-redux";
import { useTranslation } from "react-i18next";
import { CircleAlert, Monitor, Package, RotateCw, Sparkles, WandSparkles } from "lucide-react";
import { RootState, skillsActions, sessionsActions } from "../../store";
import {
  skillsApi,
  clawHubApi,
  harmonyMarketApi,
  claudePluginsApi,
  openaiSkillsApi,
  builtinToolsApi,
  sessionsApi,
  skillEvolutionApi,
  parseSkillConfig,
  openPath,
  ScannedSkillCatalogItem,
  ClawHubSkill,
  ClaudePluginListItem,
  ClaudePluginDetail,
  OpenAISkillListItem,
  OpenAISkillDetail,
  SkillCompatibilityCheck,
  CuratorStatus,
  SkillRevision,
} from "../../services/tauri";
import ConfirmDialog from "../ConfirmDialog";
import type { SkillRuntimeVerification, SyncSkillsResult } from "../../services/tauri";
import i18n from "../../i18n";
import { buildSkillAdaptationPrompt, type SkillAdaptationTarget } from "../../utils/skillAdaptation";
import { canInvokeSkill, type SkillLifecycle } from "./skillLifecycle";

interface SkillsProps {
  onNavigateTab?: (tab: "chat") => void;
  embedded?: boolean;
}

type SkillWorkbenchView = "installed" | "discover" | "diagnostics";
type DiscoverySource = "local" | "harmony" | "hub" | "official" | "openai";

function concreteMarketVersion(value: string | null | undefined) {
  const version = value?.trim();
  return version && version.toLowerCase() !== "latest" ? version : undefined;
}

const installedActionStyle = { fontSize: 11, padding: "3px 8px" };

const SOURCE_BADGE: Record<string, { label: string; color: string }> = {
  builtin:   { label: "builtin",   color: "var(--text-muted)" },
  installed: { label: "installed", color: "#28a745" },
  workspace: { label: "workspace", color: "#ffc107" },
  registry:  { label: "registry",  color: "var(--accent)" },
  "harmony-market": { label: "Harmony", color: "var(--accent)" },
};
const IS_MACOS = navigator.userAgent.includes("Macintosh");

export default function Skills({ onNavigateTab, embedded = false }: SkillsProps = {}) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const { skills } = useSelector((s: RootState) => s.skills);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Installation state
  const [installUrl, setInstallUrl] = useState("");
  const [installing, setInstalling] = useState(false);
  const [compatCheck, setCompatCheck] = useState<SkillCompatibilityCheck | null>(null);
  const [compatChecking, setCompatChecking] = useState(false);

  // Catalog (detailed skill info from file system)
  const [catalog, setCatalog] = useState<ScannedSkillCatalogItem[]>([]);

  const [uninstallTarget, setUninstallTarget] = useState<{ id: string; name: string } | null>(null);
  const [installedAction, setInstalledAction] = useState<{ id: string; kind: "uninstall" | "initialize" | "check" } | null>(null);
  const [marketUpdates, setMarketUpdates] = useState<Record<string, { slug: string; current: string | null; version: string } | undefined>>({});

  // Sync from disk
  const [syncing, setSyncing] = useState(false);

  const [workbenchView, setWorkbenchView] = useState<SkillWorkbenchView>("installed");
  const [discoverySource, setDiscoverySource] = useState<DiscoverySource>("local");
  const [runtimeVerifications, setRuntimeVerifications] = useState<Record<string, SkillRuntimeVerification>>({});

  // Discovery sources
  const [hubQuery, setHubQuery] = useState("");
  const [hubResults, setHubResults] = useState<ClawHubSkill[]>([]);
  const [hubSearching, setHubSearching] = useState(false);
  const [hubError, setHubError] = useState<string | null>(null);
  const [hubInstalling, setHubInstalling] = useState<string | null>(null);
  const [harmonyQuery, setHarmonyQuery] = useState("");
  const [harmonyResults, setHarmonyResults] = useState<ClawHubSkill[]>([]);
  const [harmonySearching, setHarmonySearching] = useState(false);
  const [harmonyError, setHarmonyError] = useState<string | null>(null);
  const [harmonyInstalling, setHarmonyInstalling] = useState<string | null>(null);
  const [harmonyProgress, setHarmonyProgress] = useState<{ slug: string; phase: string; percent: number } | null>(null);

  // Anthropic official plugins
  const [officialQuery, setOfficialQuery] = useState("");
  const [officialPlugins, setOfficialPlugins] = useState<ClaudePluginListItem[]>([]);
  const [officialSearching, setOfficialSearching] = useState(false);
  const [officialError, setOfficialError] = useState<string | null>(null);
  const [officialDetail, setOfficialDetail] = useState<ClaudePluginDetail | null>(null);
  const [officialDetailLoading, setOfficialDetailLoading] = useState(false);
  const [officialInstalling, setOfficialInstalling] = useState<string | null>(null);

  // OpenAI curated skills
  const [openaiQuery, setOpenaiQuery] = useState("");
  const [openaiSkills, setOpenaiSkills] = useState<OpenAISkillListItem[]>([]);
  const [openaiSearching, setOpenaiSearching] = useState(false);
  const [openaiError, setOpenaiError] = useState<string | null>(null);
  const [openaiDetail, setOpenaiDetail] = useState<OpenAISkillDetail | null>(null);
  const [openaiDetailLoading, setOpenaiDetailLoading] = useState(false);
  const [openaiInstalling, setOpenaiInstalling] = useState<string | null>(null);
  const [adaptBusy, setAdaptBusy] = useState<string | null>(null);

  // Skill evolution
  const [curatorStatus, setCuratorStatus] = useState<CuratorStatus | null>(null);
  const [curatorRunning, setCuratorRunning] = useState(false);
  const [revisions, setRevisions] = useState<SkillRevision[]>([]);
  const [evolutionBusy, setEvolutionBusy] = useState<string | null>(null);

  const loadSkills = useCallback(() => {
    skillsApi.list().then(({ skills }) => {
      dispatch(skillsActions.setSkills(skills));
    }).catch((e) => setError(t("skills.failedLoad", { error: String(e) })));

    skillsApi.catalog().then(setCatalog).catch((e) => {
      setCatalog([]);
      setError(t("skills.failedLoad", { error: String(e) }));
    });
  }, [dispatch, t]);

  const loadEvolution = useCallback(() => {
    skillEvolutionApi.curatorStatus().then(setCuratorStatus).catch(() => {});
    skillEvolutionApi.listRevisions({ limit: 20 }).then((r) => setRevisions(r.revisions)).catch(() => {});
  }, []);

  useEffect(() => {
    loadSkills();
    loadEvolution();
  }, [loadSkills, loadEvolution]);

  useEffect(() => {
    const unlisten = listen("skills_changed", () => {
      loadSkills();
      loadEvolution();
    });
    return () => { unlisten.then((fn) => fn()).catch(() => {}); };
  }, [loadSkills, loadEvolution]);

  useEffect(() => {
    const unlisten = listen<{ slug: string; phase: string; percent: number }>(
      "harmony_skill_install_progress",
      (event) => setHarmonyProgress(event.payload),
    );
    return () => { unlisten.then((fn) => fn()).catch(() => {}); };
  }, []);

  const handleSyncFromDisk = useCallback(async () => {
    setSyncing(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const result: SyncSkillsResult = await skillsApi.syncFromDisk();
      if (result.synced > 0) {
        setSuccessMsg(t("skills.syncSuccess", { synced: result.synced, already: result.already_registered }));
      } else {
        setSuccessMsg(t("skills.syncNone"));
      }
      if (result.errors.length > 0) {
        setError(result.errors.join("; "));
      }
      loadSkills();
    } catch (e) {
      setError(t("skills.syncFailed", { error: String(e) }));
    } finally {
      setSyncing(false);
    }
  }, [t, loadSkills]);

  const handleToggle = async (id: string, enabled: boolean) => {
    try {
      await skillsApi.toggle(id, enabled);
      dispatch(skillsActions.toggleSkill({ id, enabled }));
      if (enabled) {
        const verification = await skillsApi.verifyRuntime(id);
        setRuntimeVerifications((current) => ({ ...current, [id]: verification }));
      }
    } catch (e) {
      setError(t("skills.failedToggle", { error: String(e) }));
    }
  };

  const handleCheckCompat = useCallback(async (src: string) => {
    if (!src.trim()) { setCompatCheck(null); return; }
    setCompatChecking(true);
    setCompatCheck(null);
    try {
      const result = await skillsApi.checkCompat(src.trim());
      setCompatCheck(result);
    } catch {
      setCompatCheck(null);
    } finally {
      setCompatChecking(false);
    }
  }, []);

  const refreshInstalledLifecycle = useCallback(async (name: string) => {
    await skillsApi.syncFromDisk();
    const { skills: syncedSkills } = await skillsApi.list();
    dispatch(skillsActions.setSkills(syncedSkills));
    const installed = syncedSkills.find((skill) => skill.name.toLowerCase() === name.toLowerCase());
    if (!installed) throw new Error(`安装后未在磁盘同步中找到技能：${name}`);
    if (!installed.enabled) {
      await skillsApi.toggle(installed.id, true);
      dispatch(skillsActions.toggleSkill({ id: installed.id, enabled: true }));
    }
    const verification = await skillsApi.verifyRuntime(installed.id);
    setRuntimeVerifications((current) => ({ ...current, [installed.id]: verification }));
    return verification;
  }, [dispatch]);

  const verifyRuntime = useCallback(async (id: string) => {
    const verification = await skillsApi.verifyRuntime(id);
    setRuntimeVerifications((current) => ({ ...current, [id]: verification }));
    return verification;
  }, []);

  const handleInstall = async () => {
    const src = installUrl.trim();
    if (!src) return;
    setInstalling(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const compatibility = await skillsApi.checkCompat(src);
      setCompatCheck(compatibility);
      if (!compatibility.compatible) {
        throw new Error(compatibility.issues.join("; "));
      }
      const skill = await skillsApi.install(src);
      await refreshInstalledLifecycle(skill.name);
      setSuccessMsg(t("skills.installSuccess", { name: skill.name }));
      setInstallUrl("");
      setCompatCheck(null);
    } catch (e) {
      setError(t("skills.installFailed", { error: String(e) }));
    } finally {
      setInstalling(false);
    }
  };

  const clearRuntimeVerification = (id: string) => {
    setRuntimeVerifications((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const doUninstall = async () => {
    if (!uninstallTarget || installedAction || harmonyInstalling) return;
    const { id, name } = uninstallTarget;
    setInstalledAction({ id, kind: "uninstall" });
    setError(null);
    setSuccessMsg(null);
    try {
      await skillsApi.uninstall(name, id);
      setSuccessMsg(t("skills.uninstallSuccess", { name }));
    } catch (e) {
      setError(t("skills.uninstallFailed", { error: String(e) }));
    } finally {
      clearRuntimeVerification(id);
      setMarketUpdates((current) => ({ ...current, [id]: undefined }));
      loadSkills();
      setInstalledAction(null);
      setUninstallTarget(null);
    }
  };

  const initializeInstalled = async (id: string, name: string) => {
    if (installedAction || harmonyInstalling) return;
    setInstalledAction({ id, kind: "initialize" });
    setError(null);
    setSuccessMsg(null);
    try {
      await skillsApi.initialize(id);
      clearRuntimeVerification(id);
      loadSkills();
      setSuccessMsg(t("skills.initializeSuccess", { name }));
    } catch (e) {
      setError(t("skills.initializeFailed", { error: String(e) }));
    } finally {
      setInstalledAction(null);
    }
  };

  const checkMarketUpdate = async (entry: ScannedSkillCatalogItem) => {
    const { skill_id: id, market_id: slug, market_version: current } = entry;
    if (!slug || installedAction || harmonyInstalling) return;
    setInstalledAction({ id, kind: "check" });
    setMarketUpdates((previous) => ({ ...previous, [id]: undefined }));
    setError(null);
    setSuccessMsg(null);
    try {
      const { items } = await harmonyMarketApi.lookup(slug);
      const version = items.length === 1 && items[0].slug === slug
        ? concreteMarketVersion(items[0].version)
        : undefined;
      if (!version) throw new Error(t("skills.marketVersionUnavailable"));
      if (concreteMarketVersion(current) === version) {
        setSuccessMsg(t("skills.marketUpToDate", { name: entry.name }));
      } else {
        setMarketUpdates((previous) => ({ ...previous, [id]: { slug, current, version } }));
      }
    } catch (e) {
      setError(t("skills.marketCheckFailed", { error: String(e) }));
    } finally {
      setInstalledAction(null);
    }
  };

  const handleHubSearch = useCallback(async () => {
    const q = hubQuery.trim();
    setHubSearching(true);
    setHubError(null);
    try {
      const result = await clawHubApi.search(q, 20);
      if (result.items.length === 0) {
        setHubError(t("skills.hubNoResults"));
        setHubResults([]);
        return;
      }
      // Show results immediately, then enrich with compat info in background
      setHubResults(result.items);

      // Fire-and-forget: pre-check compatibility for each skill that has a skill_url
      result.items.forEach(async (skill, idx) => {
        if (!skill.skill_url) return;
        try {
          const compat = await skillsApi.checkCompat(skill.skill_url);
          setHubResults((prev) => {
            const next = [...prev];
            if (next[idx]?.slug === skill.slug) {
              next[idx] = {
                ...next[idx],
                platform: compat.issues.some((i) => i.includes("平台")) ? ["linux/macos"] : next[idx].platform,
                compatible: compat.compatible,
                compat_issues: compat.issues,
              };
            }
            return next;
          });
        } catch {
          // compat check failed silently — don't block the UI
        }
      });
    } catch (e) {
      setHubError(t("skills.hubSearchFailed", { error: String(e) }));
    } finally {
      setHubSearching(false);
    }
  }, [hubQuery, t]);

  const handleHarmonySearch = useCallback(async () => {
    const q = harmonyQuery.trim();
    setHarmonySearching(true);
    setHarmonyError(null);
    try {
      const result = await harmonyMarketApi.search(q, 50);
      setHarmonyResults(result.items);
      if (result.items.length === 0) {
        setHarmonyError(t("skills.harmonyNoResults"));
      }
    } catch (e) {
      setHarmonyError(t("skills.harmonySearchFailed", { error: String(e) }));
    } finally {
      setHarmonySearching(false);
    }
  }, [harmonyQuery, t]);

  useEffect(() => {
    if (workbenchView === "discover" && discoverySource === "harmony" && harmonyResults.length === 0 && !harmonySearching) {
      handleHarmonySearch();
    }
  }, [workbenchView, discoverySource, harmonyResults.length, harmonySearching, handleHarmonySearch]);

  const handleOfficialSearch = useCallback(async () => {
    setOfficialSearching(true);
    setOfficialError(null);
    setOfficialDetail(null);
    try {
      const result = await claudePluginsApi.list(officialQuery.trim(), 50);
      setOfficialPlugins(result.items);
      if (result.items.length === 0) {
        setOfficialError(t("skills.officialNoResults"));
      }
    } catch (e) {
      setOfficialError(t("skills.officialSearchFailed", { error: String(e) }));
    } finally {
      setOfficialSearching(false);
    }
  }, [officialQuery, t]);

  useEffect(() => {
    if (workbenchView === "discover" && discoverySource === "official" && officialPlugins.length === 0 && !officialSearching) {
      handleOfficialSearch();
    }
  }, [workbenchView, discoverySource, officialPlugins.length, officialSearching, handleOfficialSearch]);

  const handleOpenaiSearch = useCallback(async () => {
    setOpenaiSearching(true);
    setOpenaiError(null);
    setOpenaiDetail(null);
    try {
      const result = await openaiSkillsApi.list(openaiQuery.trim(), 80);
      setOpenaiSkills(result.items);
      if (result.items.length === 0) {
        setOpenaiError(t("skills.openaiNoResults"));
      }
    } catch (e) {
      setOpenaiError(t("skills.openaiSearchFailed", { error: String(e) }));
    } finally {
      setOpenaiSearching(false);
    }
  }, [openaiQuery, t]);

  useEffect(() => {
    if (workbenchView === "discover" && discoverySource === "openai" && openaiSkills.length === 0 && !openaiSearching) {
      handleOpenaiSearch();
    }
  }, [workbenchView, discoverySource, openaiSkills.length, openaiSearching, handleOpenaiSearch]);

  const handleOpenaiSelect = async (skill: OpenAISkillListItem) => {
    setOpenaiDetailLoading(true);
    setOpenaiError(null);
    try {
      const detail = await openaiSkillsApi.detail(skill.id);
      setOpenaiDetail(detail);
    } catch (e) {
      setOpenaiError(t("skills.openaiDetailFailed", { error: String(e) }));
    } finally {
      setOpenaiDetailLoading(false);
    }
  };

  const handleOpenaiInstall = async (skillId: string) => {
    setOpenaiInstalling(skillId);
    setError(null);
    setSuccessMsg(null);
    try {
      const result = await openaiSkillsApi.install([skillId]);
      await Promise.all(result.installed.map((skill) => refreshInstalledLifecycle(skill.name)));
      loadSkills();
      const names = result.installed.map((s) => s.name).join(", ");
      if (names) {
        setSuccessMsg(t("skills.openaiInstallSuccess", { names, count: result.installed.length }));
      }
      if (result.errors.length > 0) {
        setError(t("skills.openaiInstallPartial", { errors: result.errors.join("; ") }));
      }
    } catch (e) {
      setError(t("skills.installFailed", { error: String(e) }));
    } finally {
      setOpenaiInstalling(null);
    }
  };

  const handleOfficialSelect = async (plugin: ClaudePluginListItem) => {
    setOfficialDetailLoading(true);
    setOfficialError(null);
    try {
      const detail = await claudePluginsApi.detail(plugin.id);
      setOfficialDetail(detail);
    } catch (e) {
      setOfficialError(t("skills.officialDetailFailed", { error: String(e) }));
    } finally {
      setOfficialDetailLoading(false);
    }
  };

  const startAdaptationSession = useCallback(
    async (target: SkillAdaptationTarget, sessionTitle: string) => {
      setAdaptBusy(sessionTitle);
      setError(null);
      try {
        const tools = await builtinToolsApi.list();
        const lang = (i18n.language === "en" ? "en" : "zh") as "zh" | "en";
        const prompt = buildSkillAdaptationPrompt(target, tools, lang);
        const session = await sessionsApi.create(sessionTitle);
        dispatch(sessionsActions.addSession(session));
        dispatch(
          sessionsActions.openMainChatView({
            filter: "chat",
            sessionId: session.id,
            composerDraft: prompt,
            autoSend: true,
          }),
        );
        onNavigateTab?.("chat");
      } catch (e) {
        setError(t("skills.adaptSessionFailed", { error: String(e) }));
      } finally {
        setAdaptBusy(null);
      }
    },
    [dispatch, onNavigateTab, t],
  );

  const handleOfficialAdapt = useCallback(() => {
    if (!officialDetail || officialDetail.skills.length === 0) return;
    void startAdaptationSession(
      {
        market: "anthropic-official",
        bundleName: officialDetail.plugin.name,
        bundleDescription: officialDetail.plugin.description,
        skillNames: officialDetail.skills.map((s) => s.name),
        sourcePath: officialDetail.plugin.source_path,
        sourceTag: "claude-plugins-official",
      },
      t("skills.adaptSessionTitle", { name: officialDetail.plugin.name }),
    );
  }, [officialDetail, startAdaptationSession, t]);

  const handleOpenaiAdapt = useCallback(() => {
    if (!openaiDetail) return;
    void startAdaptationSession(
      {
        market: "openai-curated",
        bundleName: openaiDetail.skill.name,
        bundleDescription: openaiDetail.skill.description,
        skillNames: [openaiDetail.skill.name],
        sourcePath: `skills/.curated/${openaiDetail.skill.dir_name}`,
        sourceTag: "openai-curated",
      },
      t("skills.adaptSessionTitle", { name: openaiDetail.skill.name }),
    );
  }, [openaiDetail, startAdaptationSession, t]);

  const handleOfficialInstall = async (pluginId: string, skillDirs?: string[]) => {
    setOfficialInstalling(pluginId);
    setError(null);
    setSuccessMsg(null);
    try {
      const result = await claudePluginsApi.install(pluginId, skillDirs);
      await Promise.all(result.installed.map((skill) => refreshInstalledLifecycle(skill.name)));
      loadSkills();
      const names = result.installed.map((s) => s.name).join(", ");
      if (names) {
        setSuccessMsg(t("skills.officialInstallSuccess", { names, count: result.installed.length }));
      }
      if (result.errors.length > 0) {
        setError(t("skills.officialInstallPartial", { errors: result.errors.join("; ") }));
      }
      if (officialDetail?.plugin.id === pluginId) {
        await handleOfficialSelect(officialDetail.plugin);
      }
    } catch (e) {
      setError(t("skills.installFailed", { error: String(e) }));
    } finally {
      setOfficialInstalling(null);
    }
  };

  const handleHubInstall = async (skill: ClawHubSkill) => {
    // Block install if we already know it's incompatible
    if (skill.compatible === false) {
      setError(t("skills.installFailed", { error: skill.compat_issues.join("; ") }));
      return;
    }
    setHubInstalling(skill.slug);
    setError(null);
    setSuccessMsg(null);
    try {
      const version = skill.version?.trim();
      const installed = await clawHubApi.install(
        skill.slug,
        version && version !== "latest" ? version : undefined,
      );
      await refreshInstalledLifecycle(installed.name);
      loadSkills();
      setSuccessMsg(t("skills.installSuccess", { name: installed.name }));
    } catch (e) {
      setError(t("skills.installFailed", { error: String(e) }));
    } finally {
      setHubInstalling(null);
    }
  };

  const handleHarmonyInstall = async (
    slug: string,
    update?: { skillId: string; expectedVersion: string },
  ) => {
    if (harmonyInstalling || installedAction) return;
    setHarmonyInstalling(slug);
    setHarmonyProgress({ slug, phase: "downloading", percent: 0 });
    setError(null);
    setSuccessMsg(null);
    try {
      const installed = await harmonyMarketApi.install(slug, update);
      if (update) clearRuntimeVerification(update.skillId);
      loadSkills();
      setSuccessMsg(t(update ? "skills.marketUpdateSuccess" : "skills.installSuccess", { name: installed.name }));
    } catch (e) {
      setError(t(update ? "skills.marketUpdateFailed" : "skills.installFailed", { error: String(e) }));
    } finally {
      if (update) setMarketUpdates((current) => ({ ...current, [update.skillId]: undefined }));
      setHarmonyInstalling(null);
      setHarmonyProgress(null);
    }
  };

  const catalogByName = Object.fromEntries(catalog.map((c) => [c.name.toLowerCase(), c]));
  const catalogById = Object.fromEntries(catalog.map((c) => [c.skill_id, c]));
  const skillSource = (skill: { config: string; id: string }) => {
    const meta = parseSkillConfig(skill.config);
    const catalogSource = catalogById[skill.id]?.source;
    return meta.source || meta.lifecycle || catalogSource || "installed";
  };
  const visibleSkills = skills.filter((skill) => {
    const meta = parseSkillConfig(skill.config);
    return meta.lifecycle !== "builtin" && meta.source !== "builtin" && catalogById[skill.id]?.source !== "builtin";
  });

  const installedSkills = visibleSkills.filter((s) => {
    const m = parseSkillConfig(s.config);
    return !m.lifecycle || m.lifecycle === "installed";
  });
  const draftSkills = visibleSkills.filter((s) => parseSkillConfig(s.config).lifecycle === "draft");
  const learnedSkills = visibleSkills.filter((s) => parseSkillConfig(s.config).lifecycle === "learned");

  const handlePromote = async (skillId: string, name: string) => {
    setEvolutionBusy(skillId);
    try {
      await skillEvolutionApi.promote(skillId);
      setSuccessMsg(t("skills.promoteSuccess", { name }));
      loadSkills();
      loadEvolution();
    } catch (e) {
      setError(t("skills.evolutionFailed", { error: String(e) }));
    } finally {
      setEvolutionBusy(null);
    }
  };

  const handleDiscard = async (skillId: string, name: string) => {
    setEvolutionBusy(skillId);
    try {
      await skillEvolutionApi.discard(skillId);
      setSuccessMsg(t("skills.discardSuccess", { name }));
      loadSkills();
      loadEvolution();
    } catch (e) {
      setError(t("skills.evolutionFailed", { error: String(e) }));
    } finally {
      setEvolutionBusy(null);
    }
  };

  const handleLockToggle = async (skillId: string, locked: boolean) => {
    setEvolutionBusy(skillId);
    try {
      if (locked) await skillEvolutionApi.unlock(skillId);
      else await skillEvolutionApi.lock(skillId);
      loadSkills();
    } catch (e) {
      setError(t("skills.evolutionFailed", { error: String(e) }));
    } finally {
      setEvolutionBusy(null);
    }
  };

  const handlePinToggle = async (skillId: string, pinned: boolean) => {
    setEvolutionBusy(skillId);
    try {
      if (pinned) await skillEvolutionApi.unpin(skillId);
      else await skillEvolutionApi.pin(skillId);
      loadSkills();
    } catch (e) {
      setError(t("skills.evolutionFailed", { error: String(e) }));
    } finally {
      setEvolutionBusy(null);
    }
  };

  const handleCuratorRun = async (dryRun: boolean) => {
    setCuratorRunning(true);
    try {
      const msg = await skillEvolutionApi.curatorRun(dryRun);
      setSuccessMsg(msg);
      loadEvolution();
      loadSkills();
    } catch (e) {
      setError(t("skills.evolutionFailed", { error: String(e) }));
    } finally {
      setCuratorRunning(false);
    }
  };

  return (
    <div className={`page skills-page ${embedded ? "skills-page--embedded" : ""}`}>
      {!embedded && (
        <div className="page-header">
          <h1 className="page-title">{IS_MACOS ? <Sparkles size={19} strokeWidth={1.8} aria-hidden="true" /> : "⚡"} {t("skills.title")}</h1>
          <div className="page-header-actions">
            <span className="badge badge-info">
              {t("skills.enabledCount", { enabled: visibleSkills.filter((s) => s.enabled).length, total: visibleSkills.length })}
            </span>
            <button
              type="button"
              className="btn-header"
              onClick={handleSyncFromDisk}
              disabled={syncing}
              title={t("skills.syncBtn")}
            >
              {syncing ? t("skills.syncing") : IS_MACOS ? <><RotateCw size={14} strokeWidth={1.8} aria-hidden="true" /> {t("skills.syncBtn")}</> : `↻ ${t("skills.syncBtn")}`}
            </button>
          </div>
        </div>
      )}

      <div className="page-body">
        {embedded && (
          <div className="market-embedded-actions">
            <span className="badge badge-info">
              {t("skills.enabledCount", { enabled: visibleSkills.filter((s) => s.enabled).length, total: visibleSkills.length })}
            </span>
            <button
              type="button"
              className="btn-header"
              onClick={handleSyncFromDisk}
              disabled={syncing}
              title={t("skills.syncBtn")}
            >
              {syncing ? t("skills.syncing") : `↻ ${t("skills.syncBtn")}`}
            </button>
          </div>
        )}
        {error && (
          <div style={{ padding: "8px 14px", background: "rgba(220,53,69,0.15)", borderLeft: "3px solid #dc3545", color: "#ff6b6b", fontSize: "0.85rem", marginBottom: 12, display: "flex", justifyContent: "space-between" }}>
            <span>{error}</span>
            <button onClick={() => setError(null)} style={{ background: "none", border: "none", color: "#ff6b6b", cursor: "pointer" }}>✕</button>
          </div>
        )}
        {successMsg && (
          <div style={{ padding: "8px 14px", background: "rgba(40,167,69,0.12)", borderLeft: "3px solid #28a745", color: "#28a745", fontSize: "0.85rem", marginBottom: 12, display: "flex", justifyContent: "space-between" }}>
            <span>{successMsg}</span>
            <button onClick={() => setSuccessMsg(null)} style={{ background: "none", border: "none", color: "#28a745", cursor: "pointer" }}>✕</button>
          </div>
        )}

        <ConfirmDialog
          open={!!uninstallTarget}
          title={t("skills.uninstallConfirmTitle")}
          message={t("skills.uninstallConfirm", { name: uninstallTarget?.name ?? "" })}
          confirmLabel={t("skills.uninstallBtn")}
          cancelLabel={t("common.cancel")}
          loading={installedAction?.kind === "uninstall"}
          onConfirm={doUninstall}
          onCancel={() => installedAction?.kind !== "uninstall" && setUninstallTarget(null)}
        />

        {/* Lifecycle workbench */}
        <div style={{ display: "flex", gap: 4, marginBottom: 20, borderBottom: "1px solid var(--border)", paddingBottom: 0 }}>
          {(["installed", "discover", "diagnostics"] as const).map((view) => (
            <button
              key={view}
              onClick={() => setWorkbenchView(view)}
              style={{
                padding: "6px 16px",
                background: "none",
                border: "none",
                borderBottom: workbenchView === view ? "2px solid var(--accent)" : "2px solid transparent",
                color: workbenchView === view ? "var(--accent)" : "var(--text-secondary)",
                cursor: "pointer",
                fontWeight: workbenchView === view ? 600 : 400,
                fontSize: 13,
                marginBottom: -1,
              }}
            >
              {view === "installed" ? "已安装" : view === "discover" ? "发现技能" : "诊断与调用"}
            </button>
          ))}
        </div>

        {workbenchView === "discover" && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 16 }}>
            {(["local", "hub", "harmony", "official", "openai"] as const).map((source) => (
              <button
                type="button"
                key={source}
                className="btn btn-secondary"
                onClick={() => setDiscoverySource(source)}
                style={{
                  fontSize: 12,
                  borderColor: discoverySource === source ? "var(--accent)" : undefined,
                  color: discoverySource === source ? "var(--accent)" : undefined,
                }}
              >
                {source === "local"
                  ? "本地路径 / 直链"
                  : source === "hub"
                    ? "ClawHub"
                    : source === "harmony"
                      ? "Harmony 市场"
                      : source === "official"
                        ? "Anthropic 官方插件"
                        : "OpenAI curated skills"}
              </button>
            ))}
          </div>
        )}

        {(workbenchView === "installed" || (workbenchView === "discover" && discoverySource === "local")) && (
          <>
            {workbenchView === "discover" && discoverySource === "local" && (
            /* Local path/direct-link discovery source */
            <div style={{ marginBottom: 24, padding: "14px 16px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
              <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: 8, fontSize: 14 }}>
                ⬇ {t("skills.installTitle")}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={installUrl}
                  onChange={(e) => { setInstallUrl(e.target.value); setCompatCheck(null); }}
                  placeholder={t("skills.installPlaceholder")}
                  onKeyDown={(e) => e.key === "Enter" && handleInstall()}
                  disabled={installing}
                />
                <button
                  className="btn btn-secondary"
                  onClick={() => handleCheckCompat(installUrl)}
                  disabled={compatChecking || installing || !installUrl.trim()}
                  style={{ flexShrink: 0 }}
                  title={t("skills.checkCompatTitle")}
                >
                  {compatChecking ? "…" : t("skills.checkCompatBtn")}
                </button>
                <button
                  className="btn btn-primary"
                  onClick={handleInstall}
                  disabled={installing || !installUrl.trim() || compatCheck?.compatible === false}
                  style={{ flexShrink: 0 }}
                >
                  {installing ? t("skills.installing") : t("skills.installBtn")}
                </button>
              </div>
              {/* Compatibility check result */}
              {compatCheck && (
                <div style={{
                  marginTop: 8, padding: "8px 12px", borderRadius: 6, fontSize: 12,
                  background: compatCheck.compatible ? "rgba(40,167,69,0.1)" : "rgba(220,53,69,0.1)",
                  border: `1px solid ${compatCheck.compatible ? "#28a745" : "#dc3545"}`,
                  color: compatCheck.compatible ? "#28a745" : "#ff6b6b",
                }}>
                  {compatCheck.compatible
                    ? `✓ ${t("skills.compatOk")}`
                    : `✗ ${t("skills.compatFail")}`}
                  {compatCheck.issues.map((issue, i) => (
                    <div key={i} style={{ marginTop: 4, color: "#ff6b6b" }}>• {issue}</div>
                  ))}
                  {compatCheck.warnings.map((w, i) => (
                    <div key={i} style={{ marginTop: 4, color: "#ffc107" }}>⚠ {w}</div>
                  ))}
                </div>
              )}
              <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                {t("skills.installHint")}
              </p>
            </div>
            )}

            {workbenchView === "installed" && (
            <>
            <p style={{ color: "var(--text-secondary)", marginBottom: 16, fontSize: 13 }}>
              {t("skills.description")}
            </p>

            {installedSkills.length === 0 ? (
              <div className="empty-state" style={{ padding: "28px 16px" }}>
                <div className="empty-state-title">{t("skills.emptyTitle")}</div>
                <div className="empty-state-desc">{t("skills.emptyDesc")}</div>
              </div>
            ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 12 }}>
              {installedSkills.map((skill) => {
                const catalogEntry = catalogById[skill.id];
                const source = skillSource(skill);
                const badge = SOURCE_BADGE[source] ?? SOURCE_BADGE.installed;
                const canManage = catalogEntry?.manageable === true;
                const busy = !!installedAction || !!harmonyInstalling;
                const action = installedAction?.id === skill.id ? installedAction.kind : undefined;
                const slug = catalogEntry?.market_id;
                const checked = marketUpdates[skill.id];
                const updateVersion = checked && checked.slug === slug && checked.current === catalogEntry?.market_version
                  ? checked.version : undefined;
                const progress = slug && harmonyProgress?.slug === slug ? harmonyProgress : null;

                return (
                  <div key={skill.id} className="card skill-card" style={{ opacity: skill.enabled ? 1 : 0.6 }}>
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                          <span style={{ fontSize: 20 }}>{IS_MACOS ? <Package size={18} strokeWidth={1.8} aria-hidden="true" /> : skill.icon}</span>
                          <span style={{ fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{skill.name}</span>
                          <span style={{ fontSize: 10, padding: "1px 6px", borderRadius: 10, background: "var(--bg-tertiary)", color: badge.color, flexShrink: 0, border: `1px solid ${badge.color}` }}>
                            {badge.label}
                          </span>
                        </div>
                        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0 }}>{skill.description}</p>
                        {catalogEntry && (
                          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "5px 0 0" }}>
                            {t("skills.installedVersion", { version: catalogEntry.market_version || catalogEntry.version })}
                          </p>
                        )}
                        {catalogEntry && catalogEntry.tools.length > 0 && (
                          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "4px 0 0" }}>
                            {t("skills.toolsBadge", { tools: catalogEntry.tools.join(", ") })}
                          </p>
                        )}
                        {catalogEntry && catalogEntry.permissions.length > 0 && (
                          <p style={{ fontSize: 11, color: "#ffc107", margin: "2px 0 0" }}>
                            {IS_MACOS ? <CircleAlert size={12} strokeWidth={1.8} aria-hidden="true" /> : "⚠"} {t("skills.permissionsBadge", { perms: catalogEntry.permissions.join(", ") })}
                          </p>
                        )}
                        {catalogEntry && catalogEntry.platform.length > 0 && (
                          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "2px 0 0" }}>
                            {IS_MACOS ? <Monitor size={12} strokeWidth={1.8} aria-hidden="true" /> : "🖥"} {t("skills.platformBadge", { platform: catalogEntry.platform.join(", ") })}
                          </p>
                        )}
                        {catalogEntry && catalogEntry.dependencies.length > 0 && (
                          <p style={{ fontSize: 11, color: "var(--text-muted)", margin: "2px 0 0" }}>
                            {IS_MACOS ? <Package size={12} strokeWidth={1.8} aria-hidden="true" /> : "📦"} {t("skills.depsBadge", { deps: catalogEntry.dependencies.join(", ") })}
                          </p>
                        )}
                      </div>
                      <label className="toggle" style={{ flexShrink: 0 }}>
                        <input
                          type="checkbox"
                          checked={skill.enabled}
                          disabled={busy}
                          aria-label={skill.name}
                          onChange={(e) => handleToggle(skill.id, e.target.checked)}
                        />
                        <span className="toggle-slider" />
                      </label>
                    </div>
                    {canManage && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                        <button className="btn btn-secondary" style={installedActionStyle} disabled={busy}
                          onClick={() => void openPath(catalogEntry.path).catch((error) => setError(String(error)))}>
                          {t("skills.openSkillFolder")}
                        </button>
                        <button className="btn btn-secondary" style={installedActionStyle} disabled={busy}
                          title={t("skills.initializeTitle")}
                          onClick={() => void initializeInstalled(skill.id, skill.name)}>
                          {t(action === "initialize" ? "skills.initializing" : "skills.initializeBtn")}
                        </button>
                        {slug && (
                          <button className="btn btn-secondary" style={installedActionStyle} disabled={busy}
                            onClick={() => void checkMarketUpdate(catalogEntry)}>
                            {t(action === "check" ? "skills.marketChecking" : "skills.marketCheckBtn")}
                          </button>
                        )}
                        {slug && updateVersion && (
                          <button className="btn btn-primary" style={{ ...installedActionStyle, overflowWrap: "anywhere" }} disabled={busy}
                            onClick={() => void handleHarmonyInstall(slug, { skillId: skill.id, expectedVersion: updateVersion })}>
                            {t("skills.marketUpdateTo", { version: updateVersion })}
                          </button>
                        )}
                        <button className="btn btn-secondary" style={installedActionStyle} disabled={busy}
                          onClick={() => setUninstallTarget({ id: skill.id, name: skill.name })}>
                          {t("skills.uninstallBtn")}
                        </button>
                      </div>
                    )}
                    {progress && (
                      <progress
                        aria-label={t(progress.phase === "installing" ? "skills.installing" : "skills.downloading")}
                        value={progress.percent || undefined} max={100} style={{ width: "100%", marginTop: 8 }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            )}
            </>
            )}
          </>
        )}

        {workbenchView === "installed" && (
          <div>
            <div style={{ marginBottom: 20, padding: 14, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>{IS_MACOS ? <WandSparkles size={15} strokeWidth={1.8} aria-hidden="true" /> : "🧹"} {t("skills.curator")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 10 }}>
                {curatorStatus?.last_run_at
                  ? t("skills.curatorLastRun", { time: new Date(curatorStatus.last_run_at).toLocaleString() })
                  : t("skills.curatorNever")}
                {" · "}
                {t("skills.curatorDrafts", { count: curatorStatus?.draft_count ?? 0 })}
                {" · "}
                {t("skills.curatorLearned", { count: curatorStatus?.learned_count ?? 0 })}
                {" · "}
                {t("skills.curatorArchived", { count: curatorStatus?.archived_count ?? 0 })}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button className="btn btn-primary" disabled={curatorRunning} onClick={() => handleCuratorRun(false)}>
                  {curatorRunning ? t("common.loading") : t("skills.curatorRun")}
                </button>
                <button className="btn btn-secondary" disabled={curatorRunning} onClick={() => handleCuratorRun(true)}>
                  {t("skills.curatorDryRun")}
                </button>
                <button
                  className="btn btn-secondary"
                  onClick={async () => {
                    try {
                      await skillEvolutionApi.curatorRollback();
                      setSuccessMsg("Curator rollback OK");
                      loadSkills();
                      loadEvolution();
                    } catch (e) {
                      setError(t("skills.evolutionFailed", { error: String(e) }));
                    }
                  }}
                >
                  {t("skills.curatorRollback")}
                </button>
              </div>
            </div>

            {draftSkills.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <h3 style={{ fontSize: 14, marginBottom: 8 }}>{t("skills.draft")}</h3>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 10 }}>
                  {draftSkills.map((skill) => (
                    <div key={skill.id} className="card" style={{ padding: 12 }}>
                      <div style={{ fontWeight: 600 }}>{skill.name}</div>
                      <p style={{ fontSize: 12, color: "var(--text-secondary)" }}>{skill.description}</p>
                      <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                        <button className="btn btn-primary" style={{ fontSize: 12 }} disabled={evolutionBusy === skill.id} onClick={() => handlePromote(skill.id, skill.name)}>
                          {t("skills.promote")}
                        </button>
                        <button className="btn btn-secondary" style={{ fontSize: 12 }} disabled={evolutionBusy === skill.id} onClick={() => handleDiscard(skill.id, skill.name)}>
                          {t("skills.discard")}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ marginBottom: 20 }}>
              <h3 style={{ fontSize: 14, marginBottom: 8 }}>{t("skills.tabLocal")}</h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 10 }}>
                {installedSkills.map((skill) => {
                  const meta = parseSkillConfig(skill.config);
                  return (
                    <div key={skill.id} className="card" style={{ padding: 12 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontWeight: 600 }}>{skill.name}</span>
                        <span style={{ fontSize: 10, color: meta.locked ? "#dc3545" : "#28a745" }}>
                          {meta.locked ? `🔒 ${t("skills.locked")}` : `🔓 ${t("skills.unlocked")}`}
                        </span>
                      </div>
                      <button className="btn btn-secondary" style={{ fontSize: 12, marginTop: 8 }} disabled={evolutionBusy === skill.id} onClick={() => handleLockToggle(skill.id, !!meta.locked)}>
                        {meta.locked ? t("skills.unlockBtn") : t("skills.lockBtn")}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {learnedSkills.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <h3 style={{ fontSize: 14, marginBottom: 8 }}>{t("skills.learned")}</h3>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 10 }}>
                  {learnedSkills.map((skill) => {
                    const meta = parseSkillConfig(skill.config);
                    return (
                      <div key={skill.id} className="card" style={{ padding: 12 }}>
                        <div style={{ fontWeight: 600 }}>{skill.name}</div>
                        <button className="btn btn-secondary" style={{ fontSize: 12, marginTop: 8 }} disabled={evolutionBusy === skill.id} onClick={() => handlePinToggle(skill.id, !!meta.pinned)}>
                          {meta.pinned ? t("skills.unpinBtn") : t("skills.pinBtn")}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {revisions.length > 0 && (
              <div>
                <h3 style={{ fontSize: 14, marginBottom: 8 }}>{t("skills.revisionHistory")}</h3>
                <div style={{ border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden" }}>
                  {revisions.map((rev) => (
                    <div key={rev.id} style={{ padding: "8px 12px", borderBottom: "1px solid var(--border)", fontSize: 12 }}>
                      <strong>{rev.skill_id}</strong>
                      {rev.origin && <span style={{ marginLeft: 8, color: "var(--text-muted)" }}>{rev.origin}</span>}
                      {rev.diff_summary && <div style={{ color: "var(--text-secondary)", marginTop: 4 }}>{rev.diff_summary}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {workbenchView === "diagnostics" && (
          <div>
            <div style={{ marginBottom: 16, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                只有已安装、已启用、依赖就绪且运行时已验证的技能才会标记为可调用。
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={async () => {
                  try {
                    await Promise.all(installedSkills.map((skill) => verifyRuntime(skill.id)));
                  } catch (e) {
                    setError(`运行时验证失败：${String(e)}`);
                  }
                }}
              >
                验证全部
              </button>
            </div>
            {installedSkills.length === 0 ? (
              <div className="empty-state" style={{ padding: "28px 16px" }}>
                <div className="empty-state-title">没有已安装技能</div>
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 12 }}>
                {installedSkills.map((skill) => {
                  const runtime = runtimeVerifications[skill.id];
                  const lifecycle: SkillLifecycle = runtime
                    ? {
                      installed: runtime.installed,
                      enabled: runtime.enabled,
                      dependenciesReady: runtime.dependenciesReady,
                      runtimeState: runtime.runtimeState,
                      repairHint: runtime.repairHint,
                    }
                    : {
                      installed: true,
                      enabled: skill.enabled,
                      dependenciesReady: false,
                      runtimeState: "unverified",
                    };
                  const callable = canInvokeSkill(lifecycle);
                  const repairAction = !lifecycle.enabled ? "启用并验证" : "重新验证";
                  return (
                    <div key={skill.id} className="card skill-card" style={{ padding: 14 }}>
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>{skill.name}</div>
                          <div style={{ marginTop: 6, fontSize: 12, color: callable ? "#28a745" : "#ff6b6b" }}>
                            {callable ? "可调用" : "不可调用"}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ fontSize: 12, flexShrink: 0 }}
                          onClick={async () => {
                            try {
                              if (!lifecycle.enabled) await handleToggle(skill.id, true);
                              else await verifyRuntime(skill.id);
                            } catch (e) {
                              setError(`运行时验证失败：${String(e)}`);
                            }
                          }}
                        >
                          {repairAction}
                        </button>
                      </div>
                      <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 6, fontSize: 11, color: "var(--text-secondary)" }}>
                        <span>安装：{lifecycle.installed ? "已确认" : "缺失"}</span>
                        <span>启用：{lifecycle.enabled ? "已启用" : "未启用"}</span>
                        <span>依赖：{lifecycle.dependenciesReady ? "就绪" : "未就绪"}</span>
                        <span>运行时：{lifecycle.runtimeState === "ready" ? "已验证" : lifecycle.runtimeState === "unverified" ? "未验证" : "需修复"}</span>
                      </div>
                      {!callable && (
                        <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--text-secondary)" }}>
                          {lifecycle.repairHint || "尚未验证运行时；请执行验证。"}
                        </p>
                      )}
                      {runtime && runtime.missingDependencies.length > 0 && (
                        <p style={{ margin: "6px 0 0", fontSize: 11, color: "#ff6b6b" }}>
                          缺失：{runtime.missingDependencies.join("、")}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {workbenchView === "discover" && discoverySource === "official" && (
          <div>
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: 8, fontSize: 14 }}>
                🏛 {t("skills.officialSearch")}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={officialQuery}
                  onChange={(e) => setOfficialQuery(e.target.value)}
                  placeholder={t("skills.officialSearchPlaceholder")}
                  onKeyDown={(e) => e.key === "Enter" && handleOfficialSearch()}
                  disabled={officialSearching}
                />
                <button
                  className="btn btn-primary"
                  onClick={handleOfficialSearch}
                  disabled={officialSearching}
                  style={{ flexShrink: 0 }}
                >
                  {officialSearching ? t("common.loading") : t("common.search")}
                </button>
              </div>
              <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                {t("skills.officialHint")}
              </p>
            </div>

            {officialError && (
              <div style={{ padding: "8px 14px", background: "rgba(220,53,69,0.1)", borderLeft: "3px solid #dc3545", color: "#ff6b6b", fontSize: 12, marginBottom: 12 }}>
                {officialError}
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: officialDetail ? "1fr 1.2fr" : "1fr", gap: 16 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12, alignContent: "start" }}>
                {officialPlugins.length === 0 && !officialSearching && !officialError && (
                  <div className="empty-state" style={{ padding: "28px 16px", gridColumn: "1 / -1" }}>
                    <div className="empty-state-title">{t("skills.officialEmpty")}</div>
                    <div className="empty-state-desc">{t("skills.officialEmptyDesc")}</div>
                  </div>
                )}
                {officialPlugins.map((plugin) => (
                  <div
                    key={plugin.id}
                    className="card"
                    style={{
                      padding: 12,
                      cursor: "pointer",
                      border: officialDetail?.plugin.id === plugin.id ? "1px solid var(--accent)" : undefined,
                    }}
                    onClick={() => handleOfficialSelect(plugin)}
                  >
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>{plugin.name}</div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
                      {plugin.category || "plugin"} · {plugin.author}
                    </div>
                    <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
                      {plugin.description || t("skills.noDescription")}
                    </p>
                  </div>
                ))}
              </div>

              {officialDetail && (
                <div className="card" style={{ padding: 14, alignSelf: "start" }}>
                  {officialDetailLoading ? (
                    <div>{t("common.loading")}</div>
                  ) : (
                    <>
                      <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{officialDetail.plugin.name}</div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 8 }}>
                        {officialDetail.plugin.source_path}
                        {officialDetail.plugin.homepage && (
                          <> · <a href={officialDetail.plugin.homepage} target="_blank" rel="noreferrer">GitHub</a></>
                        )}
                      </div>
                      <p style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 12 }}>
                        {officialDetail.plugin.description}
                      </p>
                      {officialDetail.skills.length === 0 ? (
                        <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("skills.officialNoSkills")}</div>
                      ) : (
                        <>
                          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                            {t("skills.officialSkillsTitle", { count: officialDetail.skills.length })}
                          </div>
                          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                            {officialDetail.skills.map((skill) => (
                              <div key={skill.dir_name} style={{ padding: 8, border: "1px solid var(--border)", borderRadius: 6 }}>
                                <div style={{ fontWeight: 600, fontSize: 13 }}>
                                  {skill.name}
                                  {catalogByName[skill.name.toLowerCase()] && (
                                    <span style={{ marginLeft: 8, color: "var(--text-muted)", fontWeight: 400, fontSize: 11 }}>
                                      {catalogByName[skill.name.toLowerCase()].version === skill.version ? t("skills.installed") : t("skills.updateBtn")}
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: 11, color: "var(--text-muted)" }}>{skill.dir_name}</div>
                                <p style={{ fontSize: 12, margin: "4px 0 0", color: "var(--text-secondary)" }}>
                                  {skill.description || t("skills.noDescription")}
                                </p>
                              </div>
                            ))}
                          </div>
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                            <button
                              className="btn btn-primary"
                              disabled={officialInstalling === officialDetail.plugin.id || officialDetail.skills.every((skill) => catalogByName[skill.name.toLowerCase()]?.version === skill.version)}
                              onClick={() => handleOfficialInstall(officialDetail.plugin.id)}
                            >
                              {officialInstalling === officialDetail.plugin.id
                                ? t("skills.installing")
                                : officialDetail.skills.every((skill) => catalogByName[skill.name.toLowerCase()]?.version === skill.version)
                                  ? t("skills.installed")
                                  : t("skills.officialInstallAll", { count: officialDetail.skills.length })}
                            </button>
                            <button
                              className="btn btn-secondary"
                              disabled={adaptBusy !== null}
                              onClick={handleOfficialAdapt}
                              title={t("skills.adaptBtnHint")}
                            >
                              {adaptBusy ? t("common.loading") : t("skills.adaptBtn")}
                            </button>
                          </div>
                          {officialInstalling === officialDetail.plugin.id && <progress aria-label={t("skills.installing")} style={{ width: "100%", marginTop: 8 }} />}
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {workbenchView === "discover" && discoverySource === "openai" && (
          <div>
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: 8, fontSize: 14 }}>
                🤖 {t("skills.openaiSearch")}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={openaiQuery}
                  onChange={(e) => setOpenaiQuery(e.target.value)}
                  placeholder={t("skills.openaiSearchPlaceholder")}
                  onKeyDown={(e) => e.key === "Enter" && handleOpenaiSearch()}
                  disabled={openaiSearching}
                />
                <button
                  className="btn btn-primary"
                  onClick={handleOpenaiSearch}
                  disabled={openaiSearching}
                  style={{ flexShrink: 0 }}
                >
                  {openaiSearching ? t("common.loading") : t("common.search")}
                </button>
              </div>
              <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                {t("skills.openaiHint")}
              </p>
            </div>

            {openaiError && (
              <div style={{ padding: "8px 14px", background: "rgba(220,53,69,0.1)", borderLeft: "3px solid #dc3545", color: "#ff6b6b", fontSize: 12, marginBottom: 12 }}>
                {openaiError}
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: openaiDetail ? "1fr 1.2fr" : "1fr", gap: 16 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12, alignContent: "start" }}>
                {openaiSkills.length === 0 && !openaiSearching && !openaiError && (
                  <div className="empty-state" style={{ padding: "28px 16px", gridColumn: "1 / -1" }}>
                    <div className="empty-state-title">{t("skills.openaiEmpty")}</div>
                    <div className="empty-state-desc">{t("skills.openaiEmptyDesc")}</div>
                  </div>
                )}
                {openaiSkills.map((skill) => (
                  <div
                    key={skill.id}
                    className="card"
                    style={{
                      padding: 12,
                      cursor: "pointer",
                      border: openaiDetail?.skill.id === skill.id ? "1px solid var(--accent)" : undefined,
                    }}
                    onClick={() => handleOpenaiSelect(skill)}
                  >
                    <div style={{ fontWeight: 600, marginBottom: 4 }}>{skill.name}</div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 6 }}>
                      {skill.dir_name}
                    </div>
                    <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
                      {skill.description || t("skills.noDescription")}
                    </p>
                  </div>
                ))}
              </div>

              {openaiDetail && (
                <div className="card" style={{ padding: 14, alignSelf: "start" }}>
                  {openaiDetailLoading ? (
                    <div>{t("common.loading")}</div>
                  ) : (
                    <>
                      <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>{openaiDetail.skill.name}</div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 8 }}>
                        skills/.curated/{openaiDetail.skill.dir_name}
                        {" · "}
                        <a
                          href={`https://github.com/openai/skills/tree/main/skills/.curated/${openaiDetail.skill.dir_name}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          GitHub
                        </a>
                      </div>
                      <p style={{ fontSize: 12, color: "var(--text-secondary)", marginBottom: 12 }}>
                        {openaiDetail.skill.description || t("skills.noDescription")}
                      </p>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                          className="btn btn-primary"
                          disabled={openaiInstalling === openaiDetail.skill.id || catalogByName[openaiDetail.skill.name.toLowerCase()]?.version === openaiDetail.preview.version}
                          onClick={() => handleOpenaiInstall(openaiDetail.skill.id)}
                        >
                          {openaiInstalling === openaiDetail.skill.id
                            ? t("skills.installing")
                            : catalogByName[openaiDetail.skill.name.toLowerCase()]?.version === openaiDetail.preview.version
                              ? t("skills.installed")
                              : catalogByName[openaiDetail.skill.name.toLowerCase()]
                                ? t("skills.updateBtn")
                                : t("skills.installBtn")}
                        </button>
                        <button
                          className="btn btn-secondary"
                          disabled={adaptBusy !== null}
                          onClick={handleOpenaiAdapt}
                          title={t("skills.adaptBtnHint")}
                        >
                          {adaptBusy ? t("common.loading") : t("skills.adaptBtn")}
                        </button>
                      </div>
                      {openaiInstalling === openaiDetail.skill.id && <progress aria-label={t("skills.installing")} style={{ width: "100%", marginTop: 8 }} />}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {workbenchView === "discover" && discoverySource === "harmony" && (
          <div>
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: 8, fontSize: 14 }}>
                Harmony {t("skills.harmonySearch")}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={harmonyQuery}
                  onChange={(e) => setHarmonyQuery(e.target.value)}
                  placeholder={t("skills.harmonySearchPlaceholder")}
                  onKeyDown={(e) => e.key === "Enter" && handleHarmonySearch()}
                  disabled={harmonySearching}
                />
                <button
                  className="btn btn-primary"
                  onClick={handleHarmonySearch}
                  disabled={harmonySearching}
                  style={{ flexShrink: 0 }}
                >
                  {harmonySearching ? t("common.loading") : t("common.search")}
                </button>
              </div>
              <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                {t("skills.harmonyHint")}
              </p>
            </div>

            {harmonyError && (
              <div style={{ padding: "8px 14px", background: "rgba(220,53,69,0.1)", borderLeft: "3px solid #dc3545", color: "#ff6b6b", fontSize: 12, marginBottom: 12 }}>
                {harmonyError}
              </div>
            )}

            {harmonyResults.length === 0 && !harmonySearching && !harmonyError && (
              <div className="empty-state" style={{ padding: "28px 16px" }}>
                <div className="empty-state-title">{t("skills.harmonyEmpty")}</div>
                <div className="empty-state-desc">{t("skills.harmonyEmptyDesc")}</div>
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 12 }}>
              {harmonyResults.map((skill) => {
                const isInstalling = harmonyInstalling === skill.slug;
                const installed = catalog.find((item) => item.market_id === skill.slug);
                const version = concreteMarketVersion(skill.version);
                const upToDate = !!installed && !!version && concreteMarketVersion(installed.market_version) === version;
                const progress = harmonyProgress?.slug === skill.slug ? harmonyProgress : null;
                return (
                  <div key={skill.slug} className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                          <span style={{ fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {skill.name}
                          </span>
                          {skill.version && (
                            <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>
                              {/^\d/.test(skill.version) ? `v${skill.version}` : skill.version}
                            </span>
                          )}
                        </div>
                        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
                          {skill.description || t("skills.noDescription")}
                        </p>
                      </div>
                      <button
                        className="btn btn-primary"
                        onClick={() => void handleHarmonyInstall(skill.slug, installed && version
                          ? { skillId: installed.skill_id, expectedVersion: version } : undefined)}
                        disabled={!!harmonyInstalling || !!installedAction || upToDate || (!!installed && !version)}
                        style={{ flexShrink: 0, fontSize: 12, padding: "4px 12px" }}
                      >
                        {isInstalling ? t("skills.installing") : upToDate ? t("skills.installed") : installed ? t("skills.updateBtn") : t("skills.installBtn")}
                      </button>
                    </div>
                    {progress && (
                      <div role="status" aria-label={progress.phase === "installing" ? t("skills.installing") : t("skills.downloading")}>
                        <div style={{ fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 }}>
                          {progress.phase === "installing" ? t("skills.installing") : t("skills.downloading")} {progress.percent > 0 ? `${progress.percent}%` : ""}
                        </div>
                        <progress value={progress.percent || undefined} max={100} style={{ width: "100%", height: 7, accentColor: "var(--accent)" }} />
                      </div>
                    )}
                    <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 11, color: "var(--text-muted)" }}>
                      <span>{skill.author}</span>
                      {skill.tags.slice(0, 4).map((tag) => (
                        <span key={tag} style={{ padding: "1px 6px", background: "var(--bg-tertiary)", borderRadius: 10, border: "1px solid var(--border)" }}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {workbenchView === "discover" && discoverySource === "hub" && (
          <div>
            {/* ClawHub search */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontWeight: 600, color: "var(--text-primary)", marginBottom: 8, fontSize: 14 }}>
                🔍 {t("skills.hubSearch")}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={hubQuery}
                  onChange={(e) => setHubQuery(e.target.value)}
                  placeholder={t("skills.hubSearchPlaceholder")}
                  onKeyDown={(e) => e.key === "Enter" && handleHubSearch()}
                  disabled={hubSearching}
                />
                <button
                  className="btn btn-primary"
                  onClick={handleHubSearch}
                  disabled={hubSearching}
                  style={{ flexShrink: 0 }}
                >
                  {hubSearching ? t("common.loading") : t("common.search")}
                </button>
              </div>
              <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
                {t("skills.hubHint")}
              </p>
            </div>

            {hubError && (
              <div style={{ padding: "8px 14px", background: "rgba(220,53,69,0.1)", borderLeft: "3px solid #dc3545", color: "#ff6b6b", fontSize: 12, marginBottom: 12 }}>
                {hubError}
              </div>
            )}

            {hubResults.length === 0 && !hubSearching && !hubError && (
              <div className="empty-state" style={{ padding: "28px 16px" }}>
                <div className="empty-state-title">{t("skills.hubEmpty")}</div>
                <div className="empty-state-desc">{t("skills.hubEmptyDesc")}</div>
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 12 }}>
              {hubResults.map((skill) => {
                const isInstalling = hubInstalling === skill.slug;
                const incompatible = skill.compatible === false;
                const installed = catalogByName[skill.name.toLowerCase()];
                const upToDate = !!installed && skill.version !== "latest" && installed.version === skill.version;
                return (
                  <div
                    key={skill.slug}
                    className="card"
                    style={{
                      display: "flex", flexDirection: "column", gap: 8,
                      opacity: incompatible ? 0.75 : 1,
                      border: incompatible ? "1px solid rgba(220,53,69,0.4)" : undefined,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                          <span style={{ fontWeight: 600, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {skill.name}
                          </span>
                          {skill.version && (
                            <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>
                              {/^\d/.test(skill.version) ? `v${skill.version}` : skill.version}
                            </span>
                          )}
                          {/* Compat badge — shown once check completes */}
                          {skill.compatible === true && (
                            <span style={{ fontSize: 10, color: "#28a745", background: "rgba(40,167,69,0.12)", padding: "1px 6px", borderRadius: 8, flexShrink: 0 }}>
                              ✓ {t("skills.compatOk")}
                            </span>
                          )}
                          {incompatible && (
                            <span style={{ fontSize: 10, color: "#ff6b6b", background: "rgba(220,53,69,0.12)", padding: "1px 6px", borderRadius: 8, flexShrink: 0 }}>
                              ✗ {t("skills.compatFail")}
                            </span>
                          )}
                          {skill.compatible === null && skill.skill_url && (
                            <span style={{ fontSize: 10, color: "var(--text-muted)", flexShrink: 0 }}>…</span>
                          )}
                        </div>
                        <p style={{ fontSize: 12, color: "var(--text-secondary)", margin: 0, lineHeight: 1.4 }}>
                          {skill.description || t("skills.noDescription")}
                        </p>
                        {/* Compat issues */}
                        {incompatible && skill.compat_issues.length > 0 && (
                          <div style={{ marginTop: 4, fontSize: 11, color: "#ff6b6b" }}>
                            {skill.compat_issues.map((issue, i) => (
                              <div key={i}>⚠ {issue}</div>
                            ))}
                          </div>
                        )}
                        {/* Platform / deps badges */}
                        {(skill.platform.length > 0 || skill.dependencies.length > 0) && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                            {skill.platform.length > 0 && (
                              <span style={{ fontSize: 10, color: "var(--text-muted)", background: "var(--bg-tertiary)", padding: "1px 6px", borderRadius: 8, border: "1px solid var(--border)" }}>
                                🖥 {skill.platform.join("/")}
                              </span>
                            )}
                            {skill.dependencies.map((dep) => (
                              <span key={dep} style={{ fontSize: 10, color: "var(--text-muted)", background: "var(--bg-tertiary)", padding: "1px 6px", borderRadius: 8, border: "1px solid var(--border)" }}>
                                📦 {dep}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        className={`btn ${incompatible ? "btn-secondary" : "btn-primary"}`}
                        onClick={() => handleHubInstall(skill)}
                        disabled={isInstalling || incompatible || upToDate}
                        title={incompatible ? skill.compat_issues.join("; ") : undefined}
                        style={{ flexShrink: 0, fontSize: 12, padding: "4px 12px" }}
                      >
                        {isInstalling ? t("skills.installing") : incompatible ? t("skills.compatFail") : upToDate ? t("skills.installed") : installed ? t("skills.updateBtn") : t("skills.installBtn")}
                      </button>
                    </div>
                    {isInstalling && <progress aria-label={t("skills.installing")} style={{ width: "100%", height: 7 }} />}
                    <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 11, color: "var(--text-muted)" }}>
                      <span>👤 {skill.author}</span>
                      <span>⭐ {skill.stars}</span>
                      {skill.tags.slice(0, 3).map((tag) => (
                        <span key={tag} style={{ padding: "1px 6px", background: "var(--bg-tertiary)", borderRadius: 10, border: "1px solid var(--border)" }}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <style>{`
        .toggle { position: relative; display: inline-block; width: 40px; height: 22px; flex-shrink: 0; }
        .toggle input { opacity: 0; width: 0; height: 0; }
        .toggle-slider { position: absolute; cursor: pointer; inset: 0; background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 100px; transition: 0.2s; }
        .toggle-slider::before { content: ""; position: absolute; width: 16px; height: 16px; left: 2px; top: 2px; background: var(--text-muted); border-radius: 50%; transition: 0.2s; }
        .toggle input:checked + .toggle-slider { background: var(--accent-dim); border-color: var(--accent); }
        .toggle input:checked + .toggle-slider::before { transform: translateX(18px); background: var(--accent); }
      `}</style>
    </div>
  );
}
