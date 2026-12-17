import React, { useState, useEffect, useCallback } from 'react';
import { useFcgi } from '../hooks/useFcgi.ts';
import { Pager } from '../components/Pager.tsx';
import { usePagination } from '../lib/pagination.ts';

interface GroupRow {
  id: number;
  name: string;
}

interface GroupItem extends GroupRow {
  memberCount: number;
}

interface LoadGroupsResponse {
  groups?: GroupRow[];
}

interface UserGroupRow {
  user_id: number;
  group_id: number;
}

interface LoadUserGroupsResponse {
  user_groups?: UserGroupRow[];
}

interface UserRow {
  id: number;
  name: string;
}

interface LoadUsersResponse {
  users?: UserRow[];
}

interface GroupFormData {
  name: string;
}

const INITIAL_FORM_DATA: GroupFormData = {
  name: '',
};

export function GroupsPage() {
  const { fcgiFetch } = useFcgi();

  const [groups, setGroups] = useState<GroupItem[]>([]);
  const paging = usePagination(groups);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [formData, setFormData] = useState<GroupFormData>(INITIAL_FORM_DATA);
  const [submitting, setSubmitting] = useState(false);

  const [editingGroup, setEditingGroup] = useState<GroupItem | null>(null);
  const [editFormData, setEditFormData] = useState<GroupFormData>(INITIAL_FORM_DATA);
  const [submittingEdit, setSubmittingEdit] = useState(false);

  const [allUsers, setAllUsers] = useState<UserRow[]>([]);
  const [originalMemberIds, setOriginalMemberIds] = useState<Set<number>>(new Set());
  const [checkedUserIds, setCheckedUserIds] = useState<Set<number>>(new Set());
  const [loadingMembership, setLoadingMembership] = useState(false);

  const [deletingGroup, setDeletingGroup] = useState<GroupItem | null>(null);
  const [submittingDelete, setSubmittingDelete] = useState(false);

  const loadGroups = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [groupsData, membershipData] = await Promise.all([
        fcgiFetch<LoadGroupsResponse>('/load_objects.fcgi?object=groups', {
          method: 'POST',
          body: JSON.stringify({ object: 'groups' }),
        }),
        fcgiFetch<LoadUserGroupsResponse>('/load_objects.fcgi?object=user_groups', {
          method: 'POST',
          body: JSON.stringify({ object: 'user_groups' }),
        }),
      ]);

      const memberCounts = new Map<number, number>();
      for (const row of membershipData.user_groups || []) {
        memberCounts.set(row.group_id, (memberCounts.get(row.group_id) ?? 0) + 1);
      }

      setGroups(
        (groupsData.groups || []).map((group) => ({
          ...group,
          memberCount: memberCounts.get(group.id) ?? 0,
        }))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar grupos');
    } finally {
      setLoading(false);
    }
  }, [fcgiFetch]);

  useEffect(() => {
    loadGroups();
  }, [loadGroups]);

  const closeCreateModal = () => {
    setShowModal(false);
    setFormData(INITIAL_FORM_DATA);
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.name.trim().length === 0) {
      setError('O nome do grupo é obrigatório');
      return;
    }
    try {
      setSubmitting(true);
      setError(null);

      await fcgiFetch('/create_objects.fcgi?object=groups', {
        method: 'POST',
        body: JSON.stringify({
          object: 'groups',
          values: [{ name: formData.name }],
        }),
      });

      closeCreateModal();
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar grupo');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEdit = async (group: GroupItem) => {
    setEditingGroup(group);
    setEditFormData({ name: group.name });
    setLoadingMembership(true);
    setError(null);
    try {
      const [usersData, membershipData] = await Promise.all([
        fcgiFetch<LoadUsersResponse>('/load_objects.fcgi?object=users', {
          method: 'POST',
          body: JSON.stringify({ object: 'users' }),
        }),
        fcgiFetch<LoadUserGroupsResponse>('/load_objects.fcgi?object=user_groups', {
          method: 'POST',
          body: JSON.stringify({ object: 'user_groups', where: { group_id: group.id } }),
        }),
      ]);

      setAllUsers(usersData.users || []);
      const memberIds = new Set((membershipData.user_groups || []).map((row) => row.user_id));
      setOriginalMemberIds(memberIds);
      setCheckedUserIds(new Set(memberIds));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar membros do grupo');
    } finally {
      setLoadingMembership(false);
    }
  };

  const toggleMember = (userId: number) => {
    setCheckedUserIds((prev) => {
      const next = new Set(prev);
      if (next.has(userId)) {
        next.delete(userId);
      } else {
        next.add(userId);
      }
      return next;
    });
  };

  const handleEditGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGroup) return;
    if (editFormData.name.trim().length === 0) {
      setError('O nome do grupo é obrigatório');
      return;
    }
    try {
      setSubmittingEdit(true);
      setError(null);

      if (editFormData.name !== editingGroup.name) {
        await fcgiFetch('/modify_objects.fcgi?object=groups', {
          method: 'POST',
          body: JSON.stringify({
            object: 'groups',
            values: { name: editFormData.name },
            where: { id: editingGroup.id },
          }),
        });
      }

      const toAdd = [...checkedUserIds].filter((id) => !originalMemberIds.has(id));
      const toRemove = [...originalMemberIds].filter((id) => !checkedUserIds.has(id));

      let membershipErrorMessage: string | null = null;
      try {
        await Promise.all([
          ...toAdd.map((userId) =>
            fcgiFetch('/create_objects.fcgi?object=user_groups', {
              method: 'POST',
              body: JSON.stringify({
                object: 'user_groups',
                values: [{ user_id: userId, group_id: editingGroup.id }],
              }),
            })
          ),
          ...toRemove.map((userId) =>
            fcgiFetch('/destroy_objects.fcgi?object=user_groups', {
              method: 'POST',
              body: JSON.stringify({
                object: 'user_groups',
                where: { user_id: userId, group_id: editingGroup.id },
              }),
            })
          ),
        ]);
      } catch (membershipErr) {
        const message =
          membershipErr instanceof Error ? membershipErr.message : 'Erro ao atualizar membros';
        membershipErrorMessage = message.toLowerCase().includes('duplicate')
          ? 'Alguns membros já estavam associados a este grupo; a lista foi recarregada.'
          : message;
      }

      setEditingGroup(null);
      setEditFormData(INITIAL_FORM_DATA);
      setAllUsers([]);
      setOriginalMemberIds(new Set());
      setCheckedUserIds(new Set());
      await loadGroups();
      if (membershipErrorMessage) {
        setError(membershipErrorMessage);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar grupo');
    } finally {
      setSubmittingEdit(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!deletingGroup) return;
    try {
      setSubmittingDelete(true);
      setError(null);
      await fcgiFetch('/destroy_objects.fcgi?object=groups', {
        method: 'POST',
        body: JSON.stringify({
          object: 'groups',
          where: { id: deletingGroup.id },
        }),
      });
      setDeletingGroup(null);
      await loadGroups();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir grupo');
    } finally {
      setSubmittingDelete(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h2 aria-label="Groups" className="text-2xl font-bold tracking-tight text-ink">
            Grupos
          </h2>
          <p className="text-sm text-muted mt-1">
            Organize usuários em grupos para compor regras de acesso
          </p>
        </div>

        <button
          onClick={() => setShowModal(true)}
          className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover transition-colors"
        >
          Novo Grupo
        </button>
      </div>

      {error && (
        <div className="mb-6 rounded-lg bg-danger-soft border border-danger-line p-4 text-sm text-danger">
          {error}
        </div>
      )}

      {/* Group table */}
      <div className="rounded-xl border border-line bg-surface overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-muted">Carregando grupos...</div>
        ) : groups.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted">
            Nenhum grupo cadastrado no momento.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-6 py-3.5 font-semibold">ID</th>
                  <th className="px-6 py-3.5 font-semibold">Nome</th>
                  <th className="px-6 py-3.5 font-semibold">Membros</th>
                  <th className="px-6 py-3.5 font-semibold text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {paging.visible.map((group) => (
                  <tr key={group.id} className="hover:bg-surface-2 transition-colors">
                    <td className="px-6 py-4 font-mono text-xs text-muted">{group.id}</td>
                    <td className="px-6 py-4 font-medium text-ink">{group.name}</td>
                    <td className="px-6 py-4 font-mono text-xs text-ink">
                      {group.memberCount}
                    </td>
                    <td className="px-6 py-4 text-right space-x-2">
                      <button
                        onClick={() => handleOpenEdit(group)}
                        aria-label={`Editar ${group.name}`}
                        className="text-xs font-semibold text-link hover:text-link-hover px-2.5 py-1 rounded border border-line hover:bg-surface-2 transition-colors"
                      >
                        Editar
                      </button>
                      <button
                        onClick={() => setDeletingGroup(group)}
                        aria-label={`Excluir ${group.name}`}
                        className="text-xs font-semibold text-danger hover:text-danger-hover px-2.5 py-1 rounded border border-danger-line hover:bg-danger-soft transition-colors"
                      >
                        Excluir
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && (
          <Pager
            page={paging.page}
            pageSize={paging.pageSize}
            total={paging.total}
            onPageChange={paging.setPage}
            onPageSizeChange={paging.setPageSize}
          />
        )}
      </div>

      {/* Modal create group */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-line bg-surface p-6">
            <div className="flex items-center justify-between mb-4 border-b border-line pb-3">
              <h3 className="text-lg font-bold text-ink">Cadastrar Grupo</h3>
              <button
                onClick={closeCreateModal}
                className="text-muted hover:text-ink text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateGroup} className="space-y-4">
              <div>
                <label
                  htmlFor="groupName"
                  className="block text-xs font-semibold uppercase tracking-wider text-ink mb-1"
                >
                  Nome
                </label>
                <input
                  id="groupName"
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  required
                  placeholder="Ex: Administradores"
                  className="w-full rounded-lg border border-line bg-surface-2 px-3.5 py-2 text-sm text-ink placeholder-muted focus:border-focus focus:outline-none focus:ring-1 focus:ring-focus"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeCreateModal}
                  className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-2 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50 transition-colors"
                >
                  {submitting ? 'Salvando...' : 'Salvar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal edit group */}
      {editingGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-xl border border-line bg-surface p-6">
            <div className="flex items-center justify-between mb-4 border-b border-line pb-3">
              <h3 className="text-lg font-bold text-ink">Editar Grupo</h3>
              <button
                onClick={() => setEditingGroup(null)}
                className="text-muted hover:text-ink text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleEditGroup} className="space-y-4">
              <div>
                <label
                  htmlFor="editGroupName"
                  className="block text-xs font-semibold uppercase tracking-wider text-ink mb-1"
                >
                  Nome
                </label>
                <input
                  id="editGroupName"
                  type="text"
                  value={editFormData.name}
                  onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
                  required
                  placeholder="Ex: Administradores"
                  className="w-full rounded-lg border border-line bg-surface-2 px-3.5 py-2 text-sm text-ink placeholder-muted focus:border-focus focus:outline-none focus:ring-1 focus:ring-focus"
                />
              </div>

              <div>
                <span className="block text-xs font-semibold uppercase tracking-wider text-ink mb-1">
                  Membros
                </span>
                {loadingMembership ? (
                  <p className="text-xs text-muted p-2">Carregando membros...</p>
                ) : allUsers.length === 0 ? (
                  <p className="text-xs text-muted p-2">Nenhum usuário cadastrado.</p>
                ) : (
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-line bg-surface-2 p-2 space-y-1">
                    {allUsers.map((user) => (
                      <label
                        key={user.id}
                        className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-surface-2 text-sm text-ink cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checkedUserIds.has(user.id)}
                          onChange={() => toggleMember(user.id)}
                          className="rounded border-line bg-surface text-link focus:ring-focus"
                        />
                        {user.name}
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingGroup(null)}
                  className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-2 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submittingEdit}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50 transition-colors"
                >
                  {submittingEdit ? 'Salvando...' : 'Salvar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal confirm delete group */}
      {deletingGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-line bg-surface p-6">
            <div className="flex items-center justify-between mb-4 border-b border-line pb-3">
              <h3 className="text-lg font-bold text-ink">Confirmar Exclusão</h3>
              <button
                onClick={() => setDeletingGroup(null)}
                className="text-muted hover:text-ink text-sm"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4">
              <p className="text-sm text-ink">
                Tem certeza que deseja remover o grupo{' '}
                <span className="font-semibold text-ink">{deletingGroup.name}</span>?
              </p>
              <p className="text-xs text-danger bg-danger-soft p-3 rounded-lg border border-danger-line">
                Esta ação removerá permanentemente o grupo e suas associações de membros.
              </p>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setDeletingGroup(null)}
                  className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-2 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleDeleteGroup}
                  disabled={submittingDelete}
                  className="rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-on-primary hover:bg-danger-hover disabled:opacity-50 transition-colors"
                >
                  {submittingDelete ? 'Excluindo...' : 'Confirmar Exclusão'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
