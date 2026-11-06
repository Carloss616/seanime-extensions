// Helpers, not a base class: the two MU clients return different shapes.

type MURecord = $mu.Search.Record | $mu.Series.Response;

// MU ships the year as a string ("2019"); undefined for empty/non-numeric.
export function muRecordYear(record: MURecord): number | undefined {
  const year = record.year ? parseInt(record.year, 10) : undefined;
  return Number.isNaN(year) ? undefined : year;
}

// Fallback is the legacy `series.html?id=<num>`: it 308-redirects to the slug
// page server-side, while `/series/<num>` 404s outside MU's SPA.
export function muRecordUrl(record: MURecord): string {
  return (
    record.url ||
    `https://www.mangaupdates.com/series.html?id=${record.series_id}`
  );
}
