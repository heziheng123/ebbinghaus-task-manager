import { App, Modal, Notice, moment } from 'obsidian';
import { IEbbinghausPlugin, ReviewTask, ComplexityLevel, DEFAULT_COMPLEXITY_CONFIGS, COMPLEXITY_LABELS } from '../types';
import { parseAndValidateIntervals, sanitizeTopicName, setCssProps, showConfirm } from '../utils';
import { deduplicateTaskDates } from '../utils/round-manager';
import { TaskPreviewModal } from './task-preview-modal';

export interface AddContentModalInitialValues {
    topicName?: string;
    tag?: string;
    dateStr?: string;
    intervals?: string;
    complexity?: ComplexityLevel;
}

export class AddContentModal extends Modal {
    plugin: IEbbinghausPlugin;
    initialValues: AddContentModalInitialValues | null;

    constructor(app: App, plugin: IEbbinghausPlugin, initialValues?: AddContentModalInitialValues) {
        super(app);
        this.plugin = plugin;
        this.initialValues = initialValues || null;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.createEl('h2', { text: '记录新的学习内容' });

        const topicContainer = contentEl.createDiv();
        setCssProps(topicContainer.createEl('div', { text: '学习内容名称:' }), { marginBottom: '4px' });
        const topicInput = topicContainer.createEl('input', { type: 'text' });
        topicInput.placeholder = '例如：第一章概念...（最多100字）';
        setCssProps(topicInput, { width: '100%', marginBottom: '15px' });
        if (this.initialValues?.topicName) topicInput.value = this.initialValues.topicName;

        const tagContainer = contentEl.createDiv();
        setCssProps(tagContainer.createEl('div', { text: '分类标签 (选填):' }), { marginBottom: '4px' });
        const tagInput = tagContainer.createEl('input', { type: 'text' });
        tagInput.placeholder = '例如：考研、六级...';
        setCssProps(tagInput, { width: '100%', marginBottom: '15px' });
        if (this.initialValues?.tag) tagInput.value = this.initialValues.tag;

        const compContainer = contentEl.createDiv();
        setCssProps(compContainer.createEl('div', { text: '🎯 复杂度等级:' }), { marginBottom: '4px', fontSize: '0.9em' });
        const compSelect = compContainer.createEl('select');
        setCssProps(compSelect, { width: '100%', fontSize: '0.9em', marginBottom: '15px' });
        const initComp = this.initialValues?.complexity || 'normal';
        (['easy', 'normal', 'hard'] as ComplexityLevel[]).forEach(lvl => {
            const info = COMPLEXITY_LABELS[lvl];
            const opt = compSelect.createEl('option', { value: lvl, text: `${info.emoji} ${info.name}` });
            if (lvl === initComp) (opt as HTMLOptionElement).selected = true;
        });

        const dateContainer = contentEl.createDiv();
        setCssProps(dateContainer.createEl('div', { text: '学习日期:' }), { marginBottom: '4px' });
        const dateInput = dateContainer.createEl('input', { type: 'date' });
        dateInput.value = this.initialValues?.dateStr || moment().format('YYYY-MM-DD');
        setCssProps(dateInput, { width: '100%', marginBottom: '15px' });

        const intervalContainer = contentEl.createDiv();
        setCssProps(intervalContainer.createEl('div', { text: '针对该任务的复习间隔 (天):' }), { marginBottom: '4px' });
        const intervalInput = intervalContainer.createEl('input', { type: 'text' });
        const initIntervals = this.initialValues?.intervals;
        if (initIntervals) {
            intervalInput.value = initIntervals;
        } else {
            const configs = this.plugin.settings.complexityConfigs || DEFAULT_COMPLEXITY_CONFIGS;
            intervalInput.value = configs.normal.intervals.join(', ');
        }
        setCssProps(intervalInput, { width: '100%', marginBottom: '5px' });

        let userModifiedInterval = !!this.initialValues?.intervals;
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

        const hintDiv = intervalContainer.createEl('div', { text: '💡 选择复杂度后自动调整轮次和间隔，也可手动修改' });
        setCssProps(hintDiv, { fontSize: '0.78em', color: 'var(--text-faint)', marginBottom: '20px' });

        const btnRow = contentEl.createDiv({ cls: 'ebb-add-btn-row' });
        setCssProps(btnRow, { display: 'flex', gap: '8px' });

        const submitBtn = btnRow.createEl('button', { text: '预览复习计划', cls: 'mod-cta' });
        setCssProps(submitBtn, { flex: '1' });

        const quickAddBtn = btnRow.createEl('button', { text: '⚡ 直接入库', cls: 'ebb-quick-add-btn' });
        setCssProps(quickAddBtn, { flex: '1' });

        const doQuickAdd = async () => {
            const rawTopic = sanitizeTopicName(topicInput.value);
            const tag = tagInput.value.trim();
            const dateStr = dateInput.value;
            const customIntervalStr = intervalInput.value.trim();
            const selectedComplexity = compSelect.value as ComplexityLevel;

            if (!rawTopic) {
                new Notice('学习内容不能为空！');
                return;
            }
            if (!dateStr) {
                new Notice('请选择日期！');
                return;
            }

            const intervals = parseAndValidateIntervals(customIntervalStr);
            if (!intervals) {
                new Notice('间隔天数格式错误！请输入非递减的正整数（如 1, 1, 2, 4, 7, 15），用逗号分隔。');
                return;
            }

            const rawTasks: ReviewTask[] = intervals.map((interval, i) => ({
                id: `task-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
                topicName: rawTopic,
                dueDate: moment(dateStr).add(interval, 'days').format('YYYY-MM-DD'),
                isCompleted: false,
                tag: tag || undefined,
                complexity: selectedComplexity,
                smStatus: 'scheduled'
            }));
            const newTasks = deduplicateTaskDates(rawTasks, this.plugin.settings.tasks);

            this.plugin.settings.tasks.push(...newTasks);
            await this.plugin.saveSettings();
            this.close();
            new Notice(`⚡ 已直接入库「${rawTopic}」(${newTasks.length}轮复习)`);
        };

        quickAddBtn.onclick = doQuickAdd;

        submitBtn.onclick = () => {
            const rawTopic = sanitizeTopicName(topicInput.value);
            const tag = tagInput.value.trim();
            const dateStr = dateInput.value;
            const customIntervalStr = intervalInput.value.trim();
            const selectedComplexity = compSelect.value as ComplexityLevel;

            if (!rawTopic) {
                new Notice('学习内容不能为空！');
                return;
            }
            if (!dateStr) {
                new Notice('请选择日期！');
                return;
            }

            const intervals = parseAndValidateIntervals(customIntervalStr);
            if (!intervals) {
                new Notice('间隔天数格式错误！请输入非递减的正整数（如 1, 1, 2, 4, 7, 15），用逗号分隔。');
                return;
            }

            new TaskPreviewModal(this.app, this.plugin, rawTopic, tag, intervals, dateStr, selectedComplexity).open();
            this.close();
        };
    }

    onClose() { this.contentEl.empty(); }
}
