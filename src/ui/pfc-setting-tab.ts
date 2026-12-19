import { App, PluginSettingTab, setIcon, type Plugin } from 'obsidian';
import {
  AI_REASONING_EFFORT_VALUES,
  clampDailyCapacity,
  clampSidebarWidth,
  DAILY_CAPACITY_MAX,
  DAILY_CAPACITY_MIN,
  DEFAULT_SCOPE_LABELS,
  DEFAULT_SCOPE_VALUES,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  isValidDayBoundary,
  type AiReasoningEffort,
  type PfcSettings,
} from '../core/settings';
import { RECENTLY_DELETED_RETENTION_DAYS } from '../core/trash';
import { importSourceLabel, parseImportText, planImportMerge, type ParsedImport } from '../core/data-import';
import { getTodayDate } from '../domain/sp-views';
import type { PfcSettingsHost } from '../core/settings-host';
import {
  describeHubConnection,
  formatPairCodeExpiry,
  type PairCodeResult,
} from '../core/hub-onboarding';

/**
 * 设置页（V010-06；V010-22 视觉精修 + 新设置项）：对齐 SP 分组卡片风格，
 * 使用原生 DOM + Obsidian 主题变量（不依赖 Setting 辅助类，不写死颜色）。
 *
 * 分组：任务文件 / 任务与视图行为 / 规划与日程 / 侧栏与外观 / 日终与专注 / 数据与隐私。
 * 任一字段变更自动保存并立即生效；提供“打开任务文件”“重新加载”“保存设置”按钮；
 * 显著提示首次使用前先备份 Vault。所有副作用经 PfcSettingsHost（不直接读写文件/不联网）。
 */

type Doc = Document;

const AI_REASONING_EFFORT_LABELS: Record<AiReasoningEffort, string> = {
  default: '默认（不传参数）',
  none: '关闭思考（none）',
  low: '低（low）',
  high: '高（high）',
  max: '最高（max）',
};
const AI_MODEL_CUSTOM_VALUE = '__custom__';

function make<K extends keyof HTMLElementTagNameMap>(
  doc: Doc,
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface TextFieldOptions {
  key: keyof PfcSettings;
  label: string;
  description: string;
  value: string;
  placeholder?: string;
  inputType?: 'text' | 'time' | 'number' | 'password';
}

interface SelectFieldOptions {
  key: keyof PfcSettings;
  label: string;
  description: string;
  value: string;
  options: { value: string; label: string }[];
}

interface CheckboxFieldOptions {
  key: keyof PfcSettings;
  label: string;
  description: string;
  checked: boolean;
}

interface SectionOptions {
  id: string;
  title: string;
  /** Obsidian Lucide 图标名（为空则不显示图标）。 */
  icon?: string;
  description?: string;
}

export class PfcSettingTab extends PluginSettingTab {
  private pendingDanger: 'clear-tasks' | 'reset-all' | 'reset-cloud' | null = null;
  private importOpen = false;
  private importText = '';
  private importFileName = '';
  private importBusy = false;
  private importError: string | null = null;
  private hubBusy: 'test' | 'pair' | null = null;
  private hubTest: { ok: boolean; text: string } | null = null;
  private hubPairCode: PairCodeResult | null = null;
  private hubPairError: string | null = null;
  private wereadBusy: 'test' | 'sync' | null = null;
  private wereadResult: { ok: boolean; text: string } | null = null;
  private aiModels: string[] = [];
  private aiModelsBusy = false;
  private aiModelsNotice: string | null = null;
  private aiModelsError: string | null = null;
  private aiTestBusy: Record<'fast' | 'smart', boolean> = { fast: false, smart: false };
  private aiTestResults: Record<'fast' | 'smart', { ok: boolean; text: string } | null> = { fast: null, smart: null };

  constructor(
    app: App,
    plugin: Plugin,
    private readonly host: PfcSettingsHost,
  ) {
    super(app, plugin);
  }

  override display(): void {
    const container = this.containerEl;
    const doc: Doc = container.ownerDocument ?? document;
    const settings = this.host.getSettings();
    container.replaceChildren();

    const root = make(doc, 'div', 'pfc-settings');
    root.setAttribute('data-role', 'settings');

    // ---- 页头 ----
    const header = make(doc, 'header', 'pfc-settings__header');
    const titleRow = make(doc, 'div', 'pfc-settings__title-row');
    const logo = make(doc, 'span', 'pfc-settings__logo', 'PFC');
    logo.setAttribute('aria-hidden', 'true');
    titleRow.appendChild(logo);
    const titleText = make(doc, 'div', 'pfc-settings__title-text');
    titleText.appendChild(make(doc, 'h2', 'pfc-settings__title', '外置前额叶（PFC）设置'));
    titleText.appendChild(
      make(
        doc,
        'p',
        'pfc-settings__subtitle',
        'Markdown-first：任务只写入 Vault 的 Markdown 文件；PFC Hub 与按需 AI 均为可选，默认关闭。',
      ),
    );
    titleRow.appendChild(titleText);
    header.appendChild(titleRow);
    root.appendChild(header);

    const backupNote = make(doc, 'div', 'pfc-settings__backup-note');
    backupNote.setAttribute('data-role', 'backup-note');
    const backupIcon = make(doc, 'span', 'pfc-settings__backup-icon');
    backupIcon.setAttribute('aria-hidden', 'true');
    setIcon(backupIcon, 'alert-triangle');
    backupNote.appendChild(backupIcon);
    backupNote.appendChild(
      make(
        doc,
        'span',
        'pfc-settings__backup-text',
        '首次使用或修改任务文件路径前，请先备份你的 Vault（整个笔记文件夹），避免误操作导致内容丢失。',
      ),
    );
    root.appendChild(backupNote);

    // ---- V010-26：SP 风格页签 + 搜索（先渲染外壳，分组构建完成后再套用过滤） ----
    const nav = this.renderSettingsNav(doc, root);
    root.appendChild(nav);

    const cards = make(doc, 'div', 'pfc-settings__cards');
    root.appendChild(cards);

    // ---- 任务文件 ----
    const fileSection = this.createSection(doc, {
      id: 'file',
      title: '任务文件',
      icon: 'file-text',
      description: '所有任务的唯一读写位置。',
    });
    fileSection.appendChild(
      this.createTextField(doc, {
        key: 'taskFilePath',
        label: '任务文件路径',
        description:
          'Vault 内相对路径，默认 PFC/Todo.md；嵌套目录会自动创建，修改后立即切换并加载或创建文件。任务只读写这一个文件。',
        value: settings.taskFilePath,
        placeholder: 'PFC/Todo.md',
      }),
    );
    fileSection.appendChild(
      this.createNoteRow(
        doc,
        '存储位置说明',
        '任务总表写入上面的任务文件（默认 PFC/Todo.md，Markdown 纯文本，可用任意编辑器打开）；同时按事项在 PFC/items/ 下为每个任务生成独立 Markdown 文件，在 PFC/projects/、PFC/tags/ 下为每个项目、标签生成独立 Markdown 文件，方便用户与 agent 直接阅读。项目/标签颜色、视图偏好、回收站（最近删除）等界面状态保存在插件数据文件 .obsidian/plugins/pfc-obsidian/data.json。',
        'task-path-hint',
      ),
    );

    const actionsRow = make(doc, 'div', 'pfc-setting-row pfc-setting-row--actions');
    const actionsInfo = make(doc, 'div', 'pfc-setting-row__info');
    actionsInfo.appendChild(make(doc, 'div', 'pfc-setting-label', '文件操作'));
    actionsInfo.appendChild(
      make(
        doc,
        'div',
        'pfc-setting-desc',
        '在编辑器中打开任务文件（不存在时创建），或强制重新从磁盘加载。',
      ),
    );
    const fileActions = make(doc, 'div', 'pfc-settings__button-row');
    const openBtn = make(doc, 'button', 'pfc-btn', '打开任务文件');
    openBtn.setAttribute('type', 'button');
    openBtn.setAttribute('data-action', 'open-task-file');
    const reloadBtn = make(doc, 'button', 'pfc-btn', '重新加载');
    reloadBtn.setAttribute('type', 'button');
    reloadBtn.setAttribute('data-action', 'reload-task-file');
    fileActions.appendChild(openBtn);
    fileActions.appendChild(reloadBtn);
    actionsRow.appendChild(actionsInfo);
    actionsRow.appendChild(fileActions);
    fileSection.appendChild(actionsRow);
    cards.appendChild(fileSection);

    // ---- 行程时间轴（PFC Hub） ----
    const hubSection = this.createSection(doc, {
      id: 'hub',
      title: '行程时间轴（PFC Hub）',
      icon: 'activity',
      description: '连接自托管的 PFC Hub 获取每日时间轴；归档写入 PFC/trace/YYYYMMDD.md，Hub 不可达时只读本地归档。',
    });
    hubSection.appendChild(
      this.createTextField(doc, {
        key: 'hubUrl',
        label: 'Hub 地址',
        description: '默认 http://127.0.0.1:8765；留空表示离线模式，仅查看本地 PFC/trace 归档。',
        value: settings.hubUrl,
        placeholder: 'http://127.0.0.1:8765',
      }),
    );
    hubSection.appendChild(
      this.createTextField(doc, {
        key: 'hubToken',
        label: '设备 Token',
        description: '由 pfcctl pair 或 Web 端 bootstrap 获取；仅保存在本机 data.json，不写入 Markdown 或 Vault。',
        value: settings.hubToken,
        placeholder: 'pfc_dev_… 或 pfc_admin_…',
        inputType: 'password',
      }),
    );
    hubSection.appendChild(
      this.createTextField(doc, {
        key: 'traceFolder',
        label: '时间轴归档目录',
        description: '默认 PFC/trace；每天一个 YYYYMMDD.md（如 PFC/trace/20261218.md），保留“用户备注”区不被自动归档覆盖。',
        value: settings.traceFolder,
        placeholder: 'PFC/trace',
      }),
    );
    hubSection.appendChild(
      this.createCheckboxField(doc, {
        key: 'hubAutoArchive',
        label: '自动归档到 Vault',
        description: '每次从 Hub 成功加载时间轴后写入/更新当天归档；受管区块哈希未变时不重写。',
        checked: settings.hubAutoArchive,
      }),
    );
    hubSection.appendChild(
      this.createCheckboxField(doc, {
        key: 'hubAutoSync',
        label: '自动同步提醒、计划摘要与画像',
        description: '任务、设置或 PFC/user 变化后推送 /reminders、/plan-context 与 /profile-context（画像只发送小节摘要，屏蔽长数字，不含备注、坐标或转写）；失败不影响本地写入。',
        checked: settings.hubAutoSync,
      }),
    );
    hubSection.appendChild(
      this.createNoteRow(
        doc,
        '第一次连接 Hub？',
        '只使用本地待办时不需要 Hub，可直接留空。想同步电脑/手机与时间轴：① 请部署者或 Agent 完成 Hub 初始化，把 Hub 地址和设备 Token 填到上面（也可运行 pfcctl install-plugin --vault <Vault路径> --hub-url <地址> --token <Token> 一步写入）；② 点「测试连接」确认显示设备名；③ 连接成功后点「生成配对码」，在 Windows 桌面程序或 Android App 输入 6 位码即可。',
        'hub-onboarding-steps',
      ),
    );
    const hubCheckRow = make(doc, 'div', 'pfc-setting-row pfc-setting-row--actions');
    hubCheckRow.setAttribute('data-role', 'hub-actions');
    const hubCheckInfo = make(doc, 'div', 'pfc-setting-row__info');
    hubCheckInfo.appendChild(make(doc, 'div', 'pfc-setting-label', '连接与配对'));
    hubCheckInfo.appendChild(
      make(
        doc,
        'div',
        'pfc-setting-desc',
        '先测试当前 Hub 地址与设备 Token 是否可用；连接成功后生成 6 位一次性配对码，供 Windows 电脑或 Android 手机配对（10 分钟内有效，只能使用一次）。',
      ),
    );
    const hubCheckButtons = make(doc, 'div', 'pfc-settings__button-row');
    const hubTestBtn = make(doc, 'button', 'pfc-btn', '测试连接');
    hubTestBtn.setAttribute('type', 'button');
    hubTestBtn.setAttribute('data-action', 'hub-test-connection');
    const hubPairBtn = make(doc, 'button', 'pfc-btn pfc-btn--accent', '生成配对码');
    hubPairBtn.setAttribute('type', 'button');
    hubPairBtn.setAttribute('data-action', 'hub-create-pair-code');
    hubCheckButtons.appendChild(hubTestBtn);
    hubCheckButtons.appendChild(hubPairBtn);
    hubCheckRow.appendChild(hubCheckInfo);
    hubCheckRow.appendChild(hubCheckButtons);
    hubSection.appendChild(hubCheckRow);
    const hubFeedback = make(doc, 'div', 'pfc-hub-feedback-wrap');
    hubFeedback.setAttribute('data-role', 'hub-feedback');
    hubSection.appendChild(hubFeedback);
    cards.appendChild(hubSection);

    // ---- 微信读书（可选，由 Hub 服务器保存 Key 并定时拉取） ----
    const wereadSection = this.createSection(doc, {
      id: 'weread',
      title: '微信读书（可选）',
      icon: 'book-open',
      description: '通过微信读书官方 Agent Gateway 拉取近 7 天每日阅读时长，写入行程时间轴的「阅读」事件；Hub 配置 Key 后每 60 分钟自动同步一次。API Key 只保存在 Hub 服务器且只进不出，不写入本机 Vault。',
    });
    const wereadRow = make(doc, 'div', 'pfc-setting-row pfc-setting-row--actions');
    const wereadInfo = make(doc, 'div', 'pfc-setting-row__info');
    wereadInfo.appendChild(make(doc, 'div', 'pfc-setting-label', '微信读书 API Key'));
    wereadInfo.appendChild(
      make(
        doc,
        'div',
        'pfc-setting-desc',
        '在微信读书 Skills 页面（weread.qq.com/r/weread-skills）获取以 wrk- 开头的 API Key。填写后点「保存并测试」；已保存过可留空直接测试或同步。',
      ),
    );
    const wereadControl = make(doc, 'div', 'pfc-setting-control pfc-weread-control');
    const wereadKeyInput = make(doc, 'input', 'pfc-setting-input pfc-weread-key');
    wereadKeyInput.type = 'password';
    wereadKeyInput.setAttribute('data-role', 'weread-api-key');
    wereadKeyInput.setAttribute('aria-label', '微信读书 API Key');
    wereadKeyInput.setAttribute('placeholder', 'wrk-…（只提交到 Hub）');
    wereadKeyInput.setAttribute('autocomplete', 'off');
    wereadKeyInput.setAttribute('spellcheck', 'false');
    wereadControl.appendChild(wereadKeyInput);
    const wereadActions = make(doc, 'div', 'pfc-settings__button-row pfc-weread-actions');
    const wereadTestBtn = make(doc, 'button', 'pfc-btn pfc-btn--accent', '保存并测试');
    wereadTestBtn.type = 'button';
    wereadTestBtn.setAttribute('data-action', 'weread-save-test');
    const wereadSyncBtn = make(doc, 'button', 'pfc-btn', '立即同步');
    wereadSyncBtn.type = 'button';
    wereadSyncBtn.setAttribute('data-action', 'weread-sync');
    wereadActions.appendChild(wereadTestBtn);
    wereadActions.appendChild(wereadSyncBtn);
    wereadControl.appendChild(wereadActions);
    wereadRow.appendChild(wereadInfo);
    wereadRow.appendChild(wereadControl);
    wereadSection.appendChild(wereadRow);
    const wereadFeedback = make(doc, 'div', 'pfc-hub-feedback-wrap');
    wereadFeedback.setAttribute('data-role', 'weread-feedback');
    wereadSection.appendChild(wereadFeedback);
    cards.appendChild(wereadSection);

    // ---- 按需 AI（可选，默认关闭） ----
    const aiSection = this.createSection(doc, {
      id: 'ai',
      title: '按需 AI（可选）',
      icon: 'sparkles',
      description: '默认关闭；仅在你点击生成时调用 OpenAI 兼容接口。时间轴 AI 发送脱敏摘要；「关于我」读取知识库时会发送所选笔记的正文摘要。两处都不发送备注、录音转写、附件或坐标；提案需手动接受才写入。',
    });
    aiSection.appendChild(
      this.createCheckboxField(doc, {
        key: 'aiEnabled',
        label: '启用按需 AI',
        description: '关闭时不影响任务、时间轴与 Hub 功能；设置页与时间轴均不会发起 AI 请求。',
        checked: settings.aiEnabled,
      }),
    );
    aiSection.appendChild(
      this.createTextField(doc, {
        key: 'aiBaseUrl',
        label: '接口地址',
        description: 'OpenAI 兼容 base URL（如 https://api.openai.com/v1 或 iOS/本地 Ollama 的 http://127.0.0.1:11434/v1）；可填完整 .../chat/completions。',
        value: settings.aiBaseUrl,
        placeholder: 'https://api.openai.com/v1',
      }),
    );
    aiSection.appendChild(
      this.createTextField(doc, {
        key: 'aiApiKey',
        label: 'API Key',
        description: '仅保存在本机 data.json；不写入 Markdown、不发给 Hub、不打印日志。本地 Ollama 可留空。',
        value: settings.aiApiKey,
        placeholder: 'sk-…（本地模型可留空）',
        inputType: 'password',
      }),
    );
    const modelFetchWrap = make(doc, 'div', 'pfc-ai-model-fetch');
    const modelFetchBtn = make(doc, 'button', 'pfc-btn', '获取模型列表');
    modelFetchBtn.setAttribute('type', 'button');
    modelFetchBtn.setAttribute('data-action', 'ai-fetch-models');
    const modelFetchStatus = make(doc, 'div', 'pfc-ai-models-status', '');
    modelFetchStatus.setAttribute('data-role', 'ai-models-status');
    modelFetchStatus.setAttribute('role', 'status');
    modelFetchWrap.appendChild(modelFetchBtn);
    modelFetchWrap.appendChild(modelFetchStatus);
    aiSection.appendChild(
      this.createRow(
        doc,
        '可用模型',
        '填好接口地址与 API Key 后点击获取（请求 GET /models），再在下方选择快速/智能模型；获取失败可选「自定义模型…」手动输入。',
        modelFetchWrap,
      ),
    );
    aiSection.appendChild(
      this.createModelSelectField(doc, {
        key: 'aiModelFast',
        label: '快速模型',
        description: '用于日简报与快速录入；每个模型可独立选择模型与推理强度。',
        value: settings.aiModelFast,
        placeholder: 'gpt-4o-mini',
        reasoningKey: 'aiReasoningEffortFast',
        reasoningValue: settings.aiReasoningEffortFast,
        testKind: 'fast',
      }),
    );
    aiSection.appendChild(
      this.createModelSelectField(doc, {
        key: 'aiModelSmart',
        label: '智能模型',
        description: '用于调整提案、周回顾与画像草案；每个模型可独立选择模型与推理强度。',
        value: settings.aiModelSmart,
        placeholder: 'gpt-4o',
        reasoningKey: 'aiReasoningEffortSmart',
        reasoningValue: settings.aiReasoningEffortSmart,
        testKind: 'smart',
      }),
    );
    aiSection.appendChild(
      this.createTextField(doc, {
        key: 'aiDailyBudget',
        label: '每日调用预算（次）',
        description: `仅统计真实模型请求，缓存命中不计；默认 20，范围 1–200。今日已用 ${settings.aiUsageDate === new Date().toLocaleDateString('sv-SE') ? settings.aiUsageCount : 0} 次，超限后回退确定性摘要。`,
        value: String(settings.aiDailyBudget),
        placeholder: '20',
        inputType: 'number',
      }),
    );
    aiSection.appendChild(
      this.createTextField(doc, {
        key: 'profileKnowledgeFolders',
        label: '画像读取范围（可选）',
        description: '「关于我」让 AI 读取知识库时只扫描这些文件夹（逗号或换行分隔，如 01-日记,03-阅读）；留空=整个知识库。始终排除 PFC 工作目录、模板、回收站、隐藏目录，以及 frontmatter 标注 pfc_ai: false 或 private: true 的笔记。',
        value: settings.profileKnowledgeFolders,
        placeholder: '留空=整个知识库',
      }),
    );
    aiSection.appendChild(
      this.createNoteRow(
        doc,
        '发送范围与安全',
        '发送前字段摘要：当天摘要、非录音时间轴条目（标题/时间/摘要）、未完成任务标题/项目/标签/日期；录音条目（含摘要/转写）、任务备注、附件、坐标、通知正文与 Token 永不发送。模型输出只作为提案，必须携带合法证据并通过字段校验；接受才写入 Vault，可撤销。',
        'ai-safety-hint',
      ),
    );
    cards.appendChild(aiSection);

    // ---- 任务与视图行为 ----
    const behaviorSection = this.createSection(doc, {
      id: 'behavior',
      title: '任务与视图行为',
      icon: 'list-checks',
      description: '新建任务的默认值、打开视图时的默认范围与交互确认。',
    });
    behaviorSection.appendChild(
      this.createTextField(doc, {
        key: 'defaultProject',
        label: '默认项目',
        description: '新任务默认归属的项目；留空表示无项目。',
        value: settings.defaultProject ?? '',
        placeholder: '无项目',
      }),
    );
    behaviorSection.appendChild(
      this.createSelectField(doc, {
        key: 'addToBottom',
        label: '添加到',
        description: 'Add Task bar 默认把新任务加到列表底部或顶部（在添加栏底部也可临时切换并记住）。',
        value: settings.addToBottom ? 'bottom' : 'top',
        options: [
          { value: 'bottom', label: '底部（默认）' },
          { value: 'top', label: '顶部' },
        ],
      }),
    );
    behaviorSection.appendChild(
      this.createSelectField(doc, {
        key: 'defaultScope',
        label: '默认视图',
        description: '打开插件面板时首先显示的范围；之后仍可在侧栏自由切换。',
        value: settings.defaultScope ?? 'today',
        options: DEFAULT_SCOPE_VALUES.map((v) => ({ value: v, label: DEFAULT_SCOPE_LABELS[v] })),
      }),
    );
    behaviorSection.appendChild(
      this.createCheckboxField(doc, {
        key: 'confirmDelete',
        label: '删除前确认',
        description: '开启后删除任务前弹出确认；关闭时直接删除，仍可在底部 Snackbar 撤销。',
        checked: settings.confirmDelete,
      }),
    );
    behaviorSection.appendChild(
      this.createTextField(doc, {
        key: 'dayBoundary',
        label: '日界线',
        description: '默认 04:00：凌晨 4 点前仍算前一天（影响“今天”分组）。',
        value: settings.dayBoundary,
        inputType: 'time',
      }),
    );
    cards.appendChild(behaviorSection);

    // ---- 规划与日程 ----
    const planSection = this.createSection(doc, {
      id: 'plan',
      title: '规划与日程',
      icon: 'calendar-days',
      description: '规划表容量与日历周起始日。',
    });
    planSection.appendChild(
      this.createTextField(doc, {
        key: 'dailyCapacityMinutes',
        label: '每日可用时长（分钟）',
        description: `规划表每列容量统计使用（${DAILY_CAPACITY_MIN}–${DAILY_CAPACITY_MAX}，默认 480 即 8 小时）。`,
        value: String(settings.dailyCapacityMinutes ?? 480),
        inputType: 'number',
      }),
    );
    planSection.appendChild(
      this.createSelectField(doc, {
        key: 'weekStartsOn',
        label: '每周起始日',
        description: '日程周视图与月视图的列顺序；规划表从今天起滚动显示，不受此项影响。',
        value: String(settings.weekStartsOn ?? 1),
        options: [
          { value: '1', label: '周一（推荐）' },
          { value: '0', label: '周日' },
        ],
      }),
    );
    planSection.appendChild(
      this.createCheckboxField(doc, {
        key: 'showLunarCalendar',
        label: '显示农历与节气',
        description: '在日程月视图、日视图和日期弹窗中显示农历日期、传统节日与二十四节气。',
        checked: settings.showLunarCalendar,
      }),
    );
    planSection.appendChild(
      this.createCheckboxField(doc, {
        key: 'showDailyRepeatInMonth',
        label: '月视图显示每日重复任务',
        description: '开启（默认）：日程月视图按重复规则显示每日重复任务的未来实例预览；关闭：月视图只显示任务本身，日/周视图不受影响。',
        checked: settings.showDailyRepeatInMonth !== false,
      }),
    );
    planSection.appendChild(
      this.createNoteRow(
        doc,
        '自定义视图',
        '视图（艾森豪威尔矩阵、看板与自定义视图）的布局和规则在侧栏「视图」分区管理：点击 + 创建视图，或点击视图右侧 ⋯ 编辑/复制/删除。矩阵四象限由标签 important / urgent 的规则驱动（对齐 Super Productivity）。',
      ),
    );
    cards.appendChild(planSection);

    // 设置页不提供侧栏与外观（布局自适应，无外观配置）
    // ---- 日终与专注 ----
    const daySection = this.createSection(doc, {
      id: 'day',
      title: '日终与专注',
      icon: 'sunset',
      description: '「完成一天」每日摘要页与任务计时。',
    });
    daySection.appendChild(
      this.createCheckboxField(doc, {
        key: 'finishDayArchiveDone',
        label: '完成一天时归档已完成任务',
        description: '开启（默认）：完成一天后把已完成任务移出活动列表，原文保留在任务 Markdown 中，可撤销；关闭：已完成任务继续留在原列表中。',
        checked: settings.finishDayArchiveDone,
      }),
    );
    daySection.appendChild(
      this.createNoteRow(
        doc,
        '计时与专注',
        '「完成一天」打开每日摘要页：回顾任务、评估今天、规划明天并归档已完成任务（可撤销）。任务计时使用正计时（顶部时钟 / 任务行播放按钮 / 专注模式），已用时写回任务 Markdown。',
      ),
    );
    daySection.appendChild(
      this.createTextField(doc, {
        key: 'worklogMinMinutes',
        label: '工作日志最小计入（分钟）',
        description: '计时停止会在当天追加一段工作日志（一天可多段）；低于该阈值的分段仍保留在日志里，但不计入已用时、统计和导出。默认 5 分钟。',
        value: String(settings.worklogMinMinutes),
        inputType: 'number',
        placeholder: '5',
      }),
    );
    cards.appendChild(daySection);

    // ---- 专注 / 番茄钟 / 休息 / 空闲 / 工作日志（对齐 SP Focus Mode / Take a Break / Idle） ----
    const focusSection = this.createSection(doc, {
      id: 'focus',
      title: '专注与番茄钟',
      icon: 'target',
      description: '专注模式支持正计时 Flowtime、番茄钟 Pomodoro、倒计时 Countdown，以及自动开始下一任务。',
    });
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'mode', '专注模式', '默认专注计时模式；也可在专注弹窗顶部临时切换。', 'select', settings.focus.mode, [
      { value: 'flowtime', label: '正计时 Flowtime' },
      { value: 'pomodoro', label: '番茄钟 Pomodoro' },
      { value: 'countdown', label: '倒计时 Countdown' },
    ]));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'workMinutes', '专注时长（分钟）', '番茄钟/休息建议使用的单轮专注分钟数。', 'number', settings.focus.workMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'shortBreakMinutes', '短休息（分钟）', '每个番茄钟后的短休息时长。', 'number', settings.focus.shortBreakMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'longBreakMinutes', '长休息（分钟）', '完成若干周期后的长休息时长。', 'number', settings.focus.longBreakMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'cyclesBeforeLongBreak', '长休息前周期数', '每完成多少个专注周期进入一次长休息。', 'number', settings.focus.cyclesBeforeLongBreak));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'countdownMinutes', '倒计时时长（分钟）', 'Countdown 模式的默认倒计时。', 'number', settings.focus.countdownMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'autoStartNext', '自动开始下一任务', '休息结束后自动开始下一项未完成任务（或在跳过后开始）。', 'checkbox', settings.focus.autoStartNext));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'soundEnabled', '提示音', '专注/休息结束时尝试播放提示音（取决于浏览器音频权限）。', 'checkbox', settings.focus.soundEnabled));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'soundVolume', '提示音音量（0–1）', '提示音相对音量，0 为静音。', 'number', settings.focus.soundVolume));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'notifyOnTimeout', '超时系统通知', '专注或休息结束时尝试发送系统通知。', 'checkbox', settings.focus.notifyOnTimeout));
    focusSection.appendChild(this.createNestedControl(doc, 'focus', 'fullscreenBlocker', '专注全屏遮罩', '专注模式使用全屏阻断遮罩，减少视觉干扰。', 'checkbox', settings.focus.fullscreenBlocker));
    focusSection.appendChild(this.createNestedControl(doc, 'breakReminder', 'enabled', '启用休息提醒', '达到最短连续专注时长后允许进入休息流程。', 'checkbox', settings.breakReminder.enabled));
    focusSection.appendChild(this.createNestedControl(doc, 'breakReminder', 'minWorkingMinutes', '最短工作时长（分钟）', '连续工作至少该时长后才提示休息。', 'number', settings.breakReminder.minWorkingMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'breakReminder', 'snoozeMinutes', '稍后提醒（分钟）', '休息提醒的稍后间隔。', 'number', settings.breakReminder.snoozeMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'breakReminder', 'fullscreenBlocker', '休息全屏遮罩', '休息阶段显示全屏阻断层。', 'checkbox', settings.breakReminder.fullscreenBlocker));
    focusSection.appendChild(this.createNestedControl(doc, 'idle', 'enabled', '空闲检测', '长时间无操作时提示保留/停止/丢弃计时。', 'checkbox', settings.idle.enabled));
    focusSection.appendChild(this.createNestedControl(doc, 'idle', 'minIdleMinutes', '空闲阈值（分钟）', '超过该分钟数无操作触发空闲提示。', 'number', settings.idle.minIdleMinutes));
    focusSection.appendChild(this.createNestedControl(doc, 'idle', 'onlyWhenTracking', '仅计时中检测空闲', '关闭后任何时间都会检测空闲提示。', 'checkbox', settings.idle.onlyWhenTracking));
    focusSection.appendChild(this.createNestedControl(doc, 'taskBehavior', 'autoStartNext', '完成任务后自动开始下一任务', '勾选后完成当前任务会提示/自动切换到下一个任务。', 'checkbox', settings.taskBehavior.autoStartNext));
    focusSection.appendChild(this.createNestedControl(doc, 'taskBehavior', 'notesTemplate', '备注默认模板', '点击备注工具栏“模板”时插入的 Markdown 文本。', 'text', settings.taskBehavior.notesTemplate));
    cards.appendChild(focusSection);

    // ---- 提醒 ----
    const reminderSection = this.createSection(doc, {
      id: 'reminder',
      title: '提醒与通知',
      icon: 'bell',
      description: '任务提醒（alarm）的默认偏移、稍后间隔、倒计时横幅与专注静默。',
    });
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'enabled', '启用提醒', '关闭后不显示任何任务提醒横幅。', 'checkbox', settings.reminder.enabled));
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'defaultOffsetMinutes', '默认提前提醒（分钟）', '新任务设置提醒时的默认提前量，0 表示准时。', 'number', settings.reminder.defaultOffsetMinutes));
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'snoozeMinutes', '稍后提醒间隔（分钟）', '点击“稍后”后的再次提醒间隔。', 'number', settings.reminder.snoozeMinutes));
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'dismissOnClick', '点击提醒跳转任务', '点击提醒主体时打开任务详情并关闭横幅。', 'checkbox', settings.reminder.dismissOnClick));
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'silentInFocus', '专注时静默提醒', '专注模式开启时隐藏提醒横幅，避免打断。', 'checkbox', settings.reminder.silentInFocus));
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'soundEnabled', '提醒声音', '任务到点提醒尝试播放提示音。', 'checkbox', settings.reminder.soundEnabled));
    reminderSection.appendChild(this.createNestedControl(doc, 'reminder', 'countdownBannerSeconds', '即将提醒倒计时横幅（秒）', '距离提醒 N 秒内显示“即将提醒”倒计时横幅。', 'number', settings.reminder.countdownBannerSeconds));
    cards.appendChild(reminderSection);

    // 已移除快捷键设置（插件不提供键盘快捷键）

    // ---- 快速添加短语法 ----
    const syntaxSection = this.createSection(doc, {
      id: 'shortSyntax',
      title: '快速添加 / 短语法',
      icon: 'sparkles',
      description: 'Add Task bar 的自然语言日期、标签/项目补全、URL 处理与多行粘贴。',
    });
    syntaxSection.appendChild(this.createNestedControl(doc, 'shortSyntax', 'enabled', '启用短语法解析', '允许 #标签 +项目 @日期 ~估时 !优先级 等记号。', 'checkbox', settings.shortSyntax.enabled));
    syntaxSection.appendChild(this.createNestedControl(doc, 'shortSyntax', 'naturalLanguage', '自然语言日期与重复', '支持“明天下午3点”“下周三”“每天”“every friday”等短语。', 'checkbox', settings.shortSyntax.naturalLanguage));
    syntaxSection.appendChild(this.createNestedControl(doc, 'shortSyntax', 'urls', '保留 URL 不误解析', '网址中的 # 不会被识别为标签，原样保留在标题中。', 'checkbox', settings.shortSyntax.urls));
    syntaxSection.appendChild(this.createNestedControl(doc, 'shortSyntax', 'multilinePaste', '多行粘贴批量创建', '粘贴多行文本（如待办清单）时逐行拆分为多条任务。', 'checkbox', settings.shortSyntax.multilinePaste));
    syntaxSection.appendChild(this.createNestedControl(doc, 'shortSyntax', 'autoComplete', '标签/项目 mention 补全', '输入 # / + 时给出已存在标签与项目建议。', 'checkbox', settings.shortSyntax.autoComplete));
    cards.appendChild(syntaxSection);

    // ---- 数据与隐私 ----
    const dataSection = this.createSection(doc, {
      id: 'data',
      title: '数据与隐私',
      icon: 'shield',
      description: '本地存储范围与回收站保留策略。',
    });
    dataSection.appendChild(
      this.createNoteRow(
        doc,
        '任务数据',
        '任务标题、标签、日期、备注、估时/用时等以 Markdown 复选框行写入任务文件；卸载插件不会改动任务文件。',
      ),
    );
    dataSection.appendChild(
      this.createNoteRow(
        doc,
        '界面状态',
        '视图偏好、项目/标签实体颜色、看板配置和焦点状态存放在 data.json（随 Vault 同步）；不上传任何网络。',
      ),
    );
    dataSection.appendChild(
      this.createNoteRow(
        doc,
        '回收站（最近删除）',
        `删除的任务批次会在本设备保留 ${RECENTLY_DELETED_RETENTION_DAYS} 天（最多 20 批），存放在 data.json 的 recentlyDeleted 字段，到期自动清理；可在任务列表工具栏的“最近删除”中恢复或清空。`,
      ),
    );
    const backupRow = make(doc, 'div', 'pfc-setting-row pfc-setting-row--actions');
    const backupInfo = make(doc, 'div', 'pfc-setting-row__info');
    backupInfo.appendChild(make(doc, 'div', 'pfc-setting-label', '备份、导入与恢复'));
    backupInfo.appendChild(make(doc, 'div', 'pfc-setting-desc', '导出全量 JSON（设置 + 任务 Markdown）或任务 Markdown；导入支持 PFC 备份（恢复设置并覆盖任务文件）、任务 JSON、Super Productivity 导出、Markdown 清单 / 纯文本（按标题去重追加，不覆盖已有任务）。'));
    const backupActions = make(doc, 'div', 'pfc-settings__button-row');
    const exportBtn = make(doc, 'button', 'pfc-btn pfc-btn--accent', '导出备份 JSON');
    exportBtn.type = 'button';
    exportBtn.dataset.action = 'export-backup';
    const exportMdBtn = make(doc, 'button', 'pfc-btn', '导出任务 Markdown');
    exportMdBtn.type = 'button';
    exportMdBtn.dataset.action = 'export-markdown';
    const importBtn = make(doc, 'button', 'pfc-btn', '导入数据…');
    importBtn.type = 'button';
    importBtn.dataset.action = 'open-import-data';
    backupActions.appendChild(exportBtn);
    backupActions.appendChild(exportMdBtn);
    backupActions.appendChild(importBtn);
    backupRow.appendChild(backupInfo);
    backupRow.appendChild(backupActions);
    dataSection.appendChild(backupRow);
    const makeDangerRow = (label: string, desc: string, buttonText: string, action: string): HTMLElement => {
      const row = make(doc, 'div', 'pfc-setting-row pfc-setting-row--actions');
      const info = make(doc, 'div', 'pfc-setting-row__info');
      info.appendChild(make(doc, 'div', 'pfc-setting-label', label));
      info.appendChild(make(doc, 'div', 'pfc-setting-desc', desc));
      const actions = make(doc, 'div', 'pfc-settings__button-row');
      const button = make(doc, 'button', 'pfc-btn pfc-btn--danger', buttonText);
      button.type = 'button';
      button.dataset.action = action;
      actions.appendChild(button);
      row.appendChild(info);
      row.appendChild(actions);
      return row;
    };
    dataSection.appendChild(
      makeDangerRow(
        '清空所有任务',
        '删除全部任务数据（含任务独立 md 文件与回收站），保留项目、标签、文件夹与设置；此操作不可撤销。',
        '清空任务',
        'clear-all-tasks',
      ),
    );
    dataSection.appendChild(
      makeDangerRow(
        '重置云端数据',
        '清空 PFC Hub 上的云端数据（行程事件、时间轴、地图轨迹、每日快照、AI 草稿、提醒/计划摘要与数据源状态）；本机 Markdown 与设置不受影响。可在确认框里勾选“彻底重置”同时断开其它设备、网页登录与小米健康。此操作不可撤销。',
        '重置云端…',
        'reset-cloud-data',
      ),
    );
    dataSection.appendChild(
      makeDangerRow(
        '重置所有数据',
        '清空所有任务、项目、标签、文件夹、分组、看板、统计与回收站，恢复到初始数据状态（保留常规插件设置）；此操作不可撤销。',
        '全部重置',
        'reset-all-data',
      ),
    );
    dataSection.appendChild(
      this.createNoteRow(
        doc,
        '最近删除与清空区别',
        '回收站允许在 30 天内恢复单批删除；「清空所有任务」与「重置所有数据」不会经过回收站，执行前请先导出备份。',
      ),
    );
    cards.appendChild(dataSection);

    this.applySettingsLayout(cards, nav, doc);

    // ---- 底部状态与保存 ----
    const footer = make(doc, 'footer', 'pfc-settings__footer');
    const saveBtn = make(doc, 'button', 'pfc-btn pfc-btn--accent', '保存设置');
    saveBtn.setAttribute('type', 'button');
    saveBtn.setAttribute('data-action', 'save-settings');
    footer.appendChild(saveBtn);
    footer.appendChild(
      make(doc, 'span', 'pfc-settings__autosave-note', '修改任一字段会自动保存并立即生效。'),
    );
    const status = make(doc, 'div', 'pfc-settings__status', '');
    status.setAttribute('data-role', 'settings-status');
    status.setAttribute('role', 'status');
    footer.appendChild(status);
    root.appendChild(footer);
    if (this.pendingDanger) root.appendChild(this.renderDangerConfirm(doc));
    if (this.importOpen) root.appendChild(this.renderImportDialog(doc));

    root.addEventListener('change', (ev) => {
      void this.handleChange(ev);
    });
    root.addEventListener('input', (ev) => {
      this.handleInput(ev);
    });
    root.addEventListener('click', (ev) => {
      void this.handleClick(ev);
    });
    container.appendChild(root);
    this.updateHubFeedback();
    this.updateAiModelsFeedback();
  }

  override hide(): void {
    this.containerEl.replaceChildren();
  }

  /** 外部重命名等导致设置变化时（设置页若正打开）刷新显示。 */
  refreshIfVisible(): void {
    if (this.containerEl && this.containerEl.isConnected) {
      this.display();
    }
  }

  private createSection(doc: Doc, options: SectionOptions): HTMLElement {
    const section = make(doc, 'section', 'pfc-settings__section');
    section.setAttribute('data-section', options.id);
    const head = make(doc, 'div', 'pfc-settings__section-head');
    if (options.icon) {
      const icon = make(doc, 'span', 'pfc-settings__section-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.setAttribute('data-icon', options.icon);
      try {
        setIcon(icon, options.icon);
      } catch {
        icon.textContent = '•';
      }
      head.appendChild(icon);
    }
    const text = make(doc, 'div', 'pfc-settings__section-text');
    text.appendChild(make(doc, 'h3', 'pfc-settings__section-title', options.title));
    if (options.description) {
      text.appendChild(make(doc, 'p', 'pfc-settings__section-desc', options.description));
    }
    head.appendChild(text);
    section.appendChild(head);
    const body = make(doc, 'div', 'pfc-settings__section-body');
    section.appendChild(body);
    const toggleBtn = make(doc, 'button', 'pfc-settings__section-toggle', '▾');
    toggleBtn.type = 'button';
    toggleBtn.setAttribute('data-action', 'toggle-settings-section');
    toggleBtn.setAttribute('aria-expanded', 'true');
    toggleBtn.setAttribute('aria-label', `折叠/展开：${options.title}`);
    toggleBtn.title = '折叠 / 展开';
    head.appendChild(toggleBtn);
    // 调用方后续把字段行 append 到 section：统一转交到 body，保持调用写法简单
    section.appendChild = ((node: Node) => body.appendChild(node)) as typeof section.appendChild;
    return section;
  }

  private activeSettingsTab: 'general' | 'tasks' | 'time' | 'data' = 'general';
  private settingsSearchQuery = '';

  private renderSettingsNav(doc: Doc, root: HTMLElement): HTMLElement {
    const nav = make(doc, 'div', 'pfc-settings__nav');
    nav.setAttribute('data-role', 'settings-nav');

    const searchWrap = make(doc, 'div', 'pfc-settings__search');
    const searchIcon = make(doc, 'span', 'pfc-settings__search-icon', '⌕');
    searchIcon.setAttribute('aria-hidden', 'true');
    searchWrap.appendChild(searchIcon);
    const searchInput = make(doc, 'input', 'pfc-settings__search-input') as HTMLInputElement;
    searchInput.type = 'search';
    searchInput.placeholder = '搜索设置项…（如 提醒、备份、专注、农历）';
    searchInput.setAttribute('data-role', 'settings-search');
    searchInput.setAttribute('aria-label', '搜索设置');
    searchInput.value = this.settingsSearchQuery;
    searchWrap.appendChild(searchInput);
    const clearBtn = make(doc, 'button', 'pfc-settings__search-clear', '×');
    clearBtn.type = 'button';
    clearBtn.setAttribute('data-action', 'settings-search-clear');
    clearBtn.setAttribute('aria-label', '清空设置搜索');
    if (!this.settingsSearchQuery) clearBtn.style.display = 'none';
    searchWrap.appendChild(clearBtn);
    const count = make(doc, 'span', 'pfc-settings__search-count', '');
    count.setAttribute('data-role', 'settings-search-count');
    searchWrap.appendChild(count);
    nav.appendChild(searchWrap);

    const tabs = make(doc, 'div', 'pfc-settings__tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '设置分类');
    const defs: { id: 'general' | 'tasks' | 'time' | 'data'; label: string; icon: string }[] = [
      { id: 'general', label: '通用', icon: 'settings' },
      { id: 'tasks', label: '任务', icon: 'list-checks' },
      { id: 'time', label: '时间与追踪', icon: 'clock' },
      { id: 'data', label: '数据与隐私', icon: 'database' },
    ];
    for (const def of defs) {
      const tab = make(doc, 'button', `pfc-settings__tab${def.id === this.activeSettingsTab ? ' is-active' : ''}`);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('data-action', 'settings-tab');
      tab.setAttribute('data-tab', def.id);
      tab.setAttribute('data-role', `settings-tab-${def.id}`);
      tab.setAttribute('aria-selected', def.id === this.activeSettingsTab ? 'true' : 'false');
      const ic = make(doc, 'span', 'pfc-settings__tab-icon');
      try { setIcon(ic, def.icon); } catch { ic.textContent = '•'; }
      ic.setAttribute('aria-hidden', 'true');
      tab.appendChild(ic);
      tab.appendChild(make(doc, 'span', 'pfc-settings__tab-label', def.label));
      tabs.appendChild(tab);
    }
    nav.appendChild(tabs);
    const empty = make(doc, 'div', 'pfc-settings__empty', '没有匹配的设置项，试试其它关键词。');
    empty.setAttribute('data-role', 'settings-empty');
    empty.style.display = 'none';
    nav.appendChild(empty);

    const onSearch = (): void => {
      this.settingsSearchQuery = searchInput.value.trim();
      clearBtn.style.display = this.settingsSearchQuery ? '' : 'none';
      const cardsEl = (nav.parentElement ?? root).querySelector('.pfc-settings__cards') as HTMLElement | null;
      if (cardsEl) this.applySettingsLayout(cardsEl, nav, doc);
    };
    searchInput.addEventListener('input', onSearch);
    searchInput.addEventListener('search', onSearch);
    return nav;
  }

  private refreshSettingsLayout(): void {
    const nav = this.containerEl.querySelector<HTMLElement>('[data-role="settings-nav"]');
    const cards = this.containerEl.querySelector<HTMLElement>('.pfc-settings__cards');
    if (nav && cards) this.applySettingsLayout(cards, nav, this.containerEl.ownerDocument ?? document);
  }

  private applySettingsLayout(cards: HTMLElement, nav: HTMLElement, doc: Doc): void {
    const tabMap: Record<string, 'general' | 'tasks' | 'time' | 'data'> = {
      file: 'general', behavior: 'general', hub: 'data', weread: 'data',
      plan: 'tasks', shortSyntax: 'tasks',
      day: 'time', focus: 'time', reminder: 'time',
      data: 'data',
    };
    const query = this.settingsSearchQuery.trim().toLowerCase();
    const sections = Array.from(cards.querySelectorAll<HTMLElement>('.pfc-settings__section'));
    let visible = 0;
    sections.forEach((sec) => {
      const id = sec.getAttribute('data-section') ?? '';
      const tab = tabMap[id] ?? 'general';
      const matches = query === '' || (sec.textContent ?? '').toLowerCase().includes(query);
      const tabOk = query !== '' || tab === this.activeSettingsTab;
      const show = matches && tabOk;
      sec.classList.toggle('is-filter-hidden', !show);
      if (show) visible += 1;
    });
    const tabs = Array.from(nav.querySelectorAll<HTMLElement>('[data-action="settings-tab"]'));
    tabs.forEach((tabEl) => {
      const active = query === '' && tabEl.dataset.tab === this.activeSettingsTab;
      tabEl.classList.toggle('is-active', active);
      tabEl.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const countEl = nav.querySelector<HTMLElement>('[data-role="settings-search-count"]');
    if (countEl) {
      countEl.textContent = query === ''
        ? `${sections.filter((s) => (tabMap[s.getAttribute('data-section') ?? ''] ?? 'general') === this.activeSettingsTab).length} 组`
        : `${visible} 项匹配`;
    }
    const emptyEl = nav.querySelector<HTMLElement>('[data-role="settings-empty"]');
    if (emptyEl) emptyEl.style.display = visible === 0 ? '' : 'none';
    const clearBtn = nav.querySelector<HTMLElement>('[data-action="settings-search-clear"]');
    if (clearBtn) clearBtn.style.display = this.settingsSearchQuery ? '' : 'none';
    const searchInput = nav.querySelector<HTMLInputElement>('[data-role="settings-search"]');
    if (searchInput && searchInput.value !== this.settingsSearchQuery) searchInput.value = this.settingsSearchQuery;
  }

  private createRow(doc: Doc, label: string, description: string, control: HTMLElement): HTMLElement {
    const row = make(doc, 'div', 'pfc-setting-row');
    const info = make(doc, 'div', 'pfc-setting-row__info');
    info.appendChild(make(doc, 'label', 'pfc-setting-label', label));
    info.appendChild(make(doc, 'div', 'pfc-setting-desc', description));
    row.appendChild(info);
    row.appendChild(control);
    return row;
  }

  /** 只读说明行（无输入控件），用于解释存储位置 / 数据范围。 */
  private createNoteRow(doc: Doc, label: string, description: string, role?: string): HTMLElement {
    const row = make(doc, 'div', 'pfc-setting-row pfc-setting-row--note');
    if (role) row.setAttribute('data-role', role);
    const info = make(doc, 'div', 'pfc-setting-row__info');
    info.appendChild(make(doc, 'div', 'pfc-setting-label', label));
    info.appendChild(make(doc, 'div', 'pfc-setting-desc', description));
    row.appendChild(info);
    return row;
  }

  private createTextField(doc: Doc, options: TextFieldOptions): HTMLElement {
    const wrap = make(doc, 'div', 'pfc-setting-control pfc-setting-control--text');
    const input = make(doc, 'input', 'pfc-setting-input');
    input.type = options.inputType ?? 'text';
    input.value = options.value;
    if (options.placeholder) input.placeholder = options.placeholder;
    input.setAttribute('data-setting', options.key);
    input.setAttribute('aria-label', options.label);
    wrap.appendChild(input);
    return this.createRow(doc, options.label, options.description, wrap);
  }

  /** 模型字段：模型下拉（含已获取列表与当前值）+ 独立推理强度下拉 + 自定义输入 + 发送 hi 测试。 */
  private createModelSelectField(
    doc: Doc,
    options: TextFieldOptions & {
      reasoningKey?: keyof PfcSettings;
      reasoningValue?: AiReasoningEffort;
      testKind?: 'fast' | 'smart';
    },
  ): HTMLElement {
    const wrap = make(doc, 'div', 'pfc-setting-control pfc-ai-model-control');
    const fields = make(doc, 'div', 'pfc-ai-model-fields');
    const select = make(doc, 'select', 'pfc-setting-select pfc-ai-model-select');
    select.setAttribute('data-model-select', String(options.key));
    select.setAttribute('aria-label', options.label);
    fields.appendChild(select);
    if (options.reasoningKey) {
      const reasoning = make(doc, 'select', 'pfc-setting-select pfc-ai-reasoning-select');
      reasoning.setAttribute('data-setting', String(options.reasoningKey));
      reasoning.setAttribute('aria-label', `${options.label}推理强度`);
      const currentReasoning = options.reasoningValue ?? 'default';
      for (const value of AI_REASONING_EFFORT_VALUES) {
        const opt = make(doc, 'option', undefined, AI_REASONING_EFFORT_LABELS[value]);
        opt.value = value;
        if (value === currentReasoning) opt.selected = true;
        reasoning.appendChild(opt);
      }
      reasoning.value = currentReasoning;
      fields.appendChild(reasoning);
    }
    wrap.appendChild(fields);
    const custom = make(doc, 'input', 'pfc-setting-input pfc-ai-model-custom');
    custom.type = 'text';
    custom.value = options.value;
    if (options.placeholder) custom.placeholder = options.placeholder;
    custom.setAttribute('data-setting', String(options.key));
    custom.setAttribute('data-role', 'ai-model-custom');
    custom.setAttribute('aria-label', `${options.label}（自定义）`);
    custom.setAttribute('autocomplete', 'off');
    custom.setAttribute('spellcheck', 'false');
    wrap.appendChild(custom);
    this.fillModelSelect(select, custom, options.value, false);
    if (options.testKind) {
      const testRow = make(doc, 'div', 'pfc-ai-test-row');
      const testBtn = make(doc, 'button', 'pfc-btn pfc-ai-test-btn', '发送 hi 测试');
      testBtn.type = 'button';
      testBtn.setAttribute('data-action', 'ai-test-model');
      testBtn.setAttribute('data-test-model', options.testKind);
      const status = make(doc, 'span', 'pfc-ai-test-status', '');
      status.setAttribute('data-role', `ai-test-status-${options.testKind}`);
      status.setAttribute('role', 'status');
      testRow.appendChild(testBtn);
      testRow.appendChild(status);
      wrap.appendChild(testRow);
    }
    return this.createRow(doc, options.label, options.description, wrap);
  }

  private fillModelSelect(select: HTMLSelectElement, custom: HTMLInputElement, current: string, showCustom: boolean): void {
    const doc = select.ownerDocument ?? document;
    select.replaceChildren();
    const ids: string[] = [];
    for (const id of this.aiModels) {
      if (id && !ids.includes(id)) ids.push(id);
    }
    const currentValue = current.trim();
    if (currentValue && !ids.includes(currentValue)) ids.push(currentValue);
    for (const id of ids) {
      const option = make(doc, 'option', undefined, id === currentValue && !this.aiModels.includes(id) ? `${id}（当前）` : id);
      option.value = id;
      select.appendChild(option);
    }
    const customOption = make(doc, 'option', undefined, '自定义模型…');
    customOption.value = AI_MODEL_CUSTOM_VALUE;
    select.appendChild(customOption);
    select.value = showCustom ? AI_MODEL_CUSTOM_VALUE : currentValue;
    custom.hidden = !showCustom;
  }

  private createSelectField(doc: Doc, options: SelectFieldOptions): HTMLElement {
    const wrap = make(doc, 'div', 'pfc-setting-control pfc-setting-control--select');
    const select = make(doc, 'select', 'pfc-setting-select');
    select.setAttribute('data-setting', options.key);
    select.setAttribute('aria-label', options.label);
    for (const opt of options.options) {
      const option = make(doc, 'option', undefined, opt.label);
      option.value = opt.value;
      if (opt.value === options.value) option.selected = true;
      select.appendChild(option);
    }
    wrap.appendChild(select);
    return this.createRow(doc, options.label, options.description, wrap);
  }

  private createCheckboxField(doc: Doc, options: CheckboxFieldOptions): HTMLElement {
    const wrap = make(doc, 'div', 'pfc-setting-control pfc-setting-control--checkbox');
    const input = make(doc, 'input', 'pfc-setting-checkbox');
    input.type = 'checkbox';
    input.checked = options.checked;
    input.setAttribute('data-setting', options.key);
    input.setAttribute('aria-label', options.label);
    wrap.appendChild(input);
    return this.createRow(doc, options.label, options.description, wrap);
  }

  private createNestedControl(
    doc: Doc,
    section: 'focus' | 'breakReminder' | 'idle' | 'reminder' | 'shortSyntax' | 'taskBehavior',
    field: string,
    label: string,
    description: string,
    kind: 'checkbox' | 'number' | 'text' | 'select',
    value: string | number | boolean,
    options?: { value: string; label: string }[],
  ): HTMLElement {
    const wrap = make(doc, 'div', `pfc-setting-control pfc-setting-control--${kind === 'checkbox' ? 'checkbox' : kind === 'select' ? 'select' : 'text'}`);
    const key = `${section}.${field}`;
    if (kind === 'checkbox') {
      const input = make(doc, 'input', 'pfc-setting-checkbox');
      input.type = 'checkbox';
      input.checked = value === true;
      input.setAttribute('data-setting', key);
      input.setAttribute('aria-label', label);
      wrap.appendChild(input);
    } else if (kind === 'select') {
      const select = make(doc, 'select', 'pfc-setting-select');
      select.setAttribute('data-setting', key);
      select.setAttribute('aria-label', label);
      for (const opt of options ?? []) {
        const option = make(doc, 'option', undefined, opt.label);
        option.value = opt.value;
        if (opt.value === String(value)) option.selected = true;
        select.appendChild(option);
      }
      wrap.appendChild(select);
    } else {
      const input = make(doc, 'input', 'pfc-setting-input');
      input.type = kind === 'number' ? 'number' : 'text';
      input.value = String(value ?? '');
      input.setAttribute('data-setting', key);
      input.setAttribute('aria-label', label);
      wrap.appendChild(input);
    }
    const control = wrap.firstElementChild as HTMLElement;
    control.setAttribute('data-nested', section);
    control.setAttribute('data-nested-field', field);
    control.setAttribute('data-nested-kind', kind);
    return this.createRow(doc, label, description, wrap);
  }

  private readNestedControl(target: HTMLInputElement | HTMLSelectElement): { section: string; field: string; value: unknown } | null {
    const section = target.dataset.nested;
    const field = target.dataset.nestedField;
    const kind = target.dataset.nestedKind;
    if (!section || !field) return null;
    if (kind === 'checkbox') return { section, field, value: (target as HTMLInputElement).checked };
    if (kind === 'number') {
      const n = Number(target.value);
      if (!Number.isFinite(n)) {
        this.setStatus('保存失败：请输入有效数字', true);
        return null;
      }
      return { section, field, value: n };
    }
    return { section, field, value: target.value.trim() };
  }

  private renderDangerConfirm(doc: Doc): HTMLElement {
    const pending = this.pendingDanger as 'clear-tasks' | 'reset-all' | 'reset-cloud';
    const layer = make(doc, 'div', 'pfc-settings__confirm');
    layer.setAttribute('data-role', 'settings-danger-confirm');
    layer.setAttribute('data-pending', pending);
    const card = make(doc, 'div', 'pfc-settings__confirm-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute(
      'aria-label',
      pending === 'clear-tasks' ? '确认清空所有任务' : pending === 'reset-cloud' ? '确认重置云端数据' : '确认重置所有数据',
    );
    card.appendChild(
      make(
        doc,
        'h3',
        'pfc-settings__confirm-title',
        pending === 'clear-tasks' ? '清空所有任务' : pending === 'reset-cloud' ? '重置云端数据' : '重置所有数据',
      ),
    );
    card.appendChild(
      make(
        doc,
        'p',
        'pfc-settings__confirm-desc',
        pending === 'clear-tasks'
          ? '删除所有任务（含独立 md 文件与回收站），保留项目、标签、文件夹与设置。此操作不可撤销，确认清空吗？'
          : pending === 'reset-cloud'
            ? '即将清空 PFC Hub 上的行程事件、时间轴、地图轨迹、每日快照、AI 草稿、提醒/计划摘要与数据源状态；本机 Obsidian 的 Markdown 与设置不会被删除。此操作不可撤销，确认重置吗？'
            : '即将重置所有数据（任务、项目、标签、文件夹、分组、看板、统计与回收站），此操作不可撤销。确认重置吗？',
      ),
    );
    if (pending === 'reset-cloud') {
      const checkLabel = make(doc, 'label', 'pfc-settings__confirm-check');
      const check = doc.createElement('input');
      check.type = 'checkbox';
      check.setAttribute('data-role', 'cloud-reset-full');
      checkLabel.appendChild(check);
      checkLabel.appendChild(
        make(
          doc,
          'span',
          '',
          '彻底重置：同时吊销其它设备、网页登录会话并退出小米健康（其它设备需重新配对，网页需重新登录，小米需重新扫码）',
        ),
      );
      card.appendChild(checkLabel);
    }
    const actions = make(doc, 'div', 'pfc-settings__confirm-actions');
    const cancel = make(doc, 'button', 'pfc-btn', '取消');
    cancel.type = 'button';
    cancel.dataset.action = 'danger-cancel';
    const confirmText = pending === 'clear-tasks' ? '确认清空' : pending === 'reset-cloud' ? '确认重置云端' : '确认重置';
    const confirm = make(doc, 'button', 'pfc-btn pfc-btn--danger', confirmText);
    confirm.type = 'button';
    confirm.dataset.action = 'danger-confirm';
    actions.appendChild(cancel);
    actions.appendChild(confirm);
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private computeImportPreview(): {
    parsed: ParsedImport | null;
    error: string | null;
    toAddCount: number;
    duplicates: number;
  } {
    if (!this.importText.trim()) {
      return { parsed: null, error: this.importError, toAddCount: 0, duplicates: 0 };
    }
    if (this.importError) {
      return { parsed: null, error: this.importError, toAddCount: 0, duplicates: 0 };
    }
    try {
      const settings = this.host.getSettings();
      const today = getTodayDate(new Date(), settings.dayBoundary || '04:00');
      const parsed = parseImportText(this.importText, today);
      if (parsed.kind === 'backup') {
        return { parsed, error: null, toAddCount: 0, duplicates: 0 };
      }
      const existing = typeof this.host.getExistingTaskTitles === 'function' ? this.host.getExistingTaskTitles() : [];
      const plan = planImportMerge(existing, parsed.tasks);
      return { parsed, error: null, toAddCount: plan.toAdd.length, duplicates: plan.duplicates };
    } catch (err) {
      return { parsed: null, error: err instanceof Error ? err.message : String(err), toAddCount: 0, duplicates: 0 };
    }
  }

  private populateImportPreview(doc: Doc, node: HTMLElement, state: ReturnType<PfcSettingTab['computeImportPreview']>): void {
    node.replaceChildren();
    node.classList.toggle('pfc-import__preview--error', Boolean(state.error));
    if (state.error) {
      node.appendChild(make(doc, 'div', 'pfc-import__error', `无法导入：${state.error}`));
      return;
    }
    const parsed = state.parsed;
    if (!parsed) {
      node.appendChild(make(doc, 'div', 'pfc-import__hint', '选择文件或粘贴内容后自动识别格式，确认前不会改动任何数据。'));
      return;
    }
    if (parsed.kind === 'backup') {
      node.appendChild(
        make(
          doc,
          'div',
          'pfc-import__summary pfc-import__summary--warn',
          `识别为 PFC 全量备份${parsed.settingsIncluded ? '（含设置）' : ''}：确认后将恢复备份中的设置并覆盖当前任务文件，请谨慎操作。`,
        ),
      );
      return;
    }
    const parts = [`识别为 ${importSourceLabel(parsed.source)}：共 ${parsed.tasks.length} 条任务，将新增 ${state.toAddCount} 条`];
    if (state.duplicates > 0) parts.push(`跳过 ${state.duplicates} 条重复`);
    if (parsed.skipped > 0) parts.push(`忽略 ${parsed.skipped} 项非任务内容`);
    node.appendChild(make(doc, 'div', 'pfc-import__summary', parts.join('，') + '。'));
    const sample = make(doc, 'ul', 'pfc-import__sample');
    for (const draft of parsed.tasks.slice(0, 5)) {
      const li = make(
        doc,
        'li',
        draft.done ? 'pfc-import__sample-item is-done' : 'pfc-import__sample-item',
        `${draft.done ? '（已完成）' : ''}${draft.title}${draft.project ? `  +${draft.project}` : ''}${draft.scheduled ? `  @${draft.scheduled}` : ''}${draft.due ? `  !${draft.due}` : ''}`,
      );
      sample.appendChild(li);
    }
    if (parsed.tasks.length > 5) {
      sample.appendChild(make(doc, 'li', 'pfc-import__sample-more', `… 以及另外 ${parsed.tasks.length - 5} 条`));
    }
    node.appendChild(sample);
  }

  private renderImportDialog(doc: Doc): HTMLElement {
    const state = this.computeImportPreview();
    const layer = make(doc, 'div', 'pfc-settings__confirm pfc-import');
    layer.setAttribute('data-role', 'import-data-dialog');
    const card = make(doc, 'div', 'pfc-settings__confirm-card pfc-import__card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', '导入数据');
    card.appendChild(make(doc, 'h3', 'pfc-settings__confirm-title', '导入数据'));
    card.appendChild(
      make(
        doc,
        'p',
        'pfc-settings__confirm-desc',
        '支持 PFC 全量备份 JSON、任务 JSON（[{title, done, notes, due, project, tags, timeEstimate}] 或 {tasks:[...]}）、Super Productivity 导出 JSON、Markdown 清单 / 纯文本（每行一条，支持 #标签 +项目 @today !日期 ~30m）。任务类导入按标题去重后追加，不会覆盖已有任务。',
      ),
    );
    const source = make(doc, 'div', 'pfc-import__source');
    const fileLabel = make(doc, 'label', 'pfc-btn pfc-import__file-btn', '选择文件…');
    const fileInput = make(doc, 'input');
    fileInput.type = 'file';
    fileInput.accept = '.json,.md,.markdown,.txt,application/json,text/markdown,text/plain';
    fileInput.setAttribute('data-role', 'import-data-file');
    fileInput.style.display = 'none';
    fileLabel.appendChild(fileInput);
    source.appendChild(fileLabel);
    source.appendChild(
      make(doc, 'span', 'pfc-import__filename', this.importFileName || '未选择文件（可直接在下方粘贴内容）'),
    );
    card.appendChild(source);
    const textarea = make(doc, 'textarea', 'pfc-import__textarea') as HTMLTextAreaElement;
    textarea.setAttribute('data-role', 'import-data-text');
    textarea.rows = 6;
    textarea.placeholder = '粘贴 Markdown 清单或 JSON，例如：\n- [ ] 买牛奶 #生活 @today\n- [x] 写周报 +工作 !2026-12-20';
    textarea.value = this.importText;
    card.appendChild(textarea);
    const preview = make(doc, 'div', 'pfc-import__preview');
    preview.setAttribute('data-role', 'import-data-preview');
    this.populateImportPreview(doc, preview, state);
    card.appendChild(preview);
    const actions = make(doc, 'div', 'pfc-settings__confirm-actions');
    const cancel = make(doc, 'button', 'pfc-btn', '取消');
    cancel.type = 'button';
    cancel.dataset.action = 'import-data-cancel';
    const confirm = make(doc, 'button', 'pfc-btn pfc-btn--accent', this.importBusy ? '导入中…' : '确认导入') as HTMLButtonElement;
    confirm.type = 'button';
    confirm.dataset.action = 'import-data-confirm';
    const canConfirm = Boolean(state.parsed) && !state.error && !this.importBusy && (state.parsed?.kind === 'backup' || state.toAddCount > 0);
    confirm.disabled = !canConfirm;
    actions.appendChild(cancel);
    actions.appendChild(confirm);
    card.appendChild(actions);
    layer.appendChild(card);
    return layer;
  }

  private handleInput(ev: Event): void {
    const target = ev.target as (HTMLTextAreaElement | HTMLInputElement) | null;
    if (!target || typeof target.matches !== 'function' || !target.matches('[data-role="import-data-text"]')) return;
    this.importText = target.value;
    this.importError = null;
    const doc = this.containerEl.ownerDocument ?? document;
    const state = this.computeImportPreview();
    const preview = this.containerEl.querySelector('[data-role="import-data-preview"]') as HTMLElement | null;
    if (preview) this.populateImportPreview(doc, preview, state);
    const confirm = this.containerEl.querySelector('[data-action="import-data-confirm"]') as HTMLButtonElement | null;
    if (confirm) {
      confirm.disabled = !(state.parsed && !state.error && !this.importBusy && (state.parsed.kind === 'backup' || state.toAddCount > 0));
    }
  }

  private async handleImportFile(input: HTMLInputElement): Promise<void> {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const text = typeof file.text === 'function'
        ? await file.text()
        : await new Promise<string>((resolve, reject) => {
            const Reader = (globalThis as unknown as { FileReader?: typeof FileReader }).FileReader;
            if (!Reader) { reject(new Error('无法读取文件')); return; }
            const r = new Reader();
            r.onload = () => resolve(String(r.result ?? ''));
            r.onerror = () => reject(r.error ?? new Error('读取失败'));
            r.readAsText(file);
          });
      this.importText = text;
      this.importFileName = file.name || '已选择文件';
      this.importError = null;
    } catch (err) {
      this.importError = err instanceof Error ? err.message : String(err);
    } finally {
      input.value = '';
    }
    this.display();
  }

  private async handleImportConfirm(): Promise<void> {
    if (this.importBusy) return;
    const state = this.computeImportPreview();
    if (!state.parsed || state.error) {
      this.importError = state.error ?? '没有可导入的内容';
      this.display();
      return;
    }
    this.importBusy = true;
    this.importError = null;
    this.display();
    try {
      if (state.parsed.kind === 'backup') {
        if (!this.host.importBackup) throw new Error('当前环境不支持导入备份');
        const res = await this.host.importBackup(this.importText);
        this.importOpen = false;
        this.importText = '';
        this.importFileName = '';
        this.display();
        this.setStatus(`已导入备份：${res.tasksImported} 条任务${res.settingsImported ? '，设置已恢复' : ''}`);
      } else {
        if (!this.host.importTasks) throw new Error('当前环境不支持任务导入');
        const res = await this.host.importTasks(state.parsed.tasks);
        this.importOpen = false;
        this.importText = '';
        this.importFileName = '';
        this.display();
        this.setStatus(
          `已导入 ${res.imported} 条任务${res.skipped > 0 ? `（跳过 ${res.skipped} 条重复）` : ''}`,
        );
      }
    } catch (err) {
      this.importError = err instanceof Error ? err.message : String(err);
      this.display();
    } finally {
      this.importBusy = false;
    }
  }

  private setStatus(message: string, isError = false): void {
    const doc = this.containerEl.ownerDocument ?? document;
    const status = this.containerEl.querySelector('[data-role="settings-status"]');
    if (!status) return;
    status.textContent = message;
    status.classList.toggle('pfc-settings__status--error', isError);
    void doc;
  }

  private async handleChange(ev: Event): Promise<void> {
    const target = ev.target as (HTMLInputElement | HTMLSelectElement) | null;
    if (target && typeof target.matches === 'function' && target.matches('[data-role="import-data-file"]')) {
      await this.handleImportFile(target as HTMLInputElement);
      return;
    }
    if (target && typeof target.matches === 'function' && target.matches('[data-model-select]')) {
      await this.handleAiModelSelectChange(target as HTMLSelectElement);
      return;
    }
    if (target?.dataset?.nested) {
      try {
        const nested = this.readNestedControl(target);
        if (!nested) return;
        const current = this.host.getSettings() as unknown as Record<string, unknown>;
        const base = (current[nested.section] && typeof current[nested.section] === 'object')
          ? { ...(current[nested.section] as Record<string, unknown>) }
          : {};
        const nextObj = { ...base, [nested.field]: nested.value };
        await this.host.updateSettings({ [nested.section]: nextObj } as Partial<PfcSettings>);
        this.setStatus('已保存并生效');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.setStatus(`保存失败：${message}`, true);
      }
      return;
    }
    const key = target?.dataset?.setting;
    if (!target || !key) return;
    try {
      const patch = this.readPatchFromControl(key, target);
      if (!patch) return;
      const saved = await this.host.updateSettings(patch);
      if (key === 'taskFilePath') {
        target.value = saved.taskFilePath;
      }
      if (key === 'hubUrl' || key === 'hubToken') {
        this.hubTest = null;
        this.hubPairCode = null;
        this.hubPairError = null;
        this.updateHubFeedback();
      }
      if (key === 'aiBaseUrl' || key === 'aiApiKey') {
        this.aiModels = [];
        this.aiModelsNotice = null;
        this.aiModelsError = null;
        this.updateAiModelsFeedback();
      }
      if (key.startsWith('ai')) {
        this.clearAiTestResults();
      }
      this.setStatus('已保存并生效');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setStatus(`保存失败：${message}`, true);
    }
  }

  private async handleClick(ev: MouseEvent): Promise<void> {
    const target = ev.target as (Element & HTMLElement) | null;
    if (target && typeof target.matches === 'function' && target.matches('[data-role="import-data-dialog"]')) {
      // 点击遮罩关闭导入弹窗
      this.importOpen = false;
      this.importError = null;
      this.display();
      return;
    }
    const actionEl = target && typeof target.closest === 'function'
      ? (target.closest('[data-action]') as HTMLElement | null)
      : null;
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'open-import-data') {
      this.importOpen = true;
      this.importText = '';
      this.importFileName = '';
      this.importError = null;
      this.display();
      return;
    }
    if (action === 'import-data-cancel') {
      this.importOpen = false;
      this.importError = null;
      this.display();
      return;
    }
    if (action === 'import-data-confirm') {
      await this.handleImportConfirm();
      return;
    }
    if (action === 'settings-tab') {
      const tab = actionEl.dataset.tab as 'general' | 'tasks' | 'time' | 'data' | undefined;
      if (tab) {
        this.activeSettingsTab = tab;
        this.settingsSearchQuery = '';
        this.refreshSettingsLayout();
      }
      return;
    }
    if (action === 'hub-test-connection') {
      await this.handleHubTest();
      return;
    }
    if (action === 'weread-save-test') {
      await this.handleWereadSaveAndTest();
      return;
    }
    if (action === 'weread-sync') {
      await this.handleWereadSync();
      return;
    }
    if (action === 'hub-create-pair-code') {
      await this.handleHubCreatePairCode();
      return;
    }
    if (action === 'ai-fetch-models') {
      await this.handleAiFetchModels();
      return;
    }
    if (action === 'ai-test-model') {
      await this.handleAiTestModel(actionEl.dataset.testModel === 'smart' ? 'smart' : 'fast');
      return;
    }
    if (action === 'toggle-settings-section') {
      const section = actionEl.closest('.pfc-settings__section') as HTMLElement | null;
      if (!section) return;
      const collapsed = section.classList.toggle('is-collapsed');
      actionEl.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      const body = section.querySelector('.pfc-settings__section-body') as HTMLElement | null;
      if (body) body.style.display = collapsed ? 'none' : '';
      return;
    }
    if (action === 'settings-search-clear') {
      this.settingsSearchQuery = '';
      this.refreshSettingsLayout();
      return;
    }
    if (action === 'open-task-file') {
      try {
        await this.host.openTaskFile();
        this.setStatus('已打开任务文件');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.setStatus(`打开任务文件失败：${message}`, true);
      }
      return;
    }
    if (action === 'reload-task-file') {
      try {
        await this.host.reloadTaskFile();
        this.setStatus('已重新加载任务文件');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.setStatus(`重新加载失败：${message}`, true);
      }
      return;
    }
    if (action === 'export-backup' || action === 'export-markdown') {
      try {
        if (!this.host.exportBackup) throw new Error('当前环境不支持导出备份');
        const backup = await this.host.exportBackup();
        let fileName = backup.fileName;
        let content = backup.content;
        if (action === 'export-markdown') {
          const parsed = JSON.parse(backup.content) as { tasksMarkdown?: string };
          content = parsed.tasksMarkdown ?? '';
          fileName = backup.fileName.replace(/\.json$/i, '.md');
        }
        this.containerEl.setAttribute('data-last-export', fileName);
        const doc = this.containerEl.ownerDocument;
        const win = doc?.defaultView;
        if (win && typeof win.Blob === 'function' && win.URL && typeof win.URL.createObjectURL === 'function') {
          const blob = new win.Blob([content], { type: action === 'export-markdown' ? 'text/markdown' : 'application/json' });
          const url = win.URL.createObjectURL(blob);
          const a = doc.createElement('a');
          a.href = url;
          a.download = fileName;
          doc.body.appendChild(a);
          a.click();
          a.remove();
          try { win.URL.revokeObjectURL(url); } catch { /* ignore */ }
        }
        this.setStatus(`已导出 ${fileName}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.setStatus(`导出失败：${message}`, true);
      }
      return;
    }
    if (action === 'clear-all-tasks' || action === 'reset-all-data' || action === 'reset-cloud-data') {
      this.pendingDanger = action === 'clear-all-tasks' ? 'clear-tasks' : action === 'reset-cloud-data' ? 'reset-cloud' : 'reset-all';
      this.display();
      return;
    }
    if (action === 'danger-cancel') {
      this.pendingDanger = null;
      this.display();
      return;
    }
    if (action === 'danger-confirm') {
      const pending = this.pendingDanger;
      this.pendingDanger = null;
      if (!pending) return;
      try {
        if (pending === 'clear-tasks') {
          if (!this.host.clearAllTasks) throw new Error('当前环境不支持清空任务');
          const res = await this.host.clearAllTasks();
          this.display();
          this.setStatus(`已删除所有任务（${res.tasksDeleted} 条）`);
        } else if (pending === 'reset-cloud') {
          if (!this.host.resetCloudData) throw new Error('当前环境不支持重置云端数据');
          const fullCheck = this.containerEl.querySelector('[data-role="cloud-reset-full"]') as HTMLInputElement | null;
          const scope: 'data' | 'full' = fullCheck && fullCheck.checked ? 'full' : 'data';
          const res = await this.host.resetCloudData(scope);
          const removed = res?.removed ?? {};
          const events = Number(removed.events ?? 0);
          const days = Number(removed.timeline_days ?? 0);
          this.display();
          this.setStatus(
            scope === 'full'
              ? `云端数据已彻底重置（事件 ${events} · 时间轴 ${days} 天）；其它设备、网页登录已断开，小米健康需重新扫码`
              : `云端数据已重置（事件 ${events} · 时间轴 ${days} 天）；本机 Markdown 未受影响`,
          );
        } else {
          if (!this.host.resetAllData) throw new Error('当前环境不支持重置数据');
          await this.host.resetAllData();
          this.display();
          this.setStatus('所有数据已重置');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.display();
        this.setStatus(`操作失败：${message}`, true);
      }
      return;
    }
    if (action === 'save-settings') {
      try {
        const patch = this.collectAllSettings();
        const saved = await this.host.updateSettings(patch);
        const pathInput = this.containerEl.querySelector('[data-setting="taskFilePath"]') as HTMLInputElement | null;
        if (pathInput) pathInput.value = saved.taskFilePath;
        this.setStatus('已保存并生效');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.setStatus(`保存失败：${message}`, true);
      }
    }
  }

  /** 把 Hub 输入框里尚未失焦保存的地址/令牌同步到设置，确保点按钮时用的是当前输入。 */
  private async syncHubInputs(): Promise<void> {
    const urlInput = this.containerEl.querySelector('[data-setting="hubUrl"]') as HTMLInputElement | null;
    const tokenInput = this.containerEl.querySelector('[data-setting="hubToken"]') as HTMLInputElement | null;
    const current = this.host.getSettings();
    const patch: Partial<PfcSettings> = {};
    if (urlInput) {
      const value = urlInput.value.trim().replace(/\/+$/, '');
      if (value !== '' && !/^https?:\/\//i.test(value)) {
        throw new Error('Hub 地址需以 http:// 或 https:// 开头');
      }
      if (value !== current.hubUrl) patch.hubUrl = value;
    }
    if (tokenInput) {
      const value = tokenInput.value.trim();
      if (value !== current.hubToken) patch.hubToken = value;
    }
    if (Object.keys(patch).length > 0) await this.host.updateSettings(patch);
  }

  private async handleHubTest(): Promise<void> {
    if (this.hubBusy) return;
    this.hubPairError = null;
    this.hubBusy = 'test';
    this.hubTest = null;
    this.updateHubFeedback();
    try {
      await this.syncHubInputs();
      if (!this.host.testHubConnection) throw new Error('当前环境不支持测试连接');
      const info = await this.host.testHubConnection();
      this.hubTest = { ok: true, text: describeHubConnection(info) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.hubTest = { ok: false, text: `连接失败：${message}` };
    } finally {
      this.hubBusy = null;
      this.updateHubFeedback();
    }
  }

  private async handleHubCreatePairCode(): Promise<void> {
    if (this.hubBusy) return;
    this.hubBusy = 'pair';
    this.hubPairCode = null;
    this.hubPairError = null;
    this.updateHubFeedback();
    try {
      await this.syncHubInputs();
      if (!this.host.createPairingCode) throw new Error('当前环境不支持生成配对码');
      this.hubPairCode = await this.host.createPairingCode();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.hubPairError = `生成配对码失败：${message}`;
    } finally {
      this.hubBusy = null;
      this.updateHubFeedback();
    }
  }

  /** 更新 Hub 连接测试结果与一次性配对码区域（局部刷新，避免整页重绘丢失滚动位置）。 */
  private updateHubFeedback(): void {
    const box = this.containerEl.querySelector('[data-role="hub-feedback"]') as HTMLElement | null;
    if (!box) return;
    const doc = box.ownerDocument ?? document;
    box.replaceChildren();
    const testBtn = this.containerEl.querySelector<HTMLButtonElement>('[data-action="hub-test-connection"]');
    const pairBtn = this.containerEl.querySelector<HTMLButtonElement>('[data-action="hub-create-pair-code"]');
    if (testBtn) {
      testBtn.disabled = this.hubBusy !== null;
      testBtn.textContent = this.hubBusy === 'test' ? '测试中…' : '测试连接';
    }
    if (pairBtn) {
      pairBtn.disabled = this.hubBusy !== null;
      pairBtn.textContent = this.hubBusy === 'pair' ? '生成中…' : '生成配对码';
    }
    if (this.hubBusy === 'test') {
      box.appendChild(make(doc, 'div', 'pfc-hub-feedback', '正在测试连接…'));
    } else if (this.hubTest) {
      const res = make(doc, 'div', `pfc-hub-feedback ${this.hubTest.ok ? 'is-ok' : 'is-error'}`, this.hubTest.text);
      res.setAttribute('data-role', 'hub-test-result');
      res.setAttribute('role', 'status');
      box.appendChild(res);
    }
    if (this.hubBusy === 'pair') {
      box.appendChild(make(doc, 'div', 'pfc-hub-feedback', '正在生成 6 位配对码…'));
    } else if (this.hubPairError) {
      const err = make(doc, 'div', 'pfc-hub-feedback is-error', this.hubPairError);
      err.setAttribute('data-role', 'hub-pair-error');
      err.setAttribute('role', 'status');
      box.appendChild(err);
    } else if (this.hubPairCode) {
      const card = make(doc, 'div', 'pfc-hub-pair');
      card.setAttribute('data-role', 'hub-pair-result');
      card.appendChild(make(doc, 'div', 'pfc-hub-pair__title', '一次性配对码（10 分钟内有效）'));
      const code = make(doc, 'div', 'pfc-hub-pair__code', this.hubPairCode.code);
      code.setAttribute('data-role', 'hub-pair-code');
      card.appendChild(code);
      card.appendChild(
        make(
          doc,
          'div',
          'pfc-hub-pair__meta',
          `有效期至 ${formatPairCodeExpiry(this.hubPairCode.expiresAt)} · 只能使用一次，生成新码后本码立即失效`,
        ),
      );
      card.appendChild(
        make(
          doc,
          'div',
          'pfc-hub-pair__hint',
          '在 Windows 桌面程序「配对码」输入，或 Android App「设置 → 6 位配对码」输入，设备会立即出现在左下角「设备在线」列表中。',
        ),
      );
      box.appendChild(card);
    }
  }

  private async handleWereadSaveAndTest(): Promise<void> {
    if (this.wereadBusy) return;
    this.wereadBusy = 'test';
    this.wereadResult = null;
    this.updateWereadFeedback();
    try {
      await this.syncHubInputs();
      const input = this.containerEl.querySelector<HTMLInputElement>('[data-role="weread-api-key"]');
      const key = String(input?.value ?? '').trim();
      if (key && (key.length < 8 || /\s/.test(key))) throw new Error('微信读书 API Key 格式不合法（至少 8 位且不含空白）');
      if (!this.host.wereadSaveAndTest) throw new Error('当前环境不支持测试微信读书连接');
      const res = await this.host.wereadSaveAndTest(key);
      if (key && input) input.value = '';
      this.wereadResult = { ok: true, text: res.message || '微信读书连接成功' };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.wereadResult = { ok: false, text: `微信读书连接失败：${message}` };
    } finally {
      this.wereadBusy = null;
      this.updateWereadFeedback();
    }
  }

  private async handleWereadSync(): Promise<void> {
    if (this.wereadBusy) return;
    this.wereadBusy = 'sync';
    this.wereadResult = null;
    this.updateWereadFeedback();
    try {
      await this.syncHubInputs();
      if (!this.host.wereadSync) throw new Error('当前环境不支持同步微信读书');
      const res = await this.host.wereadSync(7);
      this.wereadResult = { ok: true, text: `已同步微信读书：${res.message || `近 ${res.days} 天阅读 ${res.days_read} 天`}` };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.wereadResult = { ok: false, text: `微信读书同步失败：${message}` };
    } finally {
      this.wereadBusy = null;
      this.updateWereadFeedback();
    }
  }

  /** 局部刷新微信读书按钮与结果，不重绘整个设置页（避免丢失 Key 输入与滚动位置）。 */
  private updateWereadFeedback(): void {
    const box = this.containerEl.querySelector('[data-role="weread-feedback"]') as HTMLElement | null;
    const testBtn = this.containerEl.querySelector<HTMLButtonElement>('[data-action="weread-save-test"]');
    const syncBtn = this.containerEl.querySelector<HTMLButtonElement>('[data-action="weread-sync"]');
    if (testBtn) {
      testBtn.disabled = this.wereadBusy !== null;
      testBtn.textContent = this.wereadBusy === 'test' ? '连接中…' : '保存并测试';
    }
    if (syncBtn) {
      syncBtn.disabled = this.wereadBusy !== null;
      syncBtn.textContent = this.wereadBusy === 'sync' ? '同步中…' : '立即同步';
    }
    if (!box) return;
    const doc = box.ownerDocument ?? document;
    box.replaceChildren();
    if (this.wereadBusy === 'test') {
      box.appendChild(make(doc, 'div', 'pfc-hub-feedback', '正在保存并测试微信读书连接…'));
    } else if (this.wereadBusy === 'sync') {
      box.appendChild(make(doc, 'div', 'pfc-hub-feedback', '正在同步近 7 天微信读书阅读记录…'));
    } else if (this.wereadResult) {
      const res = make(doc, 'div', `pfc-hub-feedback ${this.wereadResult.ok ? 'is-ok' : 'is-error'}`, this.wereadResult.text);
      res.setAttribute('data-role', 'weread-result');
      res.setAttribute('role', 'status');
      box.appendChild(res);
    }
  }

  /** 模型下拉变更：选具体模型即保存；选「自定义模型…」则显示文本输入等待手填。 */
  private async handleAiModelSelectChange(select: HTMLSelectElement): Promise<void> {
    const key = select.dataset.modelSelect;
    if (key !== 'aiModelFast' && key !== 'aiModelSmart') return;
    const wrap = select.closest('.pfc-ai-model-control');
    const custom = wrap?.querySelector<HTMLInputElement>('[data-role="ai-model-custom"]') ?? null;
    if (select.value === AI_MODEL_CUSTOM_VALUE) {
      if (custom) {
        custom.hidden = false;
        if (!custom.value.trim()) custom.value = key === 'aiModelFast' ? 'gpt-4o-mini' : 'gpt-4o';
        custom.focus();
      }
      return;
    }
    const value = select.value.trim();
    if (!value) return;
    if (custom) {
      custom.value = value;
      custom.hidden = true;
    }
    try {
      await this.host.updateSettings({ [key]: value } as Partial<PfcSettings>);
      this.clearAiTestResults();
      this.setStatus('已保存并生效');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.setStatus(`保存失败：${message}`, true);
    }
  }

  /** 把 AI 输入框里尚未失焦保存的地址/Key/模型/推理强度同步到设置，确保点按钮时用的是当前输入。 */
  private async syncAiInputs(): Promise<void> {
    const urlInput = this.containerEl.querySelector('[data-setting="aiBaseUrl"]') as HTMLInputElement | null;
    const keyInput = this.containerEl.querySelector('[data-setting="aiApiKey"]') as HTMLInputElement | null;
    const current = this.host.getSettings();
    const patch: Partial<PfcSettings> = {};
    if (urlInput) {
      const value = urlInput.value.trim().replace(/\/+$/, '');
      if (!value) throw new Error('请先填写 AI 接口地址');
      if (!/^https?:\/\//i.test(value)) throw new Error('AI 接口地址需以 http:// 或 https:// 开头');
      if (value !== current.aiBaseUrl) patch.aiBaseUrl = value;
    }
    if (keyInput) {
      const value = keyInput.value.trim();
      if (value !== current.aiApiKey) patch.aiApiKey = value;
    }
    for (const kind of ['Fast', 'Smart'] as const) {
      const select = this.containerEl.querySelector(`[data-model-select="aiModel${kind}"]`) as HTMLSelectElement | null;
      const custom = this.containerEl.querySelector(
        `[data-role="ai-model-custom"][data-setting="aiModel${kind}"]`,
      ) as HTMLInputElement | null;
      if (select) {
        const model = select.value === AI_MODEL_CUSTOM_VALUE || !custom?.hidden
          ? String(custom?.value ?? '').trim()
          : select.value.trim();
        if (!model) throw new Error(kind === 'Fast' ? '请先填写快速模型' : '请先填写智能模型');
        const settingKey = kind === 'Fast' ? 'aiModelFast' : 'aiModelSmart';
        if (model !== current[settingKey]) patch[settingKey] = model;
      }
      const reasoning = this.containerEl.querySelector(`[data-setting="aiReasoningEffort${kind}"]`) as HTMLSelectElement | null;
      if (reasoning && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(reasoning.value)) {
        const settingKey = kind === 'Fast' ? 'aiReasoningEffortFast' : 'aiReasoningEffortSmart';
        if (reasoning.value !== current[settingKey]) {
          (patch as Record<string, unknown>)[settingKey] = reasoning.value;
        }
      }
    }
    if (Object.keys(patch).length > 0) await this.host.updateSettings(patch);
  }

  private clearAiTestResults(): void {
    this.aiTestResults = { fast: null, smart: null };
    this.updateAiTestFeedback();
  }

  private updateAiTestFeedback(kind?: 'fast' | 'smart'): void {
    const kinds: ('fast' | 'smart')[] = kind ? [kind] : ['fast', 'smart'];
    for (const k of kinds) {
      const btn = this.containerEl.querySelector<HTMLButtonElement>(`[data-action="ai-test-model"][data-test-model="${k}"]`);
      const status = this.containerEl.querySelector<HTMLElement>(`[data-role="ai-test-status-${k}"]`);
      if (btn) {
        btn.disabled = this.aiTestBusy[k];
        btn.textContent = this.aiTestBusy[k] ? '测试中…' : '发送 hi 测试';
      }
      if (!status) continue;
      status.classList.remove('is-ok', 'is-error');
      if (this.aiTestBusy[k]) {
        status.textContent = '正在发送 hi…';
      } else if (this.aiTestResults[k]) {
        status.textContent = this.aiTestResults[k]!.text;
        status.classList.add(this.aiTestResults[k]!.ok ? 'is-ok' : 'is-error');
      } else {
        status.textContent = '';
      }
    }
  }

  private async handleAiTestModel(kind: 'fast' | 'smart'): Promise<void> {
    if (this.aiTestBusy[kind]) return;
    this.aiTestBusy[kind] = true;
    this.aiTestResults[kind] = null;
    this.updateAiTestFeedback(kind);
    try {
      await this.syncAiInputs();
      if (!this.host.testAiModel) throw new Error('当前环境不支持发送 hi 测试');
      const s = this.host.getSettings();
      const model = (kind === 'fast' ? s.aiModelFast : s.aiModelSmart).trim();
      const reasoningEffort = kind === 'fast'
        ? (s.aiReasoningEffortFast ?? 'default')
        : (s.aiReasoningEffortSmart ?? 'default');
      const res = await this.host.testAiModel({ model, reasoningEffort });
      const meta = reasoningEffort === 'default' ? '' : ` · ${reasoningEffort}`;
      this.aiTestResults[kind] = {
        ok: true,
        text: `hi → ${res.reply || '（空回复）'}（${res.model}${meta}，${res.latencyMs}ms）`,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.aiTestResults[kind] = { ok: false, text: `测试失败：${message}` };
    } finally {
      this.aiTestBusy[kind] = false;
      this.updateAiTestFeedback(kind);
    }
  }

  private async handleAiFetchModels(): Promise<void> {
    if (this.aiModelsBusy) return;
    this.aiModelsBusy = true;
    this.aiModels = [];
    this.aiModelsNotice = null;
    this.aiModelsError = null;
    this.updateAiModelsFeedback();
    try {
      await this.syncAiInputs();
      if (!this.host.listAiModels) throw new Error('当前环境不支持获取模型列表');
      const models = (await this.host.listAiModels())
        .map((id) => String(id ?? '').trim())
        .filter((id) => id !== '');
      this.aiModels = Array.from(new Set(models));
      if (this.aiModels.length === 0) throw new Error('接口未返回可用模型，可手动输入模型名');
      this.aiModelsNotice = `已获取 ${this.aiModels.length} 个模型，可在下方选择`;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.aiModelsError = /^获取模型列表/.test(message) ? message : `获取模型列表失败：${message}`;
    } finally {
      this.aiModelsBusy = false;
      this.updateAiModelsFeedback();
    }
  }

  /** 局部刷新模型获取按钮、状态与两个模型下拉选项，避免整页重绘丢失滚动位置。 */
  private updateAiModelsFeedback(): void {
    const status = this.containerEl.querySelector('[data-role="ai-models-status"]') as HTMLElement | null;
    const btn = this.containerEl.querySelector<HTMLButtonElement>('[data-action="ai-fetch-models"]');
    if (btn) {
      btn.disabled = this.aiModelsBusy;
      btn.textContent = this.aiModelsBusy ? '获取中…' : '获取模型列表';
    }
    if (status) {
      status.classList.remove('is-ok', 'is-error');
      if (this.aiModelsBusy) {
        status.textContent = '正在获取模型列表…';
      } else if (this.aiModelsError) {
        status.textContent = this.aiModelsError;
        status.classList.add('is-error');
      } else if (this.aiModelsNotice) {
        status.textContent = this.aiModelsNotice;
        status.classList.add('is-ok');
      } else {
        status.textContent = '';
      }
    }
    const selects = Array.from(this.containerEl.querySelectorAll<HTMLSelectElement>('[data-model-select]'));
    for (const select of selects) {
      const wrap = select.closest('.pfc-ai-model-control');
      const custom = wrap?.querySelector<HTMLInputElement>('[data-role="ai-model-custom"]') ?? null;
      if (!custom) continue;
      const showCustom = select.value === AI_MODEL_CUSTOM_VALUE || !custom.hidden;
      const current = custom.value.trim() || (select.value !== AI_MODEL_CUSTOM_VALUE ? select.value.trim() : '');
      this.fillModelSelect(select, custom, current, showCustom);
    }
  }

  private readPatchFromControl(key: string, target: HTMLInputElement | HTMLSelectElement): Partial<PfcSettings> | null {
    if (key === 'taskFilePath') {
      const value = target.value.trim();
      if (!value) {
        this.setStatus('保存失败：任务文件路径不能为空', true);
        return null;
      }
      return { taskFilePath: value };
    }
    if (key === 'defaultProject') {
      const value = target.value.trim();
      return { defaultProject: value === '' ? null : value };
    }
    if (key === 'addToBottom') {
      return { addToBottom: target.value === 'bottom' };
    }
    if (key === 'defaultScope') {
      if (!(DEFAULT_SCOPE_VALUES as readonly string[]).includes(target.value)) return null;
      return { defaultScope: target.value as PfcSettings['defaultScope'] };
    }
    if (key === 'confirmDelete') {
      return { confirmDelete: (target as HTMLInputElement).checked };
    }
    if (key === 'dayBoundary') {
      if (!isValidDayBoundary(target.value)) {
        this.setStatus('保存失败：日界线格式需为 HH:MM（如 04:00）', true);
        return null;
      }
      return { dayBoundary: target.value };
    }
    if (key === 'dailyCapacityMinutes') {
      const n = Number(target.value);
      if (!Number.isFinite(n) || n < DAILY_CAPACITY_MIN || n > DAILY_CAPACITY_MAX) {
        this.setStatus(`保存失败：每日可用时长需在 ${DAILY_CAPACITY_MIN}–${DAILY_CAPACITY_MAX} 分钟`, true);
        return null;
      }
      return { dailyCapacityMinutes: clampDailyCapacity(n) };
    }
    if (key === 'weekStartsOn') {
      return { weekStartsOn: target.value === '0' ? 0 : 1 };
    }
    if (key === 'sidebarWidth') {
      const n = Number(target.value);
      if (!Number.isFinite(n) || n < SIDEBAR_WIDTH_MIN || n > SIDEBAR_WIDTH_MAX) {
        this.setStatus(`保存失败：侧栏宽度需在 ${SIDEBAR_WIDTH_MIN}–${SIDEBAR_WIDTH_MAX}px`, true);
        return null;
      }
      return { sidebarWidth: clampSidebarWidth(n) };
    }
    if (key === 'worklogMinMinutes') {
      const n = Number(target.value);
      if (!Number.isFinite(n) || n < 0 || n > 240) {
        this.setStatus('保存失败：工作日志最小计入需在 0–240 分钟', true);
        return null;
      }
      return { worklogMinMinutes: Math.round(n) };
    }
    if (key === 'finishDayArchiveDone') {
      return { finishDayArchiveDone: (target as HTMLInputElement).checked };
    }
    if (key === 'showLunarCalendar') {
      return { showLunarCalendar: (target as HTMLInputElement).checked };
    }
    if (key === 'showDailyRepeatInMonth') {
      return { showDailyRepeatInMonth: (target as HTMLInputElement).checked };
    }
    if (key === 'hubUrl') {
      const value = target.value.trim().replace(/\/+$/, '');
      if (value !== '' && !/^https?:\/\//i.test(value)) {
        this.setStatus('保存失败：Hub 地址需以 http:// 或 https:// 开头', true);
        return null;
      }
      return { hubUrl: value };
    }
    if (key === 'hubToken') {
      return { hubToken: target.value.trim() };
    }
    if (key === 'traceFolder') {
      const value = target.value.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '');
      if (!value) {
        this.setStatus('保存失败：归档目录不能为空', true);
        return null;
      }
      return { traceFolder: value };
    }
    if (key === 'hubAutoArchive') {
      return { hubAutoArchive: (target as HTMLInputElement).checked };
    }
    if (key === 'hubAutoSync') {
      return { hubAutoSync: (target as HTMLInputElement).checked };
    }
    if (key === 'aiEnabled') {
      return { aiEnabled: (target as HTMLInputElement).checked };
    }
    if (key === 'aiBaseUrl') {
      const value = target.value.trim().replace(/\/+$/, '');
      if (value !== '' && !/^https?:\/\//i.test(value)) {
        this.setStatus('保存失败：AI 接口地址需以 http:// 或 https:// 开头', true);
        return null;
      }
      return { aiBaseUrl: value };
    }
    if (key === 'aiApiKey') {
      return { aiApiKey: target.value.trim() };
    }
    if (key === 'aiModelFast') {
      const value = target.value.trim();
      if (!value) {
        this.setStatus('保存失败：快速模型不能为空', true);
        return null;
      }
      return { aiModelFast: value };
    }
    if (key === 'aiModelSmart') {
      const value = target.value.trim();
      if (!value) {
        this.setStatus('保存失败：智能模型不能为空', true);
        return null;
      }
      return { aiModelSmart: value };
    }
    if (key === 'aiReasoningEffortFast' || key === 'aiReasoningEffortSmart' || key === 'aiReasoningEffort') {
      if (!(AI_REASONING_EFFORT_VALUES as readonly string[]).includes(target.value)) return null;
      return { [key]: target.value as AiReasoningEffort } as Partial<PfcSettings>;
    }
    if (key === 'aiDailyBudget') {
      const n = Number(target.value);
      if (!Number.isFinite(n) || n < 1 || n > 200) {
        this.setStatus('保存失败：每日 AI 预算需在 1–200 次', true);
        return null;
      }
      return { aiDailyBudget: Math.round(n) };
    }
    if (key === 'profileKnowledgeFolders') {
      return { profileKnowledgeFolders: target.value.replace(/\r\n?/g, '\n').trim().slice(0, 600) };
    }
    return null;
  }

  private collectAllSettings(): Partial<PfcSettings> {
    const q = <T extends Element>(key: string): T | null =>
      this.containerEl.querySelector(`[data-setting="${key}"]`) as T | null;
    const path = q<HTMLInputElement>('taskFilePath');
    const project = q<HTMLInputElement>('defaultProject');
    const addPos = q<HTMLSelectElement>('addToBottom');
    const scope = q<HTMLSelectElement>('defaultScope');
    const confirm = q<HTMLInputElement>('confirmDelete');
    const boundary = q<HTMLInputElement>('dayBoundary');
    const capacity = q<HTMLInputElement>('dailyCapacityMinutes');
    const weekStart = q<HTMLSelectElement>('weekStartsOn');
    const sidebarWidth = q<HTMLInputElement>('sidebarWidth');
    const archiveDone = q<HTMLInputElement>('finishDayArchiveDone');
    const showLunar = q<HTMLInputElement>('showLunarCalendar');
    const showDailyRepeat = q<HTMLInputElement>('showDailyRepeatInMonth');
    const worklogMin = q<HTMLInputElement>('worklogMinMinutes');
    const hubUrl = q<HTMLInputElement>('hubUrl');
    const hubToken = q<HTMLInputElement>('hubToken');
    const traceFolder = q<HTMLInputElement>('traceFolder');
    const hubAutoArchive = q<HTMLInputElement>('hubAutoArchive');
    const hubAutoSync = q<HTMLInputElement>('hubAutoSync');
    const aiEnabled = q<HTMLInputElement>('aiEnabled');
    const aiBaseUrl = q<HTMLInputElement>('aiBaseUrl');
    const aiApiKey = q<HTMLInputElement>('aiApiKey');
    const aiModelFast = q<HTMLInputElement>('aiModelFast');
    const aiModelSmart = q<HTMLInputElement>('aiModelSmart');
    const aiReasoningEffortFast = q<HTMLSelectElement>('aiReasoningEffortFast');
    const aiReasoningEffortSmart = q<HTMLSelectElement>('aiReasoningEffortSmart');
    const aiDailyBudget = q<HTMLInputElement>('aiDailyBudget');
    const profileKnowledgeFolders = q<HTMLInputElement>('profileKnowledgeFolders');
    const patch: Partial<PfcSettings> = {};
    if (path) {
      if (!path.value.trim()) throw new Error('任务文件路径不能为空');
      patch.taskFilePath = path.value.trim();
    }
    if (project) patch.defaultProject = project.value.trim() === '' ? null : project.value.trim();
    if (addPos) patch.addToBottom = addPos.value === 'bottom';
    if (scope && (DEFAULT_SCOPE_VALUES as readonly string[]).includes(scope.value)) {
      patch.defaultScope = scope.value as PfcSettings['defaultScope'];
    }
    if (confirm) patch.confirmDelete = confirm.checked;
    if (boundary) {
      if (!isValidDayBoundary(boundary.value)) throw new Error('日界线格式需为 HH:MM（如 04:00）');
      patch.dayBoundary = boundary.value;
    }
    if (capacity) {
      const n = Number(capacity.value);
      if (!Number.isFinite(n) || n < DAILY_CAPACITY_MIN || n > DAILY_CAPACITY_MAX) {
        throw new Error(`每日可用时长需在 ${DAILY_CAPACITY_MIN}–${DAILY_CAPACITY_MAX} 分钟`);
      }
      patch.dailyCapacityMinutes = clampDailyCapacity(n);
    }
    if (weekStart) patch.weekStartsOn = weekStart.value === '0' ? 0 : 1;
    if (sidebarWidth) {
      const n = Number(sidebarWidth.value);
      if (!Number.isFinite(n) || n < SIDEBAR_WIDTH_MIN || n > SIDEBAR_WIDTH_MAX) {
        throw new Error(`侧栏宽度需在 ${SIDEBAR_WIDTH_MIN}–${SIDEBAR_WIDTH_MAX}px`);
      }
      patch.sidebarWidth = clampSidebarWidth(n);
    }
    if (archiveDone) patch.finishDayArchiveDone = archiveDone.checked;
    if (showLunar) patch.showLunarCalendar = showLunar.checked;
    if (showDailyRepeat) patch.showDailyRepeatInMonth = showDailyRepeat.checked;
    if (worklogMin) {
      const n = Number(worklogMin.value);
      if (!Number.isFinite(n) || n < 0 || n > 240) throw new Error('工作日志最小计入需在 0–240 分钟');
      patch.worklogMinMinutes = Math.round(n);
    }
    if (hubUrl) {
      const value = hubUrl.value.trim().replace(/\/+$/, '');
      if (value !== '' && !/^https?:\/\//i.test(value)) throw new Error('Hub 地址需以 http:// 或 https:// 开头');
      patch.hubUrl = value;
    }
    if (hubToken) patch.hubToken = hubToken.value.trim();
    if (traceFolder) {
      const value = traceFolder.value.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+$/, '');
      if (!value) throw new Error('归档目录不能为空');
      patch.traceFolder = value;
    }
    if (hubAutoArchive) patch.hubAutoArchive = hubAutoArchive.checked;
    if (hubAutoSync) patch.hubAutoSync = hubAutoSync.checked;
    if (aiEnabled) patch.aiEnabled = aiEnabled.checked;
    if (aiBaseUrl) {
      const value = aiBaseUrl.value.trim().replace(/\/+$/, '');
      if (value !== '' && !/^https?:\/\//i.test(value)) throw new Error('AI 接口地址需以 http:// 或 https:// 开头');
      patch.aiBaseUrl = value;
    }
    if (aiApiKey) patch.aiApiKey = aiApiKey.value.trim();
    if (aiModelFast) {
      if (!aiModelFast.value.trim()) throw new Error('快速模型不能为空');
      patch.aiModelFast = aiModelFast.value.trim();
    }
    if (aiModelSmart) {
      if (!aiModelSmart.value.trim()) throw new Error('智能模型不能为空');
      patch.aiModelSmart = aiModelSmart.value.trim();
    }
    if (aiReasoningEffortFast && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(aiReasoningEffortFast.value)) {
      patch.aiReasoningEffortFast = aiReasoningEffortFast.value as AiReasoningEffort;
    }
    if (aiReasoningEffortSmart && (AI_REASONING_EFFORT_VALUES as readonly string[]).includes(aiReasoningEffortSmart.value)) {
      patch.aiReasoningEffortSmart = aiReasoningEffortSmart.value as AiReasoningEffort;
    }
    if (aiDailyBudget) {
      const n = Number(aiDailyBudget.value);
      if (!Number.isFinite(n) || n < 1 || n > 200) throw new Error('每日 AI 预算需在 1–200 次');
      patch.aiDailyBudget = Math.round(n);
    }
    if (profileKnowledgeFolders) {
      patch.profileKnowledgeFolders = profileKnowledgeFolders.value.replace(/\r\n?/g, '\n').trim().slice(0, 600);
    }
    // 嵌套分组（专注/提醒/短语法等）从当前设置出发叠加 DOM 控件值
    const current = this.host.getSettings() as unknown as Record<string, unknown>;
    const nestedPatch: Record<string, Record<string, unknown>> = {};
    for (const el of Array.from(this.containerEl.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-nested]'))) {
      const n = this.readNestedControl(el);
      if (!n) continue;
      const base = nestedPatch[n.section] ?? {
        ...((current[n.section] && typeof current[n.section] === 'object') ? (current[n.section] as Record<string, unknown>) : {}),
      };
      base[n.field] = n.value;
      nestedPatch[n.section] = base;
    }
    for (const [sec, obj] of Object.entries(nestedPatch)) {
      (patch as Record<string, unknown>)[sec] = obj;
    }
    return patch;
  }
}