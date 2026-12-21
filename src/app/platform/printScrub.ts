// PDF print pageLink label scrub (patrol 1652) — standalone so
// operations does not pull the editor node view into its bundle.
/**
 * Patrol 1652 (export uncertain): PDF print captures the live
 * editor DOM, where a pageLink to a concealed page (encrypted /
 * unreadable / trashed) still shows its stored label — every other
 * export masks it to "Missing page". Scrub those labels for the
 * print, keep author aliases and visible titles, restore after.
 * Covers editor node views (data-page-id) and embed html links
 * (href="#/page/<id>", no alias marker — embed html is concealed
 * at render, so a concealed label there is masked again harmlessly).
 */
export function scrubPrintPageLinks(
  root: ParentNode,
  titleOf: (id: string) => string | null,
): () => void {
  const restore: Array<() => void> = [];
  root.querySelectorAll<HTMLElement>('.page-link').forEach((el) => {
    if (el.dataset.alias) return;
    const href = el.getAttribute('href') ?? '';
    const id =
      el.dataset.pageId || (href.startsWith('#/page/') ? href.slice('#/page/'.length) : '');
    if (!id || titleOf(id) !== null) return;
    const original = el.textContent;
    const icon = el.querySelector('.page-link-icon');
    el.textContent = 'Missing page';
    if (icon) el.prepend(icon);
    restore.push(() => {
      el.textContent = original;
      if (icon) el.prepend(icon);
    });
  });
  return () => restore.forEach((undo) => undo());
}
