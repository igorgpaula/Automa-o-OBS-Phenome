'use client';

import { ChangeEvent, DragEvent, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { buildHeatmapScales, heatmapCellStyle, type HeatmapDirection } from './heatmap';
import { LanguageSwitch, useLanguage } from './LanguageContext';
import HeatmapControls from './HeatmapControls';
import MultiLocationWorkspace from './MultiLocationWorkspace';
import { applyTwoDecimalSheetFormat, formatNumericVariable } from './numeric-format';
import { analyzeSingleLocationHeaders, mapSingleLocationHeaders, normalizeSingleLocationHeader } from './single-location';

type CellValue = string | number | boolean | Date | null | undefined;
type DataRow = Record<string, CellValue>;
type ViewMode = 'observacoes' | 'parcelas' | 'repeticoes';
type SortConfig = { header: string; direction: 'asc' | 'desc' } | null;
type CopyStatus = 'idle' | 'copied' | 'error';

const normalize = normalizeSingleLocationHeader;

function isFilled(value: CellValue) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

function displayValue(value: CellValue) {
  if (value instanceof Date) return value.toLocaleDateString('pt-BR');
  if (typeof value === 'number') return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 4 }).format(value);
  if (value === true) return 'Sim';
  if (value === false) return 'Não';
  return String(value ?? '');
}

function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, 'pt-BR', { numeric: true, sensitivity: 'base' });
}

function toFiniteNumber(value: CellValue) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const normalizedValue = value.trim().replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(normalizedValue)) return null;
  const parsed = Number(normalizedValue);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareCellValues(a: CellValue, b: CellValue) {
  const aNumber = toFiniteNumber(a);
  const bNumber = toFiniteNumber(b);
  if (aNumber !== null && bNumber !== null) return aNumber - bNumber;
  const aDate = a instanceof Date ? a.getTime() : null;
  const bDate = b instanceof Date ? b.getTime() : null;
  if (aDate !== null && bDate !== null) return aDate - bDate;
  return displayValue(a).localeCompare(displayValue(b), 'pt-BR', { numeric: true, sensitivity: 'base' });
}

function blockHeader(value: string) {
  return /^(block|bloco)\b/i.test(value.trim()) ? value.trim() : `Block ${value.trim()}`;
}

function safeFileStem(value: string) {
  return value.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
}

export default function Home() {
  const { t, errorText } = useLanguage();
  const [activeWorkspace, setActiveWorkspace] = useState<'single' | 'multi'>('single');
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [rows, setRows] = useState<DataRow[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([]);
  const [mode, setMode] = useState<ViewMode>('observacoes');
  const [onlyWithValues, setOnlyWithValues] = useState(true);
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({});
  const [sortConfig, setSortConfig] = useState<SortConfig>(null);
  const [metricSearch, setMetricSearch] = useState('');
  const [typeSearch, setTypeSearch] = useState('');
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [heatmapDirection, setHeatmapDirection] = useState<HeatmapDirection>('ascending');
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');

  const headerAnalysis = useMemo(() => mapSingleLocationHeaders(headers), [headers]);
  const columnMap = headerAnalysis.columns;

  const identityColumns = useMemo(() => {
    const preferred = [columnMap.uuid, columnMap.feid, columnMap.name, columnMap.pedigree, columnMap.history, columnMap.entryCode, columnMap.plot, columnMap.row, columnMap.column, columnMap.block, columnMap.discarded, columnMap.observation];
    return preferred.filter((column): column is string => Boolean(column));
  }, [columnMap]);

  const isPlotDataset = rows.length > 0 && !columnMap.observation && Boolean(columnMap.feid && columnMap.entryCode);

  const metricColumns = headerAnalysis.metricColumns;

  const availableTypes = useMemo(() => {
    if (!columnMap.observation) return [];
    const found = Array.from(new Set(rows.map((row) => String(row[columnMap.observation!] ?? '').trim()).filter(Boolean)));
    return found.sort(naturalCompare);
  }, [rows, columnMap.observation]);

  const typeStats = useMemo(() => {
    const stats = new Map<string, { filled: number; total: number }>();
    if (!columnMap.observation) return stats;
    for (const row of rows) {
      const value = String(row[columnMap.observation] ?? '').trim();
      if (!value) continue;
      const current = stats.get(value) ?? { filled: 0, total: 0 };
      current.total += 1;
      if (metricColumns.some((metric) => isFilled(row[metric]))) current.filled += 1;
      stats.set(value, current);
    }
    return stats;
  }, [rows, metricColumns, columnMap.observation]);

  const selectableTypes = useMemo(() => availableTypes.filter((type) => (typeStats.get(type)?.filled ?? 0) > 0), [availableTypes, typeStats]);

  const metricCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const typeSet = new Set(selectedTypes);
    for (const metric of metricColumns) counts.set(metric, 0);
    for (const row of rows) {
      const type = columnMap.observation ? String(row[columnMap.observation] ?? '').trim() : '';
      if (columnMap.observation && !typeSet.has(type)) continue;
      for (const metric of metricColumns) if (isFilled(row[metric])) counts.set(metric, (counts.get(metric) ?? 0) + 1);
    }
    return counts;
  }, [rows, metricColumns, selectedTypes, columnMap.observation]);

  const filteredSourceRows = useMemo(() => {
    const typeSet = new Set(selectedTypes);
    return rows.filter((row) => {
      const type = columnMap.observation ? String(row[columnMap.observation] ?? '').trim() : '';
      if (columnMap.observation && !typeSet.has(type)) return false;
      if (onlyWithValues && selectedMetrics.length && !selectedMetrics.some((metric) => isFilled(row[metric]))) return false;
      return true;
    });
  }, [rows, selectedTypes, selectedMetrics, onlyWithValues, columnMap.observation]);

  const pivotMetricColumns = useMemo(() => {
    if (!columnMap.observation) return [];
    const populated = new Set<string>();
    for (const row of filteredSourceRows) {
      const type = String(row[columnMap.observation] ?? '').trim();
      for (const metric of selectedMetrics) if (isFilled(row[metric])) populated.add(`${type} · ${metric}`);
    }
    return selectedTypes.flatMap((type) => selectedMetrics.map((metric) => `${type} · ${metric}`).filter((column) => populated.has(column)));
  }, [filteredSourceRows, selectedMetrics, selectedTypes, columnMap.observation]);

  const availableBlocks = useMemo(() => {
    if (!columnMap.block) return [];
    const found = Array.from(new Set(filteredSourceRows
      .map((row) => String(row[columnMap.block!] ?? '').trim())
      .filter(Boolean)));
    return found.sort(naturalCompare);
  }, [filteredSourceRows, columnMap.block]);

  const repetitionRows = useMemo<DataRow[]>(() => {
    if (!columnMap.name || !columnMap.block) return [];
    type RepetitionGroup = { output: DataRow; valuesByBlock: Map<string, CellValue[]> };
    const groups = new Map<string, RepetitionGroup>();
    const baseColumns = [columnMap.name, columnMap.entryCode, columnMap.pedigree, columnMap.history, columnMap.observation]
      .filter((column): column is string => Boolean(column));

    for (const sourceRow of filteredSourceRows) {
      const block = String(sourceRow[columnMap.block] ?? '').trim();
      if (!block) continue;
      for (const metric of selectedMetrics) {
        const value = sourceRow[metric];
        if (onlyWithValues && !isFilled(value)) continue;
        const keyParts = [...baseColumns.map((column) => String(sourceRow[column] ?? '')), metric];
        const key = JSON.stringify(keyParts);
        if (!groups.has(key)) {
          const output: DataRow = {};
          for (const column of baseColumns) output[column] = sourceRow[column];
          output['Variável'] = metric;
          groups.set(key, { output, valuesByBlock: new Map() });
        }
        const group = groups.get(key)!;
        if (!group.valuesByBlock.has(block)) group.valuesByBlock.set(block, []);
        if (isFilled(value)) group.valuesByBlock.get(block)!.push(value);
      }
    }

    return Array.from(groups.values()).map(({ output, valuesByBlock }) => {
      const numericBlockValues: number[] = [];
      for (const block of availableBlocks) {
        const values = valuesByBlock.get(block) ?? [];
        const numbers = values.map(toFiniteNumber);
        const allNumeric = values.length > 0 && numbers.every((value) => value !== null);
        let summarized: CellValue = '';
        if (allNumeric) {
          summarized = (numbers as number[]).reduce((sum, value) => sum + value, 0) / numbers.length;
          numericBlockValues.push(summarized as number);
        } else if (values.length) {
          summarized = Array.from(new Set(values.map(displayValue))).join(' | ');
        }
        output[blockHeader(block)] = summarized;
      }
      output['Média'] = numericBlockValues.length
        ? numericBlockValues.reduce((sum, value) => sum + value, 0) / numericBlockValues.length
        : '';
      return output;
    });
  }, [filteredSourceRows, selectedMetrics, onlyWithValues, availableBlocks, columnMap]);

  const transformedRows = useMemo<DataRow[]>(() => {
    if (mode === 'observacoes') {
      return filteredSourceRows.map((row) => {
        const output: DataRow = {};
        for (const column of identityColumns) output[column] = row[column];
        for (const metric of selectedMetrics) output[metric] = row[metric];
        return output;
      });
    }
    if (mode === 'repeticoes') return repetitionRows;
    if (!columnMap.plot || !columnMap.observation) return [];
    const groups = new Map<string, DataRow>();
    for (const row of filteredSourceRows) {
      const plot = String(row[columnMap.plot] ?? '').trim();
      if (!groups.has(plot)) {
        const base: DataRow = {};
        for (const column of identityColumns.filter((column) => column !== columnMap.observation)) base[column] = row[column];
        groups.set(plot, base);
      }
      const output = groups.get(plot)!;
      const type = String(row[columnMap.observation] ?? '').trim();
      for (const metric of selectedMetrics) {
        const key = `${type} · ${metric}`;
        if (pivotMetricColumns.includes(key) && isFilled(row[metric])) output[key] = row[metric];
      }
    }
    return Array.from(groups.values());
  }, [mode, filteredSourceRows, identityColumns, selectedMetrics, columnMap, pivotMetricColumns, repetitionRows]);

  const resultHeaders = useMemo(() => {
    if (mode === 'observacoes') return [...identityColumns, ...selectedMetrics];
    if (mode === 'repeticoes') {
      const base = [columnMap.name, columnMap.entryCode, columnMap.pedigree, columnMap.history, columnMap.observation]
        .filter((column): column is string => Boolean(column));
      return [...base, 'Variável', ...availableBlocks.map(blockHeader), 'Média'];
    }
    return [...identityColumns.filter((column) => column !== columnMap.observation), ...pivotMetricColumns];
  }, [mode, identityColumns, selectedMetrics, pivotMetricColumns, availableBlocks, columnMap]);

  const activeColumnFilterCount = Object.values(columnFilters).filter((value) => value.trim()).length;

  const heatmapValueHeaders = useMemo(() => {
    if (mode === 'observacoes') return selectedMetrics.filter((header) => resultHeaders.includes(header));
    if (mode === 'parcelas') return pivotMetricColumns.filter((header) => resultHeaders.includes(header));
    return [...availableBlocks.map(blockHeader), 'Média'].filter((header) => resultHeaders.includes(header));
  }, [mode, selectedMetrics, pivotMetricColumns, availableBlocks, resultHeaders]);
  const heatmapHeaderSet = useMemo(() => new Set(heatmapValueHeaders), [heatmapValueHeaders]);

  const resultRows = useMemo(() => {
    const activeFilters = Object.entries(columnFilters).filter(([, value]) => value.trim());
    const filteredRows = activeFilters.length
      ? transformedRows.filter((row) => activeFilters.every(([header, filter]) => {
        const value = heatmapHeaderSet.has(header) ? formatNumericVariable(row[header]) ?? displayValue(row[header]) : displayValue(row[header]);
        return normalize(value).includes(normalize(filter));
      }))
      : transformedRows;
    if (!sortConfig || !resultHeaders.includes(sortConfig.header)) return filteredRows;
    return filteredRows.map((row, index) => ({ row, index })).sort((a, b) => {
      const aValue = a.row[sortConfig.header];
      const bValue = b.row[sortConfig.header];
      const aFilled = isFilled(aValue);
      const bFilled = isFilled(bValue);
      if (!aFilled && !bFilled) return a.index - b.index;
      if (!aFilled) return 1;
      if (!bFilled) return -1;
      const comparison = compareCellValues(aValue, bValue);
      return comparison === 0 ? a.index - b.index : sortConfig.direction === 'asc' ? comparison : -comparison;
    }).map(({ row }) => row);
  }, [transformedRows, columnFilters, sortConfig, resultHeaders, heatmapHeaderSet]);
  const heatmapScales = useMemo(() => buildHeatmapScales(
    resultRows,
    heatmapValueHeaders,
    mode === 'repeticoes' ? (row) => String(row['Variável'] ?? '') : undefined,
  ), [resultRows, heatmapValueHeaders, mode]);

  function getHeatmapStyle(row: DataRow, header: string) {
    if (!heatmapEnabled || !heatmapHeaderSet.has(header)) return undefined;
    const scaleKey = mode === 'repeticoes' ? String(row['Variável'] ?? '') : header;
    return heatmapCellStyle(row[header], heatmapScales.get(scaleKey), heatmapDirection);
  }

  function displayTableValue(value: CellValue, header: string) {
    if (heatmapHeaderSet.has(header)) return formatNumericVariable(value) ?? displayValue(value);
    return displayValue(value);
  }

  const totalPlots = useMemo(() => columnMap.plot
    ? new Set(rows.map((row) => String(row[columnMap.plot!] ?? '')).filter(Boolean)).size : 0,
  [rows, columnMap.plot]);

  const noteCount = useMemo(() => filteredSourceRows.reduce((total, row) => total + selectedMetrics.filter((metric) => isFilled(row[metric])).length, 0), [filteredSourceRows, selectedMetrics]);

  async function loadFile(file: File) {
    setLoading(true);
    setError('');
    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data, { type: 'array', cellDates: true });
      const firstSheet = workbook.SheetNames[0];
      if (!firstSheet) throw new Error('A planilha não possui abas legíveis.');
      const matrix = XLSX.utils.sheet_to_json<CellValue[]>(workbook.Sheets[firstSheet], { header: 1, defval: '', raw: true });
      const rawHeaders = (matrix[0] ?? []).map((value, index) => String(value || `Coluna ${index + 1}`).trim());
      const analyzedHeaders = analyzeSingleLocationHeaders(rawHeaders);
      const observationColumn = analyzedHeaders.columns.observation;
      const parsedRows = matrix.slice(1).filter((row) => row.some(isFilled)).map((values) => Object.fromEntries(rawHeaders.map((header, index) => [header, values[index] ?? ''])) as DataRow);
      const types = observationColumn
        ? Array.from(new Set(parsedRows.map((row) => String(row[observationColumn] ?? '').trim()).filter(Boolean))).sort(naturalCompare)
        : [];
      const metrics = analyzedHeaders.metricColumns;
      const populatedMetrics = metrics.filter((metric) => parsedRows.some((row) => isFilled(row[metric])));
      const populatedTypes = observationColumn ? types.filter((type) => parsedRows.some((row) => String(row[observationColumn] ?? '').trim() === type && metrics.some((metric) => isFilled(row[metric])))) : [];
      setFileName(file.name);
      setSheetName(firstSheet);
      setHeaders(rawHeaders);
      setRows(parsedRows);
      setSelectedTypes(populatedTypes);
      setSelectedMetrics(populatedMetrics);
      setMode('observacoes');
      setOnlyWithValues(true);
      setColumnFilters({});
      setSortConfig(null);
      setMetricSearch('');
      setTypeSearch('');
      setCopyStatus('idle');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível ler esse arquivo.');
      setRows([]);
      setHeaders([]);
      setColumnFilters({});
      setSortConfig(null);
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

  function toggleType(type: string) {
    setSelectedTypes((current) => current.includes(type) ? current.filter((item) => item !== type) : [...current, type]);
    setColumnFilters({});
    setSortConfig(null);
    setCopyStatus('idle');
  }

  function toggleMetric(metric: string) {
    setSelectedMetrics((current) => current.includes(metric) ? current.filter((item) => item !== metric) : [...current, metric]);
    setColumnFilters({});
    setSortConfig(null);
    setCopyStatus('idle');
  }

  function updateColumnFilter(header: string, value: string) {
    setColumnFilters((current) => ({ ...current, [header]: value }));
    setCopyStatus('idle');
  }

  function switchMode(nextMode: ViewMode) {
    setMode(nextMode);
    setColumnFilters({});
    setSortConfig(null);
    setCopyStatus('idle');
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
    const sheet = XLSX.utils.json_to_sheet(resultRows, { header: resultHeaders });
    applyTwoDecimalSheetFormat(sheet, resultRows, resultHeaders, heatmapValueHeaders);
    const stem = safeFileStem(fileName) || 'phenome';
    if (format === 'xlsx') {
      const workbook = XLSX.utils.book_new();
      const exportSheetName = mode === 'parcelas' ? 'Por parcela' : mode === 'repeticoes' ? 'Repetições' : isPlotDataset ? 'Plots' : 'Observações';
      XLSX.utils.book_append_sheet(workbook, sheet, exportSheetName);
      XLSX.writeFile(workbook, `${stem}_filtrado.xlsx`);
    } else {
      const csv = XLSX.utils.sheet_to_csv(sheet, { FS: ';' });
      const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${stem}_filtrado.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    }
  }

  async function copyData() {
    if (!resultRows.length) return;
    const clipboardRows = [
      resultHeaders,
      ...resultRows.map((row) => resultHeaders.map((header) => displayTableValue(row[header], header))),
    ];
    const text = clipboardRows
      .map((row) => row.map((value) => value.replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t'))
      .join('\r\n');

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

  const visibleMetricOptions = metricColumns.filter((metric) => normalize(metric).includes(normalize(metricSearch)));
  const visibleTypeOptions = availableTypes.filter((type) => normalize(type).includes(normalize(typeSearch)));

  return (
    <main className="app-shell">
      <header className="topbar">
        <img className="gdm-logo" src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/gdm.svg`} alt="GDM · Evolving agriculture" width="170" height="56" />
        <div><p className="eyebrow">{t("Phenome · Avaliações de campo")}</p><h1>{t("Organizador de notas de parcelas")}</h1></div>
        <div className="topbar-actions"><div className="privacy-badge">{t("Processamento local")}</div><LanguageSwitch /></div>
      </header>

      <nav className="workflow-tabs" aria-label={t("Tipo de análise")} role="tablist">
        <button id="single-location-tab" type="button" role="tab" aria-controls="single-location-panel" aria-selected={activeWorkspace === 'single'} className={activeWorkspace === 'single' ? 'active' : ''} onClick={() => setActiveWorkspace('single')}><span>{t("Local único")}</span><small>{t("Observations e Plots")}</small></button>
        <button id="multi-location-tab" type="button" role="tab" aria-controls="multi-location-panel" aria-selected={activeWorkspace === 'multi'} className={activeWorkspace === 'multi' ? 'active' : ''} onClick={() => setActiveWorkspace('multi')}><span>{t("Multi-location")}</span><small>{t("Médias por genótipo")}</small></button>
      </nav>

      <div id="single-location-panel" className="workflow-panel" role="tabpanel" aria-labelledby="single-location-tab" hidden={activeWorkspace !== 'single'}>
      <section className="intro">
        <div><span className="step-label">{t("01 · Importar")}</span><h2>{t("Transforme sua extração em uma tabela pronta para análise.")}</h2><p>{t("O app reconhece automaticamente extrações de Observations ou Plots, identifica as colunas estruturais e cria os filtros adequados para cada formato.")}</p></div>
        <div className={`dropzone ${dragging ? 'is-dragging' : ''} ${rows.length ? 'has-file' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={handleDrop}>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleInput} aria-label={t("Selecionar arquivo do Phenome")} />
          <div className="file-icon" aria-hidden="true">XLS</div>
          <div className="drop-copy"><strong>{loading ? t("Lendo a planilha…") : rows.length ? fileName : t("Arraste o arquivo para cá")}</strong><span>{rows.length ? t('{count} registros · aba {sheet}', { count: rows.length.toLocaleString('pt-BR'), sheet: sheetName }) : t("ou selecione um arquivo .xlsx, .xls ou .csv")}</span>{rows.length > 0 && <em className="file-type-badge">{isPlotDataset ? t("Extração detectada · Plots") : t("Extração detectada · Observations")}</em>}</div>
          <button className="button primary" type="button" onClick={() => inputRef.current?.click()} disabled={loading}>{rows.length ? t("Trocar arquivo") : t("Selecionar arquivo")}</button>
        </div>
        {error && <p className="error-message" role="alert">{errorText(error)}</p>}
      </section>

      {!rows.length ? (
        <section className="empty-preview" aria-label={t("Como funciona")}>
          <div className="preview-head"><span className="step-label">{t("02 · Filtrar e transformar")}</span><span className="preview-pill">{t("Formato identificado automaticamente no upload")}</span></div>
          <div className="preview-grid">
            <article><span>1</span><h3>{t("Importe")}</h3><p>{t("A ferramenta diferencia Observations de Plots pelos cabeçalhos da própria extração.")}</p></article>
            <article><span>2</span><h3>{t("Segmente")}</h3><p>{t("Em Observations, filtre os tipos encontrados; em Plots, trabalhe diretamente com uma linha por parcela.")}</p></article>
            <article><span>3</span><h3>{t("Exporte")}</h3><p>{t("Baixe em Excel ou CSV por observação, por parcela ou comparando as repetições de cada genótipo.")}</p></article>
          </div>
        </section>
      ) : (
        <section className="workspace">
          <aside className="filters">
            <div className="section-heading"><span className="step-label">{t("02 · Configurar")}</span><button className="text-button" type="button" onClick={() => { setSelectedTypes(selectableTypes); setSelectedMetrics(metricColumns.filter((metric) => rows.some((row) => isFilled(row[metric])))); setColumnFilters({}); setSortConfig(null); setTypeSearch(''); setCopyStatus('idle'); }}>{t("Restaurar")}</button></div>
            {columnMap.observation ? <div className="filter-group">
              <div className="filter-title"><label>{t("Segmentação · Observation name")}</label><span>{selectedTypes.length}/{selectableTypes.length} {t("ativas")}</span></div>
              {availableTypes.length > 8 && <input id="type-search" className="search-input" value={typeSearch} onChange={(event) => setTypeSearch(event.target.value)} placeholder={t("Buscar valor…")} />}
              <div className="quick-actions"><button type="button" onClick={() => { setSelectedTypes(selectableTypes); setColumnFilters({}); setSortConfig(null); setCopyStatus('idle'); }}>{t("Todos")}</button><button type="button" onClick={() => { setSelectedTypes([]); setColumnFilters({}); setSortConfig(null); setCopyStatus('idle'); }}>{t("Limpar")}</button><span className="detected-values">{availableTypes.length} {t("valores detectados")}</span></div>
              <div className="type-grid">{visibleTypeOptions.map((type) => {
                const stats = typeStats.get(type) ?? { filled: 0, total: 0 };
                const enabled = stats.filled > 0;
                return <button key={type} type="button" className={`type-chip ${selectedTypes.includes(type) ? 'selected' : ''}`} onClick={() => toggleType(type)} disabled={!enabled} aria-pressed={selectedTypes.includes(type)} title={t('{filled} com dados de {total} registros', { filled: stats.filled.toLocaleString('pt-BR'), total: stats.total.toLocaleString('pt-BR') })}><span>{type}</span><small>{stats.filled.toLocaleString('pt-BR')}/{stats.total.toLocaleString('pt-BR')}</small></button>;
              })}</div>
            </div> : <div className="dataset-card"><span>{t("Formato detectado")}</span><strong>Plots</strong><p>{t("Cada linha representa um plot. FEID, Name/Nome, Entry code/Código de entrada, Plot name/Nome da parcela e Block/Bloco são identificadores. Pedigree e Selection history são opcionais.")}</p></div>}
            <div className="filter-group">
              <div className="filter-title"><label htmlFor="metric-search">{t("Colunas de valores")}</label><span>{selectedMetrics.length}/{metricColumns.length}</span></div>
              <input id="metric-search" className="search-input" value={metricSearch} onChange={(event) => setMetricSearch(event.target.value)} placeholder={t("Buscar coluna…")} />
              <div className="quick-actions"><button type="button" onClick={() => { setSelectedMetrics(metricColumns.filter((metric) => (metricCounts.get(metric) ?? 0) > 0)); setColumnFilters({}); setSortConfig(null); setCopyStatus('idle'); }}>{t("Com dados")}</button><button type="button" onClick={() => { setSelectedMetrics(metricColumns); setColumnFilters({}); setSortConfig(null); setCopyStatus('idle'); }}>{t("Todas")}</button><button type="button" onClick={() => { setSelectedMetrics([]); setColumnFilters({}); setSortConfig(null); setCopyStatus('idle'); }}>{t("Limpar")}</button></div>
              <div className="metric-list">{visibleMetricOptions.map((metric) => (
                <label key={metric} className="metric-option"><input type="checkbox" checked={selectedMetrics.includes(metric)} onChange={() => toggleMetric(metric)} /><span className="custom-check" aria-hidden="true">✓</span><span className="metric-name">{metric}</span><span className={`count-badge ${(metricCounts.get(metric) ?? 0) > 0 ? 'has-count' : ''}`}>{(metricCounts.get(metric) ?? 0).toLocaleString('pt-BR')}</span></label>
              ))}</div>
            </div>
            <label className="toggle-row"><span><strong>{t("Somente linhas com nota")}</strong><small>{t("Oculta registros vazios nas colunas escolhidas")}</small></span><input type="checkbox" checked={onlyWithValues} onChange={(event) => { setOnlyWithValues(event.target.checked); setColumnFilters({}); setSortConfig(null); setCopyStatus('idle'); }} /><span className="toggle" aria-hidden="true" /></label>
          </aside>

          <div className="results">
            <div className="results-toolbar"><div><span className="step-label">{t("03 · Visualizar e exportar")}</span><h2>{isPlotDataset ? t("Tabela de plots") : t("Tabela transformada")}</h2></div><div className="view-switch" aria-label={t("Formato da tabela")}><button type="button" className={mode === 'observacoes' ? 'active' : ''} onClick={() => switchMode('observacoes')}>{isPlotDataset ? t("Por plot") : t("Por observação")}</button>{!isPlotDataset && <button type="button" className={mode === 'parcelas' ? 'active' : ''} onClick={() => switchMode('parcelas')}>{t("Por parcela")}</button>}<button type="button" className={mode === 'repeticoes' ? 'active' : ''} onClick={() => switchMode('repeticoes')}>{t("Por repetições")}</button></div></div>
            {mode === 'repeticoes' && <p className="view-description"><strong>{availableBlocks.length} {availableBlocks.length === 1 ? t("Block detectado") : t("Blocks detectados")}.</strong> {t("Cada linha combina genótipo")}{columnMap.observation ? t(", observação") : ''} {t("e variável; a média considera os Blocks com valores numéricos disponíveis.")}</p>}
            <div className="stats-row"><div><span>{isPlotDataset ? t("Plots na base") : t("Parcelas na base")}</span><strong>{totalPlots.toLocaleString('pt-BR')}</strong></div><div><span>{t("Linhas no resultado")}</span><strong>{resultRows.length.toLocaleString('pt-BR')}</strong></div><div><span>{t("Notas encontradas")}</span><strong>{noteCount.toLocaleString('pt-BR')}</strong></div></div>
            {selectedMetrics.length === 0 ? <div className="table-message"><strong>{t("Escolha pelo menos uma coluna de valores.")}</strong><span>{t("Use a lista à esquerda para montar a tabela.")}</span></div> : transformedRows.length === 0 ? <div className="table-message"><strong>{t("Nenhuma nota encontrada com esses filtros.")}</strong><span>{columnMap.observation ? t("Tente outro tipo de observação ou desative “Somente linhas com nota”.") : t("Tente outras colunas ou desative “Somente linhas com nota”.")}</span></div> : (
              <><div className="table-wrap"><table><thead><tr className="header-row">{resultHeaders.map((header) => {
                const activeSort = sortConfig?.header === header ? sortConfig.direction : null;
                const sortLabel = activeSort === 'asc' ? t("Ordem crescente: A–Z ou menor–maior") : activeSort === 'desc' ? t("Ordem decrescente: Z–A ou maior–menor") : t("Ordenar esta coluna");
                return <th key={header} aria-sort={activeSort === 'asc' ? 'ascending' : activeSort === 'desc' ? 'descending' : 'none'}><div className="th-content"><span>{header}</span><button className={`sort-button ${activeSort ? 'active' : ''}`} type="button" onClick={() => toggleSort(header)} aria-label={`${sortLabel}: ${header}`} title={t('{label}. Clique para alterar.', { label: sortLabel })}>{activeSort === 'asc' ? '↑' : activeSort === 'desc' ? '↓' : '↕'}</button></div></th>;
              })}</tr><tr className="filter-row">{resultHeaders.map((header) => <th key={`filter-${header}`}><input className="column-filter" value={columnFilters[header] ?? ''} onChange={(event) => updateColumnFilter(header, event.target.value)} placeholder={t("Filtrar…")} aria-label={t('Filtrar coluna {header}', { header })} /></th>)}</tr></thead><tbody>{resultRows.length ? resultRows.map((row, rowIndex) => <tr key={rowIndex}>{resultHeaders.map((header) => {
                const heatmapStyle = getHeatmapStyle(row, header);
                return <td key={header} className={`${isFilled(row[header]) ? '' : 'empty-cell'}${heatmapStyle ? ' heatmap-cell' : ''}`} style={heatmapStyle}>{displayTableValue(row[header], header) || '—'}</td>;
              })}</tr>) : <tr><td className="no-filter-results" colSpan={resultHeaders.length}>{t("Nenhuma linha corresponde aos filtros das colunas.")}</td></tr>}</tbody></table></div>
              <div className="table-footer"><div className="table-summary"><span>{resultRows.length.toLocaleString('pt-BR')} {resultRows.length === 1 ? t("linha filtrada") : t("linhas filtradas")}</span>{activeColumnFilterCount > 0 && <button className="text-button" type="button" onClick={() => { setColumnFilters({}); setCopyStatus('idle'); }}>{t("Limpar")} {activeColumnFilterCount} {activeColumnFilterCount === 1 ? t("filtro") : t("filtros")}</button>}<HeatmapControls enabled={heatmapEnabled} direction={heatmapDirection} onEnabledChange={setHeatmapEnabled} onDirectionChange={setHeatmapDirection} /></div><div className="export-actions"><button className={`button secondary copy-button ${copyStatus}`} type="button" onClick={() => void copyData()} disabled={!resultRows.length}>{copyStatus === 'copied' ? t("Dados copiados!") : copyStatus === 'error' ? t("Não foi possível copiar") : t("Copiar dados")}</button><button className="button secondary" type="button" onClick={() => exportData('csv')}>{t("Baixar CSV")}</button><button className="button primary" type="button" onClick={() => exportData('xlsx')}>{t("Baixar Excel")}</button></div></div></>
            )}
          </div>
        </section>
      )}
      </div>

      <div id="multi-location-panel" className="workflow-panel" role="tabpanel" aria-labelledby="multi-location-tab" hidden={activeWorkspace !== 'multi'}>
        <MultiLocationWorkspace />
      </div>

      <footer><span>Phenome OBS</span><p>{t("Ferramenta local para organizar extrações de campo e médias multi-location.")}</p></footer>
    </main>
  );
}
