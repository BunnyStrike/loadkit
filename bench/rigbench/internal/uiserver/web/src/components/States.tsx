/**
 * The API's error strings are written to be shown to an operator verbatim -
 * they name the failing check ("switch the box's session mode and retry").
 * Replacing them with a generic message throws away the only actionable part,
 * so this component displays them as-is.
 *
 * `whitespace-pre-wrap` matters here, not just cosmetically: some of these
 * strings are deliberately multi-line - profile.noRunsError
 * (internal/profile/profile.go) lists every device/platform pair the index
 * actually holds, one per line, specifically so an operator can see what to
 * pass instead of just being told "no runs". A plain `<div>` collapses
 * newlines per normal HTML whitespace rules and turns that list back into a
 * single run-on sentence, defeating the reason it was built as a list in the
 * first place (2026-08-09 whole-branch review, finding 2).
 * `whitespace-pre-wrap` preserves the line breaks and still wraps long lines,
 * so it does not reintroduce unbounded-width scrolling for the common
 * single-line case.
 */
export function ErrorState({ message }: { message: string }) {
  return (
    <div role="alert" className="rounded border border-line bg-surface p-4 text-sm whitespace-pre-wrap">
      {message}
    </div>
  );
}

export function EmptyState({ message }: { message: string }) {
  return <div className="p-4 text-sm text-muted">{message}</div>;
}
