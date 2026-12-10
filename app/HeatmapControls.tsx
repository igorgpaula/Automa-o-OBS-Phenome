'use client';

import { useLanguage } from './LanguageContext';
import type { HeatmapDirection } from './heatmap';

export default function HeatmapControls({ enabled, direction, onEnabledChange, onDirectionChange }: {
  enabled: boolean;
  direction: HeatmapDirection;
  onEnabledChange: (enabled: boolean) => void;
  onDirectionChange: (direction: HeatmapDirection) => void;
}) {
  const { t } = useLanguage();
  const reversed = direction === 'descending';
  const label = t(reversed ? 'Maior – Menor' : 'Menor – Maior');
  const explanation = t(reversed ? 'Maiores valores em vermelho; menores em verde.' : 'Menores valores em vermelho; maiores em verde.');
  return <div className="heatmap-controls">
    <button className={`heatmap-toggle ${enabled ? 'active' : ''}`} type="button" aria-pressed={enabled} onClick={() => onEnabledChange(!enabled)}><span className="heatmap-swatch" aria-hidden="true" />HeatMap</button>
    <button className="heatmap-direction" type="button" role="switch" aria-checked={reversed} aria-label={t('Inverter escala de cores')} title={`${label}. ${explanation}`} disabled={!enabled} onClick={() => onDirectionChange(reversed ? 'ascending' : 'descending')}>
      <span className={`direction-track ${reversed ? 'reversed' : ''}`} aria-hidden="true"><span /></span>{label}
    </button>
    {enabled && <span className="heatmap-legend" aria-label={explanation}><span>{t(reversed ? 'Maior' : 'Menor')}</span><i aria-hidden="true" /><span>{t(reversed ? 'Menor' : 'Maior')}</span></span>}
  </div>;
}
