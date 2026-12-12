'use client';

import { ChangeEvent, DragEvent, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { buildHeatmapScales, heatmapCellStyle, type HeatmapDirection } from './heatmap';
import { useLanguage } from './LanguageContext';
import HeatmapControls from './HeatmapControls';
import { applyTwoDecimalSheetFormat, formatNumericVariable } from './numeric-format';
import {
  aggregateMultiLocation,
  aggregateRepetitions,
  inferMissingBlocks,
  BlockInferenceSummary,
  resolveRepetitionSelection,
  RepetitionSelection,
  getFilledMetricCounts,
  getMultiLocationFacetCounts,
  getMultiLocationValues,
  getNumericMetricCounts,
  hasFilledMetric,
  hasNumericMetric,
  isMultiLocationFilled,
  listMultiLocationRecords,
  MultiLocationCellValue,
  MultiLocationRecord,
  normalizeHeader,
  parseMultiLocationMatrix,
  toMultiLocationNumber,
} from './multi-location';

type SortConfig = { header: string; direction: 'asc' | 'desc' } | null;
type CopyStatus = 'idle' | 'copied' | 'error';
type TableMode = 'averages' | 'plots' | 'repetitions';
type SegmentOption = { value: string; count: number };

type SegmentFilterProps = {
  label: string;
  options: SegmentOption[];
  selected: string[];
  search: string;
  onSearch: (value: string) => void;
  onChange: (values: string[]) => void;
  onResetTable: () => void;
};

function displayValue(value: MultiLocationCellValue) {
  if (value instanceof Date) return value.toLocaleDateString('pt-BR');
  if (typeof value === 'number') return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 }).format(value);
  if (value === true) return 'Sim';
  if (value === false) return 'Não';
  return String(value ?? '');
}

function compareCellValues(a: MultiLocationCellValue, b: MultiLocationCellValue) {
  const aNumber = toMultiLocationNumber(a);
  const bNumber = toMultiLocationNumber(b);
  if (aNumber !== null && bNumber !== null) return aNumber - bNumber;
  return displayValue(a).localeCompare(displayValue(b), 'pt-BR', { numeric: true, sensitivity: 'base' });
}

function safeFileStem(value: string) {
  return value.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
}

function SegmentFilter({ label, options, selected, search, onSearch, onChange, onResetTable }: SegmentFilterProps) {
  const { t } = useLanguage();
  const enabledOptions = options.filter((option) => option.count > 0);
  const selectedEnabledCount = enabledOptions.filter((option) => selected.includes(option.value)).length;
  const visibleOptions = options.filter((option) => normalizeHeader(option.value).includes(normalizeHeader(search)));

  function toggle(value: string, count: number) {
    if (count === 0) return;
    onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
    onResetTable();
  }

  return (
    <div className="filter-group segment-filter">
      <div className="filter-title"><label>{label}</label><span>{selectedEnabledCount}/{enabledOptions.length}</span></div>
      <input className="search-input" value={search} onChange={(event) => onSearch(event.target.value)} placeholder={t("Buscar valor…")} aria-label={t('Buscar em {label}', { label })} />
      <div className="quick-actions">
        <button type="button" onClick={() => { onChange(enabledOptions.map((option) => option.value)); onResetTable(); }} disabled={!enabledOptions.length}>{t("Todos")}</button>
        <button type="button" onClick={() => { onChange([]); onResetTable(); }}>{t("Limpar")}</button>
        <span className="detected-values">{enabledOptions.length} {t("com dados")}</span>
      </div>
      <div className="segment-grid">
        {visibleOptions.map(({ value, count }) => (
          <button key={value} type="button" className={`segment-chip ${selected.includes(value) && count > 0 ? 'selected' : ''}`} onClick={() => toggle(value, count)} aria-pressed={selected.includes(value) && count > 0} disabled={count === 0}>
            <span>{value}</span><span className="segment-count">{count.toLocaleString('pt-BR')}</span>
          </button>
        ))}
        {!visibleOptions.length && <span className="empty-filter-list">{t("Nenhum valor encontrado.")}</span>}
      </div>
    </div>
  );
}

export default function MultiLocationWorkspace() {
  const { t, errorText } = useLanguage();
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [records, setRecords] = useState<MultiLocationRecord[]>([]);
  const [blockSummary, setBlockSummary] = useState<BlockInferenceSummary | null>(null);
  const [metricNames, setMetricNames] = useState<string[]>([]);
  const [selectedEntities, setSelectedEntities] = useState<string[]>([]);
  const [selectedLocations, setSelectedLocations] = useState<string[]>([]);
  const [selectedObservers, setSelectedObservers] = useState<string[]>([]);
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([]);
  const [tableMode, setTableMode] = useState<TableMode>('averages');
  const [repSelection, setRepSelection] = useState<Partial<RepetitionSelection>>({});
  const [onlyWithValues, setOnlyWithValues] = useState(true);
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({});
  const [sortConfig, setSortConfig] = useState<SortConfig>(null);
  const [entitySearch, setEntitySearch] = useState('');
  const [locationSearch, setLocationSearch] = useState('');
  const [observerSearch, setObserverSearch] = useState('');
  const [metricSearch, setMetricSearch] = useState('');
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [heatmapDirection, setHeatmapDirection] = useState<HeatmapDirection>('ascending');
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');

  const availableEntities = useMemo(() => getMultiLocationValues(records, 'entity'), [records]);
  const availableLocations = useMemo(() => getMultiLocationValues(records, 'location'), [records]);
  const availableObservers = useMemo(() => getMultiLocationValues(records, 'observer'), [records]);

  const isPlotView = tableMode === 'plots';
  const filledMetricCounts = useMemo(() => getFilledMetricCounts(records, metricNames), [records, metricNames]);
  const numericMetricCounts = useMemo(() => getNumericMetricCounts(records, metricNames), [records, metricNames]);
  const metricCounts = isPlotView ? filledMetricCounts : numericMetricCounts;
  const availableMetrics = useMemo(() => metricNames.filter((metric) => (metricCounts.get(metric) ?? 0) > 0), [metricNames, metricCounts]);
  const activeMetrics = useMemo(() => selectedMetrics.filter((metric) => (metricCounts.get(metric) ?? 0) > 0), [selectedMetrics, metricCounts]);
  const recordsWithSelectedMetricData = useMemo(
    () => {
      const hasMetric = isPlotView ? hasFilledMetric : hasNumericMetric;
      return activeMetrics.length ? records.filter((record) => hasMetric(record, activeMetrics)) : [];
    },
    [records, activeMetrics, isPlotView],
  );
  const locationCounts = useMemo(
    () => getMultiLocationFacetCounts(recordsWithSelectedMetricData, 'location'),
    [recordsWithSelectedMetricData],
  );
  const recordsInSelectedLocations = useMemo(() => {
    const selected = new Set(selectedLocations);
    return recordsWithSelectedMetricData.filter((record) => selected.has(record.location));
  }, [recordsWithSelectedMetricData, selectedLocations]);
  const entityCounts = useMemo(
    () => getMultiLocationFacetCounts(recordsInSelectedLocations, 'entity'),
    [recordsInSelectedLocations],
  );
  const recordsInSelectedEntities = useMemo(() => {
    const selected = new Set(selectedEntities);
    return recordsInSelectedLocations.filter((record) => selected.has(record.entity));
  }, [recordsInSelectedLocations, selectedEntities]);
  const observerCounts = useMemo(
    () => getMultiLocationFacetCounts(recordsInSelectedEntities, 'observer'),
    [recordsInSelectedEntities],
  );
  const effectiveLocations = useMemo(() => selectedLocations.filter((value) => (locationCounts.get(value) ?? 0) > 0), [selectedLocations, locationCounts]);
  const effectiveEntities = useMemo(() => selectedEntities.filter((value) => (entityCounts.get(value) ?? 0) > 0), [selectedEntities, entityCounts]);
  const effectiveObservers = useMemo(() => selectedObservers.filter((value) => (observerCounts.get(value) ?? 0) > 0), [selectedObservers, observerCounts]);
  const locationOptions = useMemo(() => availableLocations.map((value) => ({ value, count: locationCounts.get(value) ?? 0 })), [availableLocations, locationCounts]);
  const entityOptions = useMemo(() => availableEntities.map((value) => ({ value, count: entityCounts.get(value) ?? 0 })), [availableEntities, entityCounts]);
  const observerOptions = useMemo(() => availableObservers.map((value) => ({ value, count: observerCounts.get(value) ?? 0 })), [availableObservers, observerCounts]);

  const aggregation = useMemo(() => aggregateMultiLocation(
    records,
    { entities: effectiveEntities, locations: effectiveLocations, observers: effectiveObservers },
    activeMetrics,
    onlyWithValues,
  ), [records, effectiveEntities, effectiveLocations, effectiveObservers, activeMetrics, onlyWithValues]);
  const plotListing = useMemo(() => listMultiLocationRecords(
    records,
    { entities: effectiveEntities, locations: effectiveLocations, observers: effectiveObservers },
    activeMetrics,
  ), [records, effectiveEntities, effectiveLocations, effectiveObservers, activeMetrics]);
  const repCascade = useMemo(() => resolveRepetitionSelection(records, metricNames, repSelection), [records, metricNames, repSelection]);
  const repetitions = useMemo(() => aggregateRepetitions(records, repCascade.selection), [records, repCascade]);
  const isRepView = tableMode === 'repetitions';
  const tableModel = isRepView ? repetitions : tableMode === 'averages' ? aggregation : plotListing;
  const tableGenotypeCount = useMemo(
    () => new Set(tableModel.rows.map((row) => String(row['(GER) Name'] ?? row['Genótipo'] ?? '')).filter(Boolean)).size,
    [tableModel],
  );

  const activeColumnFilterCount = Object.values(columnFilters).filter((value) => value.trim()).length;
  const heatmapValueHeaders = useMemo(() => {
    if (isRepView) return tableModel.headers.filter((header) => /^Rep(?:\d|\s)/.test(header) || header === 'Sem Block' || header === 'Média');
    if (tableMode === 'averages') return activeMetrics.map((metric) => `${metric} (média)`);
    return activeMetrics.filter((metric) => (numericMetricCounts.get(metric) ?? 0) > 0);
  }, [isRepView, tableMode, tableModel.headers, activeMetrics, numericMetricCounts]);
  const heatmapHeaderSet = useMemo(() => new Set(heatmapValueHeaders), [heatmapValueHeaders]);

  const resultRows = useMemo(() => {
    const activeFilters = Object.entries(columnFilters).filter(([, value]) => value.trim());
    const filteredRows = activeFilters.length
      ? tableModel.rows.filter((row) => activeFilters.every(([header, filter]) => {
        const value = heatmapHeaderSet.has(header) ? formatNumericVariable(row[header]) ?? displayValue(row[header]) : displayValue(row[header]);
        return normalizeHeader(value).includes(normalizeHeader(filter));
      }))
      : tableModel.rows;
    if (!sortConfig || !tableModel.headers.includes(sortConfig.header)) return filteredRows;
    return filteredRows.map((row, index) => ({ row, index })).sort((a, b) => {
      const aValue = a.row[sortConfig.header];
      const bValue = b.row[sortConfig.header];
      const aFilled = isMultiLocationFilled(aValue);
      const bFilled = isMultiLocationFilled(bValue);
      if (!aFilled && !bFilled) return a.index - b.index;
      if (!aFilled) return 1;
      if (!bFilled) return -1;
      const comparison = compareCellValues(aValue, bValue);
      return comparison === 0 ? a.index - b.index : sortConfig.direction === 'asc' ? comparison : -comparison;
    }).map(({ row }) => row);
  }, [tableModel, columnFilters, sortConfig, heatmapHeaderSet]);
  const heatmapScales = useMemo(() => buildHeatmapScales(
    resultRows,
    heatmapValueHeaders,
    isRepView ? () => repCascade.selection.metric : undefined,
  ), [resultRows, heatmapValueHeaders, isRepView, repCascade.selection.metric]);

  function getHeatmapStyle(row: Record<string, MultiLocationCellValue>, header: string) {
    if (!heatmapEnabled || !heatmapHeaderSet.has(header)) return undefined;
    const scaleKey = isRepView ? repCascade.selection.metric : header;
    return heatmapCellStyle(row[header], heatmapScales.get(scaleKey), heatmapDirection);
  }

  function displayTableValue(value: MultiLocationCellValue, header: string) {
    if (heatmapHeaderSet.has(header)) return formatNumericVariable(value) ?? displayValue(value);
    return displayValue(value);
  }

  const visibleMetricOptions = metricNames.filter((metric) => normalizeHeader(metric).includes(normalizeHeader(metricSearch)));

  function resetTableState() {
    setColumnFilters({});
    setSortConfig(null);
    setCopyStatus('idle');
  }

  async function loadFile(file: File) {
    setLoading(true);
    setError('');
    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data, { type: 'array', cellDates: true, raw: true });
      const firstSheet = workbook.SheetNames[0];
      if (!firstSheet) throw new Error('A planilha não possui abas legíveis.');
      const matrix = XLSX.utils.sheet_to_json<MultiLocationCellValue[]>(workbook.Sheets[firstSheet], { header: 1, defval: '', raw: true });
      const parsed = parseMultiLocationMatrix(matrix);
      const counts = getFilledMetricCounts(parsed.records, parsed.metricNames);
      const populatedMetrics = parsed.metricNames.filter((metric) => (counts.get(metric) ?? 0) > 0);
      if (!populatedMetrics.length) throw new Error('Não encontrei valores preenchidos nas variáveis depois de Block.');
      const hasNumericValues = parsed.records.some((record) => hasNumericMetric(record, populatedMetrics));

      setFileName(file.name);
      setSheetName(firstSheet);
      const enriched = inferMissingBlocks(parsed.records);
      setRecords(enriched.records);
      setBlockSummary(enriched.summary);
      setMetricNames(parsed.metricNames);
      setSelectedEntities(getMultiLocationValues(parsed.records, 'entity'));
      setSelectedLocations(getMultiLocationValues(parsed.records, 'location'));
      setSelectedObservers(getMultiLocationValues(parsed.records, 'observer'));
      setSelectedMetrics(populatedMetrics);
      setTableMode(hasNumericValues ? 'averages' : 'plots');
      setRepSelection({});
      setOnlyWithValues(true);
      setEntitySearch('');
      setLocationSearch('');
      setObserverSearch('');
      setMetricSearch('');
      resetTableState();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível ler esse arquivo.');
      setRecords([]);
      setBlockSummary(null);
      setMetricNames([]);
      setSelectedEntities([]);
      setSelectedLocations([]);
      setSelectedObservers([]);
      setSelectedMetrics([]);
      resetTableState();
    } finally {
      setLoading(false);
    }
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) void loadFile(file);
    event.target.value = '';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void loadFile(file);
  }

  function restoreSelections() {
    if (isRepView) {
      setRepSelection({});
      resetTableState();
      return;
    }
    setSelectedEntities(availableEntities);
    setSelectedLocations(availableLocations);
    setSelectedObservers(availableObservers);
    setSelectedMetrics(availableMetrics);
    setOnlyWithValues(true);
    setEntitySearch('');
    setLocationSearch('');
    setObserverSearch('');
    setMetricSearch('');
    resetTableState();
  }

  function toggleMetric(metric: string) {
    setSelectedMetrics((current) => current.includes(metric) ? current.filter((item) => item !== metric) : [...current, metric]);
    resetTableState();
  }

  function toggleSort(header: string) {
    setSortConfig((current) => {
      if (!current || current.header !== header) return { header, direction: 'asc' };
      if (current.direction === 'asc') return { header, direction: 'desc' };
      return null;
    });
    setCopyStatus('idle');
  }

  function exportData(format: 'xlsx' | 'csv') {
    if (!resultRows.length) return;
    const sheet = XLSX.utils.json_to_sheet(resultRows, { header: tableModel.headers });
    applyTwoDecimalSheetFormat(sheet, resultRows, tableModel.headers, heatmapValueHeaders);
    const stem = safeFileStem(fileName) || 'phenome';
    const isAverageView = tableMode === 'averages';
    const suffix = isRepView ? `rep_by_rep_${repCascade.selection.metric.replace(/[^a-zA-Z0-9_-]+/g, '_')}` : isAverageView ? 'medias' : 'parcelas';
    if (format === 'xlsx') {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, isRepView ? 'Rep by Rep' : isAverageView ? 'Médias multi-location' : 'Parcelas multi-location');
      XLSX.writeFile(workbook, `${stem}_${suffix}_multi_location.xlsx`);
    } else {
      const csv = XLSX.utils.sheet_to_csv(sheet, { FS: ';' });
      const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${stem}_${suffix}_multi_location.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    }
  }

  async function copyData() {
    if (!resultRows.length) return;
    const text = [
      tableModel.headers,
      ...resultRows.map((row) => tableModel.headers.map((header) => displayTableValue(row[header], header))),
    ].map((row) => row.map((value) => value.replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t')).join('\r\n');

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (!copied) throw new Error('O navegador não permitiu copiar os dados.');
      }
      setCopyStatus('copied');
      window.setTimeout(() => setCopyStatus('idle'), 2200);
    } catch {
      setCopyStatus('error');
      window.setTimeout(() => setCopyStatus('idle'), 3000);
    }
  }

  return (
    <>
      <section className="intro multi-location-intro">
        <div><span className="step-label">{t("01 · Importar rede")}</span><h2>{t("Compare locais pela média de cada genótipo.")}</h2><p>{t("Filtre as variáveis em cascata e explore médias, parcelas e repetições por genótipo.")}</p></div>
        <div className={`dropzone ${dragging ? 'is-dragging' : ''} ${records.length ? 'has-file' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={handleDrop}>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleInput} aria-label={t("Selecionar arquivo multi-location do Phenome")} />
          <div className="file-icon" aria-hidden="true">XLS</div>
          <div className="drop-copy"><strong>{loading ? t("Lendo a planilha…") : records.length ? fileName : t("Arraste o arquivo multi-location")}</strong><span>{records.length ? t('{count} registros · aba {sheet}', { count: records.length.toLocaleString('pt-BR'), sheet: sheetName }) : t("ou selecione um arquivo .xlsx, .xls ou .csv")}</span>{records.length > 0 && <em className="file-type-badge">{t("Extração detectada · Multi-location")}</em>}</div>
          <button className="button primary" type="button" onClick={() => inputRef.current?.click()} disabled={loading}>{records.length ? t("Trocar arquivo") : t("Selecionar arquivo")}</button>
        </div>
        {error && <p className="error-message" role="alert">{errorText(error)}</p>}
      </section>

      {records.length > 0 && blockSummary && <section className="block-summary" aria-label={t("Preenchimento de Block")}>
        <p><strong>{t("Block automático:")}</strong> {blockSummary.inferredPlots.toLocaleString('pt-BR')} {t("parcelas preenchidas pela ordem crescente dentro de cada local, ensaio e genótipo. Blocks existentes foram preservados.")}</p>
        {blockSummary.pendingGroups.length > 0 ? <details>
          <summary>{blockSummary.pendingGroups.length.toLocaleString('pt-BR')} {blockSummary.pendingGroups.length === 1 ? t("grupo") : t("grupos")} {t("com pendências — ver detalhes")}</summary>
          <p>{t("Os registros pendentes continuam sem Block. Confira os identificadores e os Blocks informados no arquivo.")}</p>
          <ul>{blockSummary.pendingGroups.map((group, index) => <li key={index}>
            <strong>{group.location || t("Local ausente")} · {group.entity || t("Ensaio ausente")} · {group.genotype || t("Genótipo ausente")}</strong>: {group.pendingRecords} {group.pendingRecords === 1 ? t("registro") : t("registros")} {t("sem Block.")} {group.reasons.map((reason) => reason === 'conflict' ? t("Block existente incompatível com a ordem das parcelas.") : t("Local, ensaio, genótipo ou parcela ausente.")).join(' ')}
          </li>)}</ul>
        </details> : <p>{t("Sem pendências de preenchimento.")}</p>}
      </section>}

      {!records.length ? (
        <section className="empty-preview" aria-label={t("Como funciona o modo multi-location")}>
          <div className="preview-head"><span className="step-label">{t("02 · Filtrar e calcular")}</span><span className="preview-pill">{t("Block pode estar vazio")}</span></div>
          <div className="preview-grid">
            <article><span>1</span><h3>{t("Importe")}</h3><p>{t("As colunas estruturais são reconhecidas pelo cabeçalho, mesmo com variações de escrita.")}</p></article>
            <article><span>2</span><h3>{t("Segmente")}</h3><p>{t("Escolha os ensaios, locais e tomadores de nota que devem entrar no cálculo.")}</p></article>
            <article><span>3</span><h3>{t("Visualize")}</h3><p>{t("Alterne entre uma linha por germoplasma e o detalhamento de cada parcela.")}</p></article>
          </div>
        </section>
      ) : (
        <section className="workspace multi-location-workspace">
          <aside className="filters">
            <div className="section-heading"><span className="step-label">{t("02 · Segmentar")}</span><button className="text-button" type="button" onClick={restoreSelections}>{t("Restaurar")}</button></div>
            <p className="cascade-hint">{t("Os filtros abaixo funcionam em cascata. Cada etapa considera as seleções anteriores.")}</p>
            {isRepView ? <div className="rep-filters">
              {([['metric', t("Variável")], ['location', t("Local")], ['entity', t("Ensaio")]] as const).map(([field, label], index) => (
                <div className="filter-group" key={field}>
                  <div className="filter-title"><label htmlFor={`rep-${field}`}><span className="cascade-number">{index + 1}</span>{label}</label></div>
                  <select id={`rep-${field}`} className="search-input" value={repCascade.selection[field]} disabled={!repCascade.options[field].length} onChange={(event) => {
                    setRepSelection(resolveRepetitionSelection(records, metricNames, { ...repCascade.selection, [field]: event.target.value }).selection);
                    resetTableState();
                  }}>
                    {!repCascade.options[field].length && <option value="">{t("Sem opções com dados")}</option>}
                    {repCascade.options[field].map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </div>
              ))}
            </div> : <>
            <div className="filter-group cascade-step">
              <div className="filter-title"><label htmlFor="multi-metric-search"><span className="cascade-number">1</span>{t("Variáveis")}</label><span>{activeMetrics.length}/{availableMetrics.length}</span></div>
              <input id="multi-metric-search" className="search-input" value={metricSearch} onChange={(event) => setMetricSearch(event.target.value)} placeholder={t("Buscar variável…")} />
              <div className="quick-actions">
                <button type="button" onClick={() => { setSelectedMetrics(availableMetrics); resetTableState(); }}>{t("Todas")}</button>
                <button type="button" onClick={() => { setSelectedMetrics([]); resetTableState(); }}>{t("Limpar")}</button>
                <span className="detected-values">{availableMetrics.length} {t("com dados")}</span>
              </div>
              <div className="metric-list">{visibleMetricOptions.map((metric) => (
                <label key={metric} className={`metric-option ${(metricCounts.get(metric) ?? 0) === 0 ? 'disabled' : ''}`}><input type="checkbox" checked={selectedMetrics.includes(metric) && (metricCounts.get(metric) ?? 0) > 0} onChange={() => toggleMetric(metric)} disabled={(metricCounts.get(metric) ?? 0) === 0} /><span className="custom-check" aria-hidden="true">✓</span><span className="metric-name">{metric}</span><span className={`count-badge ${(metricCounts.get(metric) ?? 0) > 0 ? 'has-count' : ''}`}>{(metricCounts.get(metric) ?? 0).toLocaleString('pt-BR')}</span></label>
              ))}</div>
              {!isPlotView && metricNames.some((metric) => (filledMetricCounts.get(metric) ?? 0) > 0 && (numericMetricCounts.get(metric) ?? 0) === 0) && <p className="cascade-hint">{t("Abra Parcelas para consultar as variáveis de texto.")}</p>}
            </div>
            <div className="cascade-step"><span className="cascade-number">2</span><SegmentFilter label={t("Location · Local")} options={locationOptions} selected={selectedLocations} search={locationSearch} onSearch={setLocationSearch} onChange={setSelectedLocations} onResetTable={resetTableState} /></div>
            <div className="cascade-step"><span className="cascade-number">3</span><SegmentFilter label={t("Entity name · Ensaio")} options={entityOptions} selected={selectedEntities} search={entitySearch} onSearch={setEntitySearch} onChange={setSelectedEntities} onResetTable={resetTableState} /></div>
            <div className="cascade-step"><span className="cascade-number">4</span><SegmentFilter label={t("(OBS) Name · Tomador da nota")} options={observerOptions} selected={selectedObservers} search={observerSearch} onSearch={setObserverSearch} onChange={setSelectedObservers} onResetTable={resetTableState} /></div>
            {tableMode === 'averages' && <label className="toggle-row"><span><strong>{t("Somente genótipos com média")}</strong><small>{t("Oculta genótipos sem valor numérico nas variáveis escolhidas")}</small></span><input type="checkbox" checked={onlyWithValues} onChange={(event) => { setOnlyWithValues(event.target.checked); resetTableState(); }} /><span className="toggle" aria-hidden="true" /></label>}
            </>}
          </aside>

          <div className="results">
            <div className="results-toolbar">
              <div><span className="step-label">{t("03 · Visualizar e exportar")}</span><h2>{isRepView ? 'Rep by Rep' : tableMode === 'averages' ? t("Médias por genótipo") : t("Dados parcela por parcela")}</h2></div>
              <div className="results-view-controls"><div className="view-switch" aria-label={t("Modo de visualização")}>
                {([['averages', t("Médias")], ['plots', t("Parcelas")], ['repetitions', 'Rep by Rep']] as const).map(([mode, label]) => <button key={mode} type="button" className={tableMode === mode ? 'active' : ''} aria-pressed={tableMode === mode} onClick={() => { setTableMode(mode); resetTableState(); }}>{label}</button>)}
              </div><span className="calculation-badge">{isRepView ? t("Média entre repetições preenchidas") : tableMode === 'averages' ? t("Média entre registros filtrados") : t("Uma linha por registro")}</span></div>
            </div>
            <p className="view-description">{isRepView ? <><strong>{t("Uma linha por genótipo.")}</strong> {t("Cada Rep mostra a média das notas daquele Block. A média final dá peso igual às repetições preenchidas e não inclui Sem Block.")}</> : tableMode === 'averages' ? <><strong>{t("Block não separa o resultado.")}</strong> {t("Cada linha reúne todas as observações selecionadas do mesmo (GER) Name.")}</> : <><strong>{t("Detalhamento original.")}</strong> {t("Cada linha mostra local, ensaio, genótipo, tomador, parcela e Block quando houver.")}</>}</p>
            {isRepView && <div className="rep-context">
              <p><strong>{t("Variável:")}</strong> {repCascade.selection.metric || '—'} · <strong>{t("Local:")}</strong> {repCascade.selection.location || '—'} · <strong>{t("Ensaio:")}</strong> {repCascade.selection.entity || '—'}</p>
              {tableModel.headers.includes('Sem Block') && !tableModel.headers.some((header) => /^Rep(?:\d|\s)/.test(header)) && <p role="status">{t("Os registros selecionados não têm Block preenchido. As notas estão em Sem Block; a média das repetições fica indisponível.")}</p>}
            </div>}
            <div className="stats-row"><div><span>{t("Registros filtrados")}</span><strong>{tableModel.filteredRecordCount.toLocaleString('pt-BR')}</strong></div><div><span>{t("Genótipos")}</span><strong>{tableGenotypeCount.toLocaleString('pt-BR')}</strong></div><div><span>{tableMode === 'averages' ? t("Valores na média") : t("Valores exibidos")}</span><strong>{(isPlotView ? plotListing.filledValueCount : tableModel.numericValueCount).toLocaleString('pt-BR')}</strong></div></div>
            {(isRepView ? !repCascade.selection.metric : activeMetrics.length === 0) ? <div className="table-message"><strong>{t("Escolha pelo menos uma variável.")}</strong><span>{t("Use a primeira segmentação à esquerda para liberar os demais filtros.")}</span></div> : tableModel.rows.length === 0 ? <div className="table-message"><strong>{t("Nenhum dado encontrado com esses filtros.")}</strong><span>{isRepView ? t("Selecione outra variável, local ou ensaio.") : t("Selecione outros locais, ensaios ou tomadores de nota.")}</span></div> : (
              <><div className="table-wrap"><table><thead><tr className="header-row">{tableModel.headers.map((header) => {
                const activeSort = sortConfig?.header === header ? sortConfig.direction : null;
                const sortLabel = activeSort === 'asc' ? t("Ordem crescente") : activeSort === 'desc' ? t("Ordem decrescente") : t("Ordenar esta coluna");
                return <th key={header} aria-sort={activeSort === 'asc' ? 'ascending' : activeSort === 'desc' ? 'descending' : 'none'}><div className="th-content"><span>{header}</span><button className={`sort-button ${activeSort ? 'active' : ''}`} type="button" onClick={() => toggleSort(header)} aria-label={`${sortLabel}: ${header}`}>{activeSort === 'asc' ? '↑' : activeSort === 'desc' ? '↓' : '↕'}</button></div></th>;
              })}</tr><tr className="filter-row">{tableModel.headers.map((header) => <th key={`filter-${header}`}><input className="column-filter" value={columnFilters[header] ?? ''} onChange={(event) => { setColumnFilters((current) => ({ ...current, [header]: event.target.value })); setCopyStatus('idle'); }} placeholder={t("Filtrar…")} aria-label={t('Filtrar coluna {header}', { header })} /></th>)}</tr></thead><tbody>{resultRows.length ? resultRows.map((row, rowIndex) => <tr key={rowIndex}>{tableModel.headers.map((header) => {
                const heatmapStyle = getHeatmapStyle(row, header);
                return <td key={header} className={`${isMultiLocationFilled(row[header]) ? '' : 'empty-cell'}${heatmapStyle ? ' heatmap-cell' : ''}`} style={heatmapStyle}>{displayTableValue(row[header], header) || '—'}</td>;
              })}</tr>) : <tr><td className="no-filter-results" colSpan={tableModel.headers.length}>{t("Nenhuma linha corresponde aos filtros das colunas.")}</td></tr>}</tbody></table></div>
              <div className="table-footer"><div className="table-summary"><span>{resultRows.length.toLocaleString('pt-BR')} {tableMode !== 'plots' ? (resultRows.length === 1 ? t("genótipo") : t("genótipos")) : (resultRows.length === 1 ? t("registro") : t("registros"))}</span>{activeColumnFilterCount > 0 && <button className="text-button" type="button" onClick={() => { setColumnFilters({}); setCopyStatus('idle'); }}>{t("Limpar")} {activeColumnFilterCount} {activeColumnFilterCount === 1 ? t("filtro") : t("filtros")}</button>}<HeatmapControls enabled={heatmapEnabled} direction={heatmapDirection} onEnabledChange={setHeatmapEnabled} onDirectionChange={setHeatmapDirection} /></div><div className="export-actions"><button className={`button secondary copy-button ${copyStatus}`} type="button" onClick={() => void copyData()} disabled={!resultRows.length}>{copyStatus === 'copied' ? t("Dados copiados!") : copyStatus === 'error' ? t("Não foi possível copiar") : t("Copiar dados")}</button><button className="button secondary" type="button" onClick={() => exportData('csv')}>{t("Baixar CSV")}</button><button className="button primary" type="button" onClick={() => exportData('xlsx')}>{t("Baixar Excel")}</button></div></div></>
            )}
          </div>
        </section>
      )}
    </>
  );
}
