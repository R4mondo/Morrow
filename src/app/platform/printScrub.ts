// PDF print pageLink label scrub (patrol 1652) — standalone so
// operations does not pull the editor node view into its bundle.
/**
 * Patrol 1652 (export uncertain): PDF print captures the live
 * editor DOM, where a pageLink to a concealed page (encrypted /
 * unreadable / trashed) still shows its stored label — every other
 * export masks it to "Missing page". Scrub those labels for the
 * print, keep author aliases and visible titles, restore after.
 * Covers editor node views (data-link-id: the stored id, stamped
 * whether or not it resolves — patrol 1712: a trashed id-only link
 * renders its stored label with data-page-id='' and href='#', so
 * keying on the resolved id alone skipped exactly that shape; an
 * is-missing link with no id at all masks too) and embed html links
 * (href="#/page/<id>", no alias marker — embed html is concealed
 * at render, so a concealed label there is masked again harmlessly).
 * href/title are stripped for the print as well, so no internal
 * link annotation or tooltip carries the concealed id/title.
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
      el.dataset.linkId ||
      el.dataset.pageId ||
      (href.startsWith('#/page/') ? href.slice('#/page/'.length) : '');
    const concealed = id ? titleOf(id) === null : el.classList.contains('is-missing');
    if (!concealed) return;
    const original = el.textContent;
    const originalTitle = el.getAttribute('title');
    const icon = el.querySelector('.page-link-icon');
    // patrol 1722: the concealed page's icon (custom emoji alt
    // included) does not ride into the print either
    el.textContent = 'Missing page';
    el.setAttribute('href', '#');
    el.removeAttribute('title');
    restore.push(() => {
      el.textContent = original;
      if (icon) el.prepend(icon);
      if (href) el.setAttribute('href', href);
      else el.removeAttribute('href');
      if (originalTitle !== null) el.setAttribute('title', originalTitle);
    });
  });
  return () => restore.forEach((undo) => undo());
}
