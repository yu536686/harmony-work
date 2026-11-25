import { ArrowRight, Compass, FileSpreadsheet, Globe2, Watch } from "lucide-react";

export interface AtelierStarter {
  id: string;
  tag: string;
  title: string;
  description: string;
  prompt: string;
  icon: typeof Compass;
}

export const ATELIER_STARTERS: readonly AtelierStarter[] = [
  {
    id: "research-pdf",
    tag: "深度调研 · PDF",
    title: "官方资料检索与报告交付",
    description: "联网核查权威来源，提炼结构化结论并直接生成可预览 PDF 成果。",
    prompt: "请联网核查以下主题的官方最新资料，保留可打开的权威来源链接，并整理成一份结构清晰、可直接预览的交付报告：",
    icon: Compass,
  },
  {
    id: "office-deliverable",
    tag: "办公成果 · OFFICE",
    title: "精修 Word / PPT / Excel 交付物",
    description: "创建或润色正式方案、汇报演示或数据表格，自动进入右侧成果审阅台。",
    prompt: "请帮我制作一份正式可交付的办公文档（Word / PPT / Excel），先明确大纲与关键数据，再生成成果文件：",
    icon: FileSpreadsheet,
  },
  {
    id: "watch-brief",
    tag: "腕表工坊 · INSIGHT",
    title: "表款参数核对与内容大纲",
    description: "对照官方参数、卖点与视觉调性，快速产出表款对比或种草内容脚本。",
    prompt: "请核对这款腕表的官方核心参数、机芯亮点与市场定位，并整理一份对比清单与内容创作大纲：",
    icon: Watch,
  },
  {
    id: "browser-workspace",
    tag: "活画布 · BROWSER",
    title: "网页直连采编与工作区批注",
    description: "在右侧原生浏览器打开目标站点或本地文件，边看边改、上下文不中断。",
    prompt: "请结合当前工作区与指定网页资料完成信息提炼与整理，并在右侧画布展示关键来源与成果：",
    icon: Globe2,
  },
];

export function mergeStarterPrompt(existing: string, starterPrompt: string): string {
  const trimmed = existing.trim();
  if (!trimmed) return starterPrompt;
  return `${existing}\n${starterPrompt}`;
}

interface AtelierLaunchpadProps {
  onSelectPrompt: (prompt: string) => void;
  disabled?: boolean;
}

export default function AtelierLaunchpad({ onSelectPrompt, disabled = false }: AtelierLaunchpadProps) {
  return (
    <section className="atelier-launchpad" aria-label="快捷工作流启动台">
      {ATELIER_STARTERS.map((starter) => {
        const Icon = starter.icon;
        return (
          <button
            key={starter.id}
            type="button"
            className="atelier-launch-card portal-lit"
            disabled={disabled}
            onClick={() => onSelectPrompt(starter.prompt)}
          >
            <span className="atelier-launch-icon" aria-hidden="true">
              <Icon size={17} strokeWidth={1.8} />
            </span>
            <span className="atelier-launch-body">
              <span className="atelier-launch-tag">{starter.tag}</span>
              <span className="atelier-launch-title">{starter.title}</span>
              <span className="atelier-launch-desc">{starter.description}</span>
            </span>
            <ArrowRight size={15} className="atelier-launch-arrow" aria-hidden="true" />
          </button>
        );
      })}
    </section>
  );
}
