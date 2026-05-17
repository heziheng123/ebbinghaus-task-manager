import { App, Plugin, PluginSettingTab, Setting } from 'obsidian';
import { IEbbinghausPlugin, ComplexityConfigs, DEFAULT_COMPLEXITY_CONFIGS, ComplexityLevel, COMPLEXITY_LABELS } from './types';
import { setCssProps } from './utils';

export class EbbinghausSettingTab extends PluginSettingTab {
    plugin: IEbbinghausPlugin;

    constructor(app: App, plugin: IEbbinghausPlugin) {
        super(app, plugin as unknown as Plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: '艾宾浩斯复习任务管理器' });

        new Setting(containerEl)
            .setName('默认复习间隔 (天)')
            .setDesc('每次添加任务时默认填充的间隔天数（1-1825，逗号分隔）。')
            .addText(text => text
                .setPlaceholder('1, 2, 4, 7, 15')
                .setValue(this.plugin.settings.customIntervals)
                .onChange(async (value) => {
                    this.plugin.settings.customIntervals = value;
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: '📅 日记联动设置' });

        new Setting(containerEl)
            .setName('日记文件名格式')
            .setDesc('你使用的日记文件名格式。默认是 YYYY-MM-DD (例如 2023-10-01)。如果你用的是其他格式(如 YYYY年MM月DD日)，请在这里修改。')
            .addText(text => text
                .setPlaceholder('YYYY-MM-DD')
                .setValue(this.plugin.settings.dailyNoteFormat)
                .onChange(async (value) => {
                    this.plugin.settings.dailyNoteFormat = value || "YYYY-MM-DD";
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('插入的指定标题')
            .setDesc('一键导入时，任务会被插入到日记的这个标题下方。如果日记中没有该标题，会自动在文件末尾创建它。')
            .addText(text => text
                .setPlaceholder('### 今日复习')
                .setValue(this.plugin.settings.dailyNoteHeading)
                .onChange(async (value) => {
                    this.plugin.settings.dailyNoteHeading = value || "### 今日复习";
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: '⚖️ 负载均衡设置' });

        new Setting(containerEl)
            .setName('每日任务数上限')
            .setDesc('单日最多安排的复习任务数量（硬性上限，与积分制同时生效）。即使积分未超限，任务数达到此值后也不再向该日添加新任务。')
            .addSlider(slider => slider
                .setLimits(1, 20, 1)
                .setValue(this.plugin.settings.dailyTaskLimit || 3)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.dailyTaskLimit = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('每日积分上限')
            .setDesc('每日复习积分上限。数值越大表示每天能承受的任务量越多。建议 10-20 分。智能分散均以此为准。')
            .addSlider(slider => slider
                .setLimits(5, 100, 1)
                .setValue(this.plugin.settings.dailyPointLimit || 14)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.dailyPointLimit = value;
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: '🎯 复杂度配置' });
        const descEl = containerEl.createEl('p', {
            text: '每个复杂度等级同时决定：复习轮次、间隔序列、每轮积分权重。添加任务时选择复杂度后自动套用全部配置。',
        });
        setCssProps(descEl, { color: 'var(--text-muted)', fontSize: 'var(--font-ui-small)', marginBottom: '12px' });

        const configs = this.plugin.settings.complexityConfigs || DEFAULT_COMPLEXITY_CONFIGS;
        const levelKeys: ComplexityLevel[] = ['easy', 'normal', 'hard'];

        for (const lvl of levelKeys) {
            const info = COMPLEXITY_LABELS[lvl];
            const defaultCfg = DEFAULT_COMPLEXITY_CONFIGS[lvl];
            const currentCfg = configs[lvl] || defaultCfg;
            const currentIntervals = currentCfg.intervals || defaultCfg.intervals;
            const currentPoints = currentCfg.points || defaultCfg.points;

            const wrap = containerEl.createDiv({ cls: 'ebb-complexity-section' });
            setCssProps(wrap, { border: '1px solid var(--background-modifier-border)', borderRadius: '8px', padding: '12px', marginBottom: '12px' });
            const titleEl = wrap.createEl('div', { text: `${info.emoji} ${info.name}（${currentIntervals.length} 轮）` });
            setCssProps(titleEl, { fontWeight: '700', fontSize: '0.95em', color: 'var(--text-normal)', marginBottom: '4px' });
            const descInner = wrap.createEl('div', { text: info.desc });
            setCssProps(descInner, { fontSize: '0.78em', color: 'var(--text-faint)', marginBottom: '10px' });

            ((l: ComplexityLevel) => {
                new Setting(wrap)
                    .setName('间隔天数（逗号分隔）')
                    .setDesc(`默认: ${defaultCfg.intervals.join(', ')}。修改后即时保存，轮次由间隔个数决定。`)
                    .addText(text => text
                        .setPlaceholder(defaultCfg.intervals.join(', '))
                        .setValue(currentIntervals.join(', '))
                        .onChange(async (value) => {
                            const parsed = value.split(',')
                                .map(s => parseInt(s.trim()))
                                .filter(n => !isNaN(n) && n >= 1 && n <= 1825);
                            if (parsed.length > 0) {
                                if (!this.plugin.settings.complexityConfigs) {
                                    this.plugin.settings.complexityConfigs = { ...DEFAULT_COMPLEXITY_CONFIGS };
                                }
                                if (!this.plugin.settings.complexityConfigs[l]) {
                                    this.plugin.settings.complexityConfigs[l] = { ...defaultCfg };
                                }
                                this.plugin.settings.complexityConfigs[l].intervals = parsed;
                                await this.plugin.saveSettings();
                                this.display();
                            }
                        }));
            })(lvl);

            ((l: ComplexityLevel) => {
                const maxRounds = Math.max(currentIntervals.length, ...Object.keys(currentPoints).map(Number));
                for (let r = 1; r <= maxRounds; r++) {
                    const defVal = defaultCfg.points[r] ?? 1;
                    const curVal = currentPoints[r] ?? defVal;
                    ((rn: number, dV: number, cV: number) => {
                        new Setting(wrap)
                            .setName(`第 ${rn} 轮积分`)
                            .setDesc(`默认 ${dV} 分`)
                            .addSlider(slider => slider
                                .setLimits(0.5, 10, 0.5)
                                .setValue(cV)
                                .setDynamicTooltip()
                                .onChange(async (value) => {
                                    if (!this.plugin.settings.complexityConfigs) {
                                        this.plugin.settings.complexityConfigs = { ...DEFAULT_COMPLEXITY_CONFIGS };
                                    }
                                    if (!this.plugin.settings.complexityConfigs[l]) {
                                        this.plugin.settings.complexityConfigs[l] = { ...defaultCfg };
                                    }
                                    if (!this.plugin.settings.complexityConfigs[l].points) {
                                        this.plugin.settings.complexityConfigs[l].points = {};
                                    }
                                    this.plugin.settings.complexityConfigs[l].points![rn] = value;
                                    await this.plugin.saveSettings();
                                }));
                    })(r, defVal, curVal);
                }
            })(lvl);
        }

        containerEl.createEl('h3', { text: '⏰ 逾期任务处理' });

        new Setting(containerEl)
            .setName('自动处理逾期任务')
            .setDesc('开启后，插件启动时自动将逾期任务重新安排到最近的空闲日期。')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.autoProcessOverdue ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.autoProcessOverdue = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('逾期自动重排阈值（天）')
            .setDesc('逾期天数在此阈值内的任务优先排到今天，超过阈值的任务排到最近空闲日。')
            .addSlider(slider => slider
                .setLimits(1, 30, 1)
                .setValue(this.plugin.settings.overdueThreshold ?? 3)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.overdueThreshold = value;
                    await this.plugin.saveSettings();
                }));

        containerEl.createEl('h3', { text: '🔧 高级设置' });

        new Setting(containerEl)
            .setName('智能分散最大天数')
            .setDesc('任务分散时最多向前/向后搜索的天数。超过此范围仍无法安排的任务将保留在原日期。')
            .addSlider(slider => slider
                .setLimits(7, 30, 1)
                .setValue(this.plugin.settings.maxSpreadDays ?? 14)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.maxSpreadDays = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('同主题最小间隔（天）')
            .setDesc('同一主题的两次复习之间至少间隔的天数。设为 0 表示允许同一天安排同一主题的多个轮次。')
            .addSlider(slider => slider
                .setLimits(0, 7, 1)
                .setValue(this.plugin.settings.minTopicGapDays ?? 1)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.minTopicGapDays = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('撤销历史数量上限')
            .setDesc('最多保留的撤销记录数。超出后最早的记录将被丢弃。')
            .addSlider(slider => slider
                .setLimits(5, 50, 1)
                .setValue(this.plugin.settings.maxUndoStack ?? 10)
                .setDynamicTooltip()
                .onChange(async (value) => {
                    this.plugin.settings.maxUndoStack = value;
                    await this.plugin.saveSettings();
                }));
    }
}
