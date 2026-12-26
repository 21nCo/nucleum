/** How many links `bulkLinkRows` builds, enough to tell a bounded lookup from a scan. */
export const BULK_LINK_COUNT = 5_000;

/** One stored `record_links` row between two records, carrying `tags`. */
export function linkRow(from: string, to: string, tags: unknown) {
  return {
    id: `${from}:${to}:linkType=direct`,
    in: from,
    fromResource: from.split(':')[0],
    out: to,
    toResource: to.split(':')[0],
    linkType: 'direct',
    tags
  };
}

/** Note links that each carry their own tag and one tag they all share, `linkTag:bulk`. */
export function bulkLinkRows(count = BULK_LINK_COUNT) {
  return Array.from({ length: count }, (_, index) =>
    linkRow(`node:bulk-${index}`, 'node:bulk', ['linkTag:bulk', `linkTag:bulk-${index}`]));
}
