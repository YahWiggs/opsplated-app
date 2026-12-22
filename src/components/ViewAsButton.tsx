/** Opens the app the way this person sees it. Only shown to owners. */
export function ViewAsButton({ locationId, userId, name, label = "View as" }: { locationId: string; userId: string; name: string; label?: string }) {
  return (
    <form method="post" action="/api/view-as">
      <input type="hidden" name="intent" value="start" />
      <input type="hidden" name="locationId" value={locationId} />
      <input type="hidden" name="userId" value={userId} />
      <button className="btn small secondary" aria-label={`View the app as ${name}`} style={{ whiteSpace: "nowrap" }}>{label}</button>
    </form>
  );
}
