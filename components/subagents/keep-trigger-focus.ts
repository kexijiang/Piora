// React detaches refs before removing a history row. Its replacement can be
// mounted in the same commit, after Escape already returned focus to the row.
export function keepSubagentTriggerFocus(button: HTMLButtonElement | null) {
  if (!button) return;
  return () => {
    const doc = button.ownerDocument;
    if (doc.activeElement !== button) return;
    const { id, dataset: { subagentOwner } } = button;
    if (!id || !subagentOwner) return;

    queueMicrotask(() => {
      if (button.isConnected || doc.activeElement !== doc.body) return;
      const next = doc.getElementById(id);
      // Tool call IDs can be reused. Only hand off to the same session and
      // task, and never override a new focus choice or open a hidden panel.
      if (next?.dataset.subagentOwner !== subagentOwner || next.closest("[inert]") || !next.getClientRects().length) return;
      next.focus({ preventScroll: true });
    });
  };
}
