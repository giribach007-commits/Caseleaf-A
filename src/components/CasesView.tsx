import { Archive, Briefcase, Plus, Trash2, UserPlus, Users, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { CaseMember, CaseRecord } from '../../shared/types';
import { apiFetch, formatDate } from '../lib/api';

interface CasesViewProps {
  token: string;
  cases: CaseRecord[];
  activeCaseId: string | null;
  onSelectCase: (caseId: string) => void;
  onRefreshCases: () => Promise<void>;
}

const INDIAN_JURISDICTIONS = [
  'India — General',
  'Supreme Court of India',
  'Delhi High Court',
  'Bombay High Court',
  'Karnataka High Court',
  'Madras High Court',
  'Calcutta High Court',
  'NCLT / NCLAT',
  'District / Commercial Court',
];

export function CasesView({
  token,
  cases,
  activeCaseId,
  onSelectCase,
  onRefreshCases,
}: CasesViewProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [jurisdiction, setJurisdiction] = useState('India — General');
  const [forum, setForum] = useState('');
  const [description, setDescription] = useState('');
  const [relevantFrom, setRelevantFrom] = useState('');
  const [relevantTo, setRelevantTo] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Members modal
  const [membersCase, setMembersCase] = useState<CaseRecord | null>(null);
  const [members, setMembers] = useState<CaseMember[]>([]);
  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<'editor' | 'viewer'>('viewer');

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch<{ caseRecord: CaseRecord }>('/api/cases', {
        method: 'POST',
        token,
        body: {
          title: title.trim(),
          referenceNo: referenceNo.trim(),
          jurisdiction,
          forum: forum.trim(),
          description: description.trim(),
          relevantFrom: relevantFrom || null,
          relevantTo: relevantTo || null,
        },
      });
      setCreateOpen(false);
      setTitle('');
      setReferenceNo('');
      setForum('');
      setDescription('');
      setRelevantFrom('');
      setRelevantTo('');
      await onRefreshCases();
      onSelectCase(res.caseRecord.id);
      setNotice(`Created matter "${res.caseRecord.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create case.');
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreSample = async () => {
    setError('');
    try {
      const res = await apiFetch<{ caseRecord: CaseRecord }>('/api/cases/sample', {
        method: 'POST',
        token,
      });
      await onRefreshCases();
      onSelectCase(res.caseRecord.id);
      setNotice('Fictional sample case is ready.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create sample case.');
    }
  };

  const handleArchiveToggle = async (c: CaseRecord) => {
    await apiFetch(`/api/cases/${c.id}`, {
      method: 'PATCH',
      token,
      body: { isArchived: !c.isArchived },
    });
    await onRefreshCases();
  };

  const handleDelete = async (c: CaseRecord) => {
    setError('');
    try {
      await apiFetch(`/api/cases/${c.id}`, { method: 'DELETE', token });
      await onRefreshCases();
      setNotice(`Deleted "${c.title}" and purged its documents.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete case.');
    }
  };

  const openMembers = async (c: CaseRecord) => {
    setError('');
    try {
      const res = await apiFetch<{ members: CaseMember[] }>(`/api/cases/${c.id}/members`, { token });
      setMembersCase(c);
      setMembers(res.members);
      setMemberEmail('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load case members.');
    }
  };

  const addMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!membersCase || !memberEmail.trim()) return;
    setError('');
    try {
      await apiFetch(`/api/cases/${membersCase.id}/members`, {
        method: 'POST',
        token,
        body: { email: memberEmail.trim(), role: memberRole },
      });
      await openMembers(membersCase);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add member.');
    }
  };

  const removeMember = async (userId: string) => {
    if (!membersCase) return;
    await apiFetch(`/api/cases/${membersCase.id}/members/${userId}`, { method: 'DELETE', token });
    await openMembers(membersCase);
  };

  const hasSample = cases.some((c) => c.isSample);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-medium text-[#122B21]">Cases &amp; matters</h1>
          <p className="text-sm text-[#4E6058]">
            Every case is strictly isolated in search, citations, storage, and exports. Only added members can view its files.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!hasSample && (
            <button
              type="button"
              onClick={handleRestoreSample}
              className="px-3.5 py-2 text-xs font-medium text-[#122B21] bg-white border border-[#CED7D1] hover:bg-[#F3F6F4] rounded-lg whitespace-nowrap"
            >
              Load sample case
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-lg whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> New case
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3.5 text-sm text-[#842029] bg-[#FDF2F2] border border-[#F1C9CC] rounded-lg">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3.5 text-sm text-[#1B4332] bg-[#EFF5F1] border border-[#C6DBD0] rounded-lg">
          {notice}
        </div>
      )}

      {cases.length === 0 ? (
        <div className="p-10 text-center bg-white border border-[#DDE4DF] rounded-xl space-y-3">
          <p className="text-sm font-medium text-[#14221C]">No cases yet</p>
          <p className="text-xs text-[#5E7068]">Create your first matter or load the fictional sample case to explore.</p>
          <button
            type="button"
            onClick={handleRestoreSample}
            className="px-4 py-2 text-xs font-medium text-white bg-[#1B4332] rounded-lg"
          >
            Load sample case
          </button>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {cases.map((c) => {
            const isActive = c.id === activeCaseId;
            return (
              <article
                key={c.id}
                className={`bg-white border rounded-xl p-5 flex flex-col justify-between gap-4 ${
                  isActive ? 'border-[#1B4332]' : 'border-[#DDE4DF]'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectCase(c.id)}
                      className="text-left space-y-0.5 min-w-0"
                    >
                      <h2 className="font-display text-lg font-medium text-[#122B21] hover:underline leading-snug">
                        {c.title}
                      </h2>
                      <p className="text-xs text-[#5E7068] tabular-nums">
                        {c.referenceNo ? `${c.referenceNo} · ` : ''}
                        {c.jurisdiction}
                        {c.isSample ? ' · Fictional sample' : ''}
                      </p>
                    </button>
                    <Briefcase className="w-4 h-4 text-[#8F6D26] shrink-0 mt-1" />
                  </div>
                  {c.description && (
                    <p className="text-xs text-[#4E6058] leading-relaxed line-clamp-3">{c.description}</p>
                  )}
                  <p className="text-[11px] text-[#5E7068] tabular-nums">
                    Role: {c.role} · Updated {formatDate(c.updatedAt)}
                    {c.documentCount !== undefined ? ` · ${c.documentCount} sources` : ''}
                    {isActive ? ' · Active' : ''}
                  </p>
                </div>

                <div className="pt-3 border-t border-[#EAEFEA] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => onSelectCase(c.id)}
                    className="font-medium text-[#1B4332] hover:underline"
                  >
                    {isActive ? 'Open workspace' : 'Switch to case'}
                  </button>
                  <div className="flex items-center gap-3 text-[#51625A]">
                    <button
                      type="button"
                      onClick={() => openMembers(c)}
                      className="inline-flex items-center gap-1 hover:text-[#122B21]"
                    >
                      <Users className="w-3.5 h-3.5" /> Members
                    </button>
                    {c.role === 'owner' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleArchiveToggle(c)}
                          className="inline-flex items-center gap-1 hover:text-[#122B21]"
                        >
                          <Archive className="w-3.5 h-3.5" /> {c.isArchived ? 'Restore' : 'Archive'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(c)}
                          className="inline-flex items-center gap-1 text-[#842029] hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5" /> Delete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Create case modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <form onSubmit={handleCreate} className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-medium text-[#122B21]">Create new case</h3>
              <button type="button" onClick={() => setCreateOpen(false)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#14221C] mb-1">Case / matter title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Sharma Textiles v. Horizon Exports"
                  className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#14221C] mb-1">Reference / docket no.</label>
                  <input
                    type="text"
                    value={referenceNo}
                    onChange={(e) => setReferenceNo(e.target.value)}
                    placeholder="CS(COMM)/120/2025"
                    className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#14221C] mb-1">Jurisdiction</label>
                  <select
                    value={jurisdiction}
                    onChange={(e) => setJurisdiction(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg bg-white"
                  >
                    {INDIAN_JURISDICTIONS.map((j) => (
                      <option key={j} value={j}>
                        {j}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#14221C] mb-1">Relevant from</label>
                  <input
                    type="date"
                    value={relevantFrom}
                    onChange={(e) => setRelevantFrom(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#14221C] mb-1">Relevant to</label>
                  <input
                    type="date"
                    value={relevantTo}
                    onChange={(e) => setRelevantTo(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#14221C] mb-1">Brief summary</label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  placeholder="Optional scope or key issues…"
                  className="w-full px-3 py-2 text-sm border border-[#CED7D1] rounded-lg"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button type="button" onClick={() => setCreateOpen(false)} className="px-3.5 py-2 text-xs text-[#4E6058]">
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-white bg-[#1B4332] hover:bg-[#143326] rounded-lg"
              >
                {saving ? 'Creating…' : 'Create case'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Members modal */}
      {membersCase && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <div className="bg-white border border-[#DDE4DF] rounded-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-medium text-[#122B21] truncate pr-2">
                Members — {membersCase.title}
              </h3>
              <button type="button" onClick={() => setMembersCase(null)} className="p-1 text-[#51625A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-[#EAEFEA] border border-[#DDE4DF] rounded-lg">
              {members.map((m) => (
                <div key={m.userId} className="p-3 flex items-center justify-between text-xs gap-2">
                  <div className="min-w-0">
                    <p className="font-medium text-[#122B21] truncate">{m.fullName}</p>
                    <p className="text-[#5E7068] truncate">{m.email} · {m.role}</p>
                  </div>
                  {membersCase.role === 'owner' && m.role !== 'owner' && (
                    <button
                      type="button"
                      onClick={() => removeMember(m.userId)}
                      className="text-[#842029] hover:underline shrink-0"
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
            {membersCase.role === 'owner' && (
              <form onSubmit={addMember} className="space-y-2.5 pt-1">
                <p className="text-xs font-medium text-[#14221C]">Add registered colleague</p>
                <div className="flex gap-2">
                  <input
                    type="email"
                    required
                    value={memberEmail}
                    onChange={(e) => setMemberEmail(e.target.value)}
                    placeholder="colleague@chambers.in"
                    className="flex-1 px-3 py-1.5 text-xs border border-[#CED7D1] rounded-md"
                  />
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as 'editor' | 'viewer')}
                    className="px-2 py-1.5 text-xs border border-[#CED7D1] rounded-md bg-white"
                  >
                    <option value="viewer">Viewer</option>
                    <option value="editor">Editor</option>
                  </select>
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1B4332] rounded-md"
                >
                  <UserPlus className="w-3.5 h-3.5" /> Add member
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
