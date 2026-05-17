import { App, Modal, Notice, moment } from 'obsidian';
import { IEbbinghausPlugin, ReviewTask, ComplexityLevel, DEFAULT_COMPLEXITY_CONFIGS, COMPLEXITY_LABELS } from '../types';
import { parseAndValidateIntervals, setCssProps, showConfirm } from '../utils';
import { getRootBookDefaultTag } from '../utils/outline';
import { deduplicateTaskDates } from '../utils/round-manager';
import { TaskPreviewModal } from './task-preview-modal';

export class OutlineAddTaskModal extends Modal {
    plugin: IEbbinghausPlugin;
    nodeId: string;
    nodeName: string;
    nodePath: string;
    onComplete?: () => void;

    constructor(app: App, plugin: IEbbinghausPlugin, nodeId: string, nodeName: string, nodePath: string, onComplete?: () => void) {
        super(app);
        this.plugin = plugin;
        this.nodeId = nodeId;
        this.nodeName = nodeName;
        this.nodePath = nodePath;
        this.onComplete = onComplete;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('ebb-outline-add-modal');

        contentEl.createEl('h3', { text: `📝 为「${this.nodeName}」添加复习计划` });
        const pathEl = contentEl.createEl('p', {
            text: `路径：${this.nodePath}`,
            cls: 'ebb-outline-add-path'
        });
        setCssProps(pathEl, { color: 'var(--text-faint)', fontSize: '0.8em', marginBottom: '14px' });

        const form = contentEl.createDiv({ cls: 'ebb-outline-add-form' });

        const nameRow = form.createDiv({ cls: 'ebb-outline-add-row' });
        nameRow.createEl('label', { text: '名称:' });
        const nameInput = nameRow.createEl('input', { type: 'text' });
        nameInput.value = this.nodeName;
        setCssProps(nameInput, { width: '100%' });

        const defaultTag = getRootBookDefaultTag(this.plugin.settings.outlineNodes, this.nodeId);
        const tagRow = form.createDiv({ cls: 'ebb-outline-add-row' });
        tagRow.createEl('label', { text: '🏷️ 标签:' });
        const tagInput = tagRow.createEl('input', { type: 'text' });
        tagInput.value = defaultTag;
        setCssProps(tagInput, { width: '100%' });
        tagInput.placeholder = '可选，用于分类和筛选';

        const compRow = form.createDiv({ cls: 'ebb-outline-add-row' });
        compRow.createEl('label', { text: '🎯 复杂度:' });
        const compSelect = compRow.createEl('select');
        setCssProps(compSelect, { flex: '1', fontSize: '0.9em' });
        (['easy', 'normal', 'hard'] as ComplexityLevel[]).forEach(lvl => {
            const info = COMPLEXITY_LABELS[lvl];
            const opt = compSelect.createEl('option', { value: lvl, text: `${info.emoji} ${info.name}` });
            if (lvl === 'normal') (opt as HTMLOptionElement).selected = true;
        });

        const dateRow = form.createDiv({ cls: 'ebb-outline-add-row' });
        dateRow.createEl('label', { text: '起始日期:' });
        const dateInput = dateRow.createEl('input', { type: 'date' });
        dateInput.value = moment().format('YYYY-MM-DD');

        const intervalRow = form.createDiv({ cls: 'ebb-outline-add-row' });
        intervalRow.createEl('label', { text: '间隔天数:' });
        const intervalInput = intervalRow.createEl('input', { type: 'text' });
        const normalCfg = (this.plugin.settings.complexityConfigs || DEFAULT_COMPLEXITY_CONFIGS).normal;
        intervalInput.value = normalCfg.intervals.join(', ');
        setCssProps(intervalInput, { width: '100%' });
        intervalInput.placeholder = '1, 2, 4, 7, 15, 30, 60';

        let userModifiedInterval = false;
        intervalInput.addEventListener('input', () => { userModifiedInterval = true; });

        compSelect.onchange = async () => {
            const lvl = compSelect.value as ComplexityLevel;
            const configs = this.plugin.settings.complexityConfigs || DEFAULT_COMPLEXITY_CONFIGS;
            const cfg = configs[lvl] || DEFAULT_COMPLEXITY_CONFIGS[lvl];
            const newIntervals = cfg.intervals;
            if (userModifiedInterval) {
                const currentVal = intervalInput.value.trim();
                if (currentVal && currentVal !== newIntervals.join(', ')) {
                    const shouldOverwrite = await showConfirm(this.app, '间隔已被手动修改，是否覆盖为推荐间隔？');
                    if (!shouldOverwrite) return;
                }
            }
            intervalInput.value = newIntervals.join(', ');
            userModifiedInterval = false;
        };

        const hintRow = form.createDiv({ cls: 'ebb-outline-add-hint' });
        const hintSpan = hintRow.createEl('span', { text: '💡 选择复杂度后自动调整轮次和间隔，也可手动修改' });
        setCssProps(hintSpan, { fontSize: '0.78em', color: 'var(--text-faint)', marginTop: '4px', display: 'block' });

        const btnBar = form.createDiv({ cls: 'ebb-outline-add-btns' });

        const previewBtn = btnBar.createEl('button', { text: '📊 预览' });
        previewBtn.onclick = () => {
            const topicName = nameInput.value.trim();
            if (!topicName) { new Notice('⚠️ 请输入名称'); return; }

            const startDate = dateInput.value || moment().format('YYYY-MM-DD');
            const intervals = parseAndValidateIntervals(intervalInput.value);
            if (!intervals || intervals.length === 0) {
                new Notice('⚠️ 间隔天数格式不正确，请输入非递减的正整数（如 1, 1, 2, 4, 7, 15）');
                return;
            }
            this.close();
            new TaskPreviewModal(this.app, this.plugin, topicName, tagInput.value.trim() || '', intervals, startDate, compSelect.value as ComplexityLevel, this.nodeId)
                .withOnConfirm(async () => { if (this.onComplete) await this.onComplete(); })
                .open();
        };

        const cancelBtn = btnBar.createEl('button', { text: '取消' });
        cancelBtn.onclick = () => this.close();

        const confirmBtn = btnBar.createEl('button', { cls: 'mod-cta', text: '✅ 确认生成' });
        confirmBtn.onclick = async () => {
            const topicName = nameInput.value.trim();
            if (!topicName) { new Notice('⚠️ 请输入名称'); return; }

            const existingTasks = this.plugin.settings.tasks.filter(t => t.outlineNodeId === this.nodeId && t.topicName === topicName);
            if (existingTasks.length > 0) {
                new Notice(`⚠️ 「${topicName}」已存在，共 ${existingTasks.length} 轮任务，请勿重复添加`);
                return;
            }

            const startDate = dateInput.value || moment().format('YYYY-MM-DD');
            const intervals = parseAndValidateIntervals(intervalInput.value);
            if (!intervals || intervals.length === 0) {
                new Notice('⚠️ 间隔天数格式不正确，请输入非递减的正整数（如 1, 1, 2, 4, 7, 15）');
                return;
            }

            const tagValue = tagInput.value.trim() || undefined;
            const selectedComplexity = compSelect.value as ComplexityLevel;
            const rawTasks: ReviewTask[] = intervals.map((days, idx) => ({
                id: `task-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
                topicName,
                dueDate: moment(startDate).add(days, 'days').format('YYYY-MM-DD'),
                isCompleted: false,
                tag: tagValue,
                outlineNodeId: this.nodeId,
                complexity: selectedComplexity,
                smStatus: 'scheduled'
            }));
            const newTasks = deduplicateTaskDates(rawTasks, this.plugin.settings.tasks);

            this.plugin.settings.tasks.push(...newTasks);
            await this.plugin.saveSettings();
            new Notice(`✅ 已为「${topicName}」生成 ${newTasks.length} 个复习任务`);
            this.onComplete?.();
            this.close();
        };
    }

    onClose() {
        this.contentEl.empty();
    }
}
