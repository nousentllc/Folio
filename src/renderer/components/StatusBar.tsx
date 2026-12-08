import { useActiveTab, useStore } from '../store';

export function StatusBar(): JSX.Element | null {
  const tab = useActiveTab();
  if (!tab) return null;
  const dirtyForms = Object.keys(tab.formDrafts).length;
  const dirty = tab.dirtyOps || tab.annots.length > 0 || dirtyForms > 0;
  const activeJobs = useStore((state) => state.jobs.filter((job) => job.state === 'queued' || job.state === 'running').length);
  return (
    <div className="statusbar">
      <span>
        Page {tab.currentPage + 1} of {tab.pageCount}
      </span>
      <span>{Math.round(tab.scale * 100)}%</span>
      {!tab.editable && (
        <span className="ro-badge" title={tab.editableReason === 'encrypted' ? 'Password-protected PDFs are view-only in this version (editing arrives in Phase 4).' : 'This file could not be parsed for editing.'}>
          view-only{tab.editableReason ? ` · ${tab.editableReason}` : ''}
        </span>
      )}
      {tab.saving && <span className="form-badge">saving…</span>}
      {tab.mutating && <span className="form-badge">processing document…</span>}
      {tab.form.fields.length > 0 && (
        <span className="form-badge" title="Interactive AcroForm fields">
          {tab.form.fields.length} form field{tab.form.fields.length === 1 ? '' : 's'}
        </span>
      )}
      {(tab.form.hasXfa || tab.form.hasJavaScript || tab.form.fields.some((field) => !field.supported)) && (
        <span
          className="form-warning"
          title={tab.form.hasXfa
            ? 'XFA forms are preserved but view-only.'
            : tab.form.hasJavaScript
              ? 'Embedded form scripts are not executed.'
              : 'Some form fields are displayed but unsupported.'}
        >
          form limits
        </span>
      )}
      {tab.redactions.length > 0 && (
        <span className="form-warning" title="Pending copy-only secure redaction regions">
          {tab.redactions.length} area{tab.redactions.length === 1 ? '' : 's'} marked - not removed
        </span>
      )}
      <span className="status-flex" />
      {activeJobs > 0 && (
        <button className="status-jobs" onClick={() => useStore.setState({ conversionOpen: true })}>
          {activeJobs} background job{activeJobs === 1 ? '' : 's'}
        </button>
      )}
      {dirty && <span className="dirty-note">unsaved changes{dirtyForms > 0 ? ` · ${dirtyForms} form` : ''}</span>}
      <span className="status-path" title={tab.path ?? ''}>
        {tab.path ?? 'Untitled'}
      </span>
    </div>
  );
}
