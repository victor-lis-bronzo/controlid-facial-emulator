import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useFcgi } from '../hooks/useFcgi.ts';
import { Badge, DANGER, INPUT, Loading, Notice, PageHeader, PRIMARY, SECONDARY } from '../components/ui.tsx';
import {
  MASK,
  PAGE_SIZE,
  createColumns,
  displayValue,
  editableColumns,
  filterConstraint,
  readableColumns,
  relatedAssociations,
  rowId,
  rowKey,
  wireValue,
} from '../lib/objects.ts';
import type { ObjectColumn, ObjectRow, ObjectType } from '../lib/objects.ts';

type View = 'data' | 'schema';

function LockIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function columnLabel(column: ObjectColumn): ReactNode {
  return (
    <>
      <span>{column.name}</span>
      {column.primaryKey && (
        <span className="ml-1.5 rounded bg-ink px-1 py-0.5 text-[9px] font-bold text-surface normal-case">PK</span>
      )}
      <span className="block text-[10px] font-normal normal-case text-muted">{column.type}</span>
    </>
  );
}

export function ObjectsPage() {
  const { fcgiFetch } = useFcgi();
  const [searchParams, setSearchParams] = useSearchParams();

  const [types, setTypes] = useState<ObjectType[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [view, setView] = useState<View>('data');
  const [page, setPage] = useState(0);
  const [filterColumn, setFilterColumn] = useState('');
  const [filterText, setFilterText] = useState('');
  const [appliedFilter, setAppliedFilter] = useState<{ column: string; text: string } | null>(null);

  const [rows, setRows] = useState<ObjectRow[]>([]);
  const [hasNext, setHasNext] = useState(false);
  const [loadingRows, setLoadingRows] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState<Record<string, string>>({});
  const [createError, setCreateError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Record<string, string>>({});
  const [editError, setEditError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ObjectRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [jump, setJump] = useState('');
  const tabsRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(
    () => types.find((t) => t.name === searchParams.get('tipo')) ?? types[0],
    [types, searchParams],
  );
  const selectedName = selected?.name;

  const loadCatalog = useCallback(async () => {
    try {
      const data = await fcgiFetch<{ objects?: ObjectType[] }>('/api/objects');
      setTypes(data.objects ?? []);
      setCatalogError(null);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Erro ao carregar os tipos de objeto');
    } finally {
      setLoadingCatalog(false);
    }
  }, [fcgiFetch]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // The selected tab is brought into view in the horizontal strip.
  useEffect(() => {
    const tab = tabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    tab?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [selectedName, types.length]);

  const loadRows = useCallback(async () => {
    if (!selected) return;
    setLoadingRows(true);
    setRowsError(null);
    try {
      const where = appliedFilter ? filterConstraint(selected, appliedFilter.column, appliedFilter.text) : null;
      const keys = selected.columns.filter((c) => c.primaryKey).map((c) => c.name);
      const data = await fcgiFetch<Record<string, ObjectRow[]>>(`/load_objects.fcgi?object=${selected.name}`, {
        method: 'POST',
        body: JSON.stringify({
          object: selected.name,
          // Sensitive columns are never requested, so they never reach the browser.
          fields: readableColumns(selected).map((c) => c.name),
          ...(where ? { where: [where] } : {}),
          ...(keys.length > 0 ? { order: [...keys, 'ascending'] } : {}),
          limit: PAGE_SIZE + 1,
          offset: page * PAGE_SIZE,
        }),
      });
      const loaded = data[selected.name] ?? [];
      setHasNext(loaded.length > PAGE_SIZE);
      setRows(loaded.slice(0, PAGE_SIZE));
    } catch (err) {
      setRows([]);
      setHasNext(false);
      setRowsError(err instanceof Error ? err.message : 'Erro ao carregar os registros');
    } finally {
      setLoadingRows(false);
    }
  }, [fcgiFetch, selected, page, appliedFilter]);

  useEffect(() => {
    void loadRows();
  }, [loadRows]);

  const resetTabState = () => {
    setView('data');
    setPage(0);
    setFilterColumn('');
    setFilterText('');
    setAppliedFilter(null);
    setCreating(false);
    setEditingId(null);
    setDeleting(null);
    setRows([]);
    setRowsError(null);
  };

  const selectType = (name: string) => {
    if (name === selectedName) return;
    resetTabState();
    setSearchParams({ tipo: name }, { replace: true });
  };

  const scrollTabs = (direction: -1 | 1) => {
    tabsRef.current?.scrollBy?.({ left: direction * 240, behavior: 'smooth' });
  };

  const jumpMatches = useMemo(() => {
    const q = jump.trim().toLowerCase();
    if (q === '') return [];
    return types.filter((t) => t.name.toLowerCase().includes(q) || t.label.toLowerCase().includes(q)).slice(0, 8);
  }, [jump, types]);

  const jumpTo = (name: string) => {
    selectType(name);
    setJump('');
  };

  const afterWrite = async () => {
    await Promise.all([loadRows(), loadCatalog()]);
  };

  const hasKey = selected?.columns.some((c) => c.primaryKey) ?? false;
  const canWrite = selected !== undefined && !selected.readOnly;

  const startCreate = () => {
    setEditingId(null);
    setCreateDraft({});
    setCreateError(null);
    setCreating(true);
  };

  const submitCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    const values: Record<string, string | number> = {};
    for (const column of createColumns(selected)) {
      const value = wireValue(column, createDraft[column.name] ?? '');
      if (value !== undefined) values[column.name] = value;
    }
    setBusy(true);
    setCreateError(null);
    try {
      await fcgiFetch(`/create_objects.fcgi?object=${selected.name}`, {
        method: 'POST',
        body: JSON.stringify({ object: selected.name, values: [values] }),
      });
      setCreating(false);
      await afterWrite();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Erro ao criar o registro');
    } finally {
      setBusy(false);
    }
  };

  const textOf = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

  const startEdit = (row: ObjectRow) => {
    if (!selected) return;
    setCreating(false);
    setEditError(null);
    setEditDraft(Object.fromEntries(editableColumns(selected).map((c) => [c.name, textOf(row[c.name])])));
    setEditingId(rowId(selected, row));
  };

  const submitEdit = async (row: ObjectRow) => {
    if (!selected) return;
    const values: Record<string, string | number | null> = {};
    for (const column of editableColumns(selected)) {
      const after = editDraft[column.name] ?? '';
      if (after === textOf(row[column.name])) continue;
      values[column.name] = wireValue(column, after) ?? (column.type === 'string' ? '' : null);
    }
    if (Object.keys(values).length === 0) {
      setEditingId(null);
      return;
    }
    setBusy(true);
    setEditError(null);
    try {
      await fcgiFetch(`/modify_objects.fcgi?object=${selected.name}`, {
        method: 'POST',
        body: JSON.stringify({ object: selected.name, values, where: rowKey(selected, row) }),
      });
      setEditingId(null);
      await afterWrite();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Erro ao salvar o registro');
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!selected || !deleting) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await fcgiFetch(`/destroy_objects.fcgi?object=${selected.name}`, {
        method: 'POST',
        body: JSON.stringify({ object: selected.name, where: rowKey(selected, deleting) }),
      });
      setDeleting(null);
      // Deleting the last row of a page goes back one page.
      if (rows.length === 1 && page > 0) setPage(page - 1);
      await afterWrite();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Erro ao excluir o registro');
    } finally {
      setBusy(false);
    }
  };

  const applyFilter = (e: FormEvent) => {
    e.preventDefault();
    setPage(0);
    setEditingId(null);
    setAppliedFilter(filterColumn && filterText.trim() !== '' ? { column: filterColumn, text: filterText } : null);
  };

  const clearFilter = () => {
    setFilterText('');
    setPage(0);
    setAppliedFilter(null);
  };

  const goToPage = (next: number) => {
    setEditingId(null);
    setPage(next);
  };

  const filterable = selected?.columns.filter((c) => !c.sensitive && !c.blob) ?? [];
  const rowsWritable = canWrite && hasKey;
  const canEditRows = rowsWritable && selected !== undefined && editableColumns(selected).length > 0;

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <PageHeader title="Objetos" subtitle="Todos os tipos de objeto que a API aceita, com busca rápida de tipo." />

      {catalogError && <Notice tone="error">{catalogError}</Notice>}
      {loadingCatalog && <Loading />}

      {selected && (
        <>
          {/* Tab strip + jump search */}
          <div className="flex items-end gap-2 border-b border-line">
            <button
              type="button"
              aria-label="Rolar abas para a esquerda"
              onClick={() => scrollTabs(-1)}
              className="px-2 py-2 text-muted hover:text-ink cursor-pointer"
            >
              ‹
            </button>
            <div
              ref={tabsRef}
              role="tablist"
              aria-label="Tipos de objeto"
              className="flex flex-1 gap-1 overflow-x-auto scroll-smooth [scrollbar-width:none]"
            >
              {types.map((type) => {
                const active = type.name === selected.name;
                return (
                  <button
                    key={type.name}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectType(type.name)}
                    className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium cursor-pointer transition-colors ${
                      active ? 'border-primary text-ink font-semibold' : 'border-transparent text-muted hover:text-ink'
                    }`}
                  >
                    {type.readOnly && (
                      <span role="img" aria-label="somente leitura" title="Somente leitura">
                        <LockIcon />
                      </span>
                    )}
                    {type.label}
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                        active ? 'bg-primary text-on-primary' : 'bg-surface-2 text-muted'
                      }`}
                    >
                      {type.rowCount}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              aria-label="Rolar abas para a direita"
              onClick={() => scrollTabs(1)}
              className="px-2 py-2 text-muted hover:text-ink cursor-pointer"
            >
              ›
            </button>
            <div className="relative mb-1.5 w-48 shrink-0">
              <input
                type="search"
                aria-label="Ir para o tipo"
                placeholder="Ir para o tipo…"
                value={jump}
                onChange={(e) => setJump(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && jumpMatches[0]) jumpTo(jumpMatches[0].name);
                  if (e.key === 'Escape') setJump('');
                }}
                className={`${INPUT} py-1.5`}
              />
              {jump.trim() !== '' && (
                <ul
                  role="listbox"
                  aria-label="Tipos encontrados"
                  className="absolute right-0 z-30 mt-1 max-h-64 w-64 overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-lg"
                >
                  {jumpMatches.length === 0 ? (
                    <li className="px-3 py-2 text-sm text-muted">Nenhum tipo encontrado.</li>
                  ) : (
                    jumpMatches.map((t) => (
                      <li key={t.name} role="option" aria-selected={false}>
                        <button
                          type="button"
                          onClick={() => jumpTo(t.name)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm text-ink hover:bg-surface-2 cursor-pointer"
                        >
                          <span>{t.label}</span>
                          <code className="text-[11px] text-muted">{t.name}</code>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              )}
            </div>
          </div>

          <section aria-label={`Tipo ${selected.label}`} className="rounded-xl border border-line bg-surface overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div className="flex items-center gap-3">
                <h3 className="text-base font-semibold text-ink">{selected.label}</h3>
                <code className="rounded bg-surface-2 px-2 py-0.5 text-xs text-muted">{selected.name}</code>
                {selected.custom && <Badge>Personalizado</Badge>}
                {selected.readOnly && (
                  <Badge tone="warn">
                    <LockIcon />
                    <span className="ml-1">Somente leitura</span>
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-3">
                {canWrite && view === 'data' && hasKey && (
                  <button type="button" className={PRIMARY} onClick={startCreate}>
                    Novo registro
                  </button>
                )}
                <div role="group" aria-label="Visualização" className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
                  {(['data', 'schema'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={view === v}
                      onClick={() => setView(v)}
                      className={`rounded-md px-3 py-1 text-sm font-medium cursor-pointer ${
                        view === v ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'
                      }`}
                    >
                      {v === 'data' ? 'Dados' : 'Esquema'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {selected.readOnly && (
              <div className="px-5 pt-4">
                <Notice tone="warn">
                  Somente leitura: este tipo não aceita criação, edição nem exclusão de registros.
                </Notice>
              </div>
            )}

            {view === 'schema' ? (
              <SchemaView type={selected} all={types} onOpen={jumpTo} />
            ) : (
              <div>
                <form onSubmit={applyFilter} className="flex flex-wrap items-end gap-3 px-5 pt-4">
                  <label className="block">
                    <span className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1">Coluna</span>
                    <select
                      aria-label="Coluna do filtro"
                      value={filterColumn}
                      onChange={(e) => setFilterColumn(e.target.value)}
                      className={INPUT}
                    >
                      <option value="">Escolha uma coluna</option>
                      {filterable.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1">Valor</span>
                    <input
                      aria-label="Valor do filtro"
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="Texto contém · número igual"
                      className={INPUT}
                    />
                  </label>
                  <button type="submit" className={SECONDARY} disabled={filterColumn === '' || filterText.trim() === ''}>
                    Filtrar
                  </button>
                  {appliedFilter && (
                    <button type="button" className={SECONDARY} onClick={clearFilter}>
                      Limpar filtro
                    </button>
                  )}
                </form>

                {rowsError && (
                  <div className="px-5 pt-4">
                    <Notice tone="error">{rowsError}</Notice>
                  </div>
                )}

                {creating && (
                  <form
                    onSubmit={submitCreate}
                    aria-label="Novo registro"
                    className="m-5 space-y-3 rounded-lg border border-line bg-surface-2 p-4"
                  >
                    <h4 className="text-sm font-semibold text-ink">Novo registro</h4>
                    {createError && <Notice tone="error">{createError}</Notice>}
                    {createColumns(selected).length === 0 ? (
                      <p className="text-sm text-muted">Este tipo não tem colunas que o formulário possa preencher.</p>
                    ) : (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {createColumns(selected).map((c) => (
                          <label key={c.name} className="block">
                            <span className="block text-xs font-semibold uppercase tracking-wider text-muted mb-1">
                              {c.name} <span className="normal-case font-normal">({c.type})</span>
                            </span>
                            <input
                              aria-label={`Novo ${c.name}`}
                              value={createDraft[c.name] ?? ''}
                              onChange={(e) => setCreateDraft({ ...createDraft, [c.name]: e.target.value })}
                              className={INPUT}
                            />
                          </label>
                        ))}
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <button type="button" className={SECONDARY} onClick={() => setCreating(false)}>
                        Cancelar
                      </button>
                      <button type="submit" className={PRIMARY} disabled={busy}>
                        {busy ? 'Salvando...' : 'Criar registro'}
                      </button>
                    </div>
                  </form>
                )}

                {loadingRows && rows.length === 0 ? (
                  <Loading />
                ) : rows.length === 0 && !rowsError ? (
                  <div className="p-8 text-center text-sm text-muted">
                    {appliedFilter ? 'Nenhum registro encontrado para o filtro.' : 'Nenhum registro neste tipo.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto mt-4">
                    <table className="w-full text-left text-sm">
                      <thead className="border-y border-line text-xs uppercase tracking-wider text-muted">
                        <tr>
                          {selected.columns.map((c) => (
                            <th key={c.name} scope="col" className="px-5 py-3 font-semibold">
                              {columnLabel(c)}
                            </th>
                          ))}
                          {rowsWritable && <th className="px-5 py-3 text-right font-semibold">Ações</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {rows.map((row) => {
                          const id = rowId(selected, row);
                          const editing = editingId === id;
                          return (
                            <RowView
                              key={id}
                              type={selected}
                              row={row}
                              editing={editing}
                              draft={editDraft}
                              setDraft={setEditDraft}
                              error={editing ? editError : null}
                              busy={busy}
                              canEdit={canEditRows}
                              canDelete={rowsWritable}
                              onEdit={() => startEdit(row)}
                              onCancel={() => setEditingId(null)}
                              onSave={() => void submitEdit(row)}
                              onDelete={() => {
                                setDeleteError(null);
                                setDeleting(row);
                              }}
                            />
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-sm text-muted">
                  <span>
                    {appliedFilter ? 'Resultado do filtro' : `${selected.rowCount} registro(s)`} · página {page + 1}
                  </span>
                  <div className="flex gap-2">
                    <button type="button" className={SECONDARY} disabled={page === 0 || loadingRows} onClick={() => goToPage(page - 1)}>
                      Anterior
                    </button>
                    <button type="button" className={SECONDARY} disabled={!hasNext || loadingRows} onClick={() => goToPage(page + 1)}>
                      Próxima
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {deleting && selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div
            role="dialog"
            aria-label="Confirmar exclusão"
            className="w-full max-w-md rounded-xl border border-line bg-surface p-6 space-y-4"
          >
            <h3 className="text-lg font-bold text-ink">Confirmar exclusão</h3>
            <p className="text-sm text-ink">
              Excluir o registro <code className="text-xs">{JSON.stringify(rowKey(selected, deleting))}</code> de{' '}
              <strong>{selected.name}</strong>?
            </p>
            {deleteError && <Notice tone="error">{deleteError}</Notice>}
            <div className="flex justify-end gap-3">
              <button type="button" className={SECONDARY} onClick={() => setDeleting(null)}>
                Cancelar
              </button>
              <button type="button" className={DANGER} disabled={busy} onClick={() => void confirmDelete()}>
                {busy ? 'Excluindo...' : 'Confirmar exclusão'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface RowViewProps {
  type: ObjectType;
  row: ObjectRow;
  editing: boolean;
  draft: Record<string, string>;
  setDraft: (draft: Record<string, string>) => void;
  error: string | null;
  busy: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: () => void;
  onDelete: () => void;
}

function RowView({
  type,
  row,
  editing,
  draft,
  setDraft,
  error,
  busy,
  canEdit,
  canDelete,
  onEdit,
  onCancel,
  onSave,
  onDelete,
}: RowViewProps) {
  const editable = new Set(editableColumns(type).map((c) => c.name));
  const label = rowId(type, row);
  return (
    <>
      {editing && error && (
        <tr>
          <td colSpan={type.columns.length + 1} className="px-5 pt-3">
            <Notice tone="error">{error}</Notice>
          </td>
        </tr>
      )}
      <tr className={editing ? 'bg-surface-2' : 'hover:bg-surface-2 transition-colors'}>
        {type.columns.map((c) => (
          <td key={c.name} className="px-5 py-3 align-middle text-ink">
            {editing && editable.has(c.name) ? (
              <input
                aria-label={`Editar ${c.name}`}
                value={draft[c.name] ?? ''}
                onChange={(e) => setDraft({ ...draft, [c.name]: e.target.value })}
                className={`${INPUT} py-1 font-mono`}
              />
            ) : c.sensitive ? (
              <span aria-label="valor oculto" className="font-mono text-muted">
                {MASK}
              </span>
            ) : (
              <span className={c.primaryKey || c.blob ? 'font-mono text-xs text-muted' : ''}>
                {displayValue(c, row[c.name])}
              </span>
            )}
          </td>
        ))}
        {(canEdit || canDelete) && (
          <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
            {editing ? (
              <>
                <button type="button" className={PRIMARY} disabled={busy} onClick={onSave}>
                  Salvar
                </button>
                <button type="button" className={SECONDARY} onClick={onCancel}>
                  Cancelar
                </button>
              </>
            ) : (
              <>
                {canEdit && (
                  <button
                    type="button"
                    aria-label={`Editar registro ${label}`}
                    onClick={onEdit}
                    className="text-xs font-semibold text-link hover:text-link-hover px-2.5 py-1 rounded border border-line hover:bg-surface-2 cursor-pointer"
                  >
                    Editar
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    aria-label={`Excluir registro ${label}`}
                    onClick={onDelete}
                    className="text-xs font-semibold text-danger hover:text-danger-hover px-2.5 py-1 rounded border border-danger-line hover:bg-danger-soft cursor-pointer"
                  >
                    Excluir
                  </button>
                )}
              </>
            )}
          </td>
        )}
      </tr>
    </>
  );
}

function SchemaView({ type, all, onOpen }: { type: ObjectType; all: ObjectType[]; onOpen: (name: string) => void }) {
  const related = relatedAssociations(type, all);
  return (
    <div className="space-y-5 p-5">
      <div className="overflow-x-auto">
        <table aria-label={`Esquema de ${type.name}`} className="w-full text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-wider text-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-semibold">Coluna</th>
              <th scope="col" className="px-3 py-2 font-semibold">Tipo</th>
              <th scope="col" className="px-3 py-2 font-semibold">Chave primária</th>
              <th scope="col" className="px-3 py-2 font-semibold">Descrição</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {type.columns.map((c) => (
              <tr key={c.name}>
                <td className="px-3 py-2 font-mono text-xs text-ink">{c.name}</td>
                <td className="px-3 py-2 font-mono text-xs text-muted">{c.type}</td>
                <td className="px-3 py-2">
                  {c.primaryKey ? <Badge tone="ok">PK</Badge> : <span className="text-muted">—</span>}
                </td>
                <td className="px-3 py-2 text-muted">
                  {c.sensitive
                    ? 'Sensível: o valor nunca é mostrado nem lido por esta tela.'
                    : c.blob
                      ? 'Binário (base64): a tela mostra só o tamanho.'
                      : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {related.length > 0 && (
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-muted mb-2">
            Tabelas de associação relacionadas
          </h4>
          <div className="flex flex-wrap gap-2">
            {related.map((r) => (
              <button
                key={r.name}
                type="button"
                onClick={() => onOpen(r.name)}
                className="rounded-lg border border-line px-3 py-1 text-sm text-link hover:bg-surface-2 cursor-pointer"
              >
                {r.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
