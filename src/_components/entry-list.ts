// Takes `tray` rather than closing over it: the build inlines this into
// serialized $ui.register callbacks, which can't see module scope.
//
// Rows declare what they have; the present pieces render dot-separated in a
// fixed order: {year} · {status} · {warn} · c.{chapter} · Open ↗ · Open →
// `actions` stay pre-built because their onClick handlers close over
// per-plugin state.

import { LABEL_STYLE } from "./text";

export interface EntryListRow {
  cover?: string;
  title: string;
  year?: number;
  status?: {
    label: string;
    intent?: $ui.BadgeComponentIntent;
  } & $ui.ComponentProps;
  warn?: {
    label: string;
    tooltip?: string;
    intent?: $ui.BadgeComponentIntent;
  } & $ui.ComponentProps;
  chapter?: number | string;
  openExternal?: { href: string; tooltip?: string };
  // A handler id from ctx.eventHandler: the component has no ctx to make one.
  openInPlace?: { onClick?: string; tooltip?: string };
  actions?: unknown[];
  opacity?: number;
}

export interface EntryListConfig {
  headerLabel: string;
  rows: EntryListRow[];
  totalCount: number;
  searchActive: boolean;
  searchFieldRef: $ui.FieldRef<string>;
  searchPlaceholder: string;
  onSearch: string;
  onClearSearch: string;
  inlineActions?: unknown[];
  emptyText: string;
  noMatchText: string;
  showSearchRow?: boolean; // default true
  searchButtonLabel?: string; // default "🔍 Search"
  showHeaderCount?: boolean; // default true
}

function initialsCover(tray: $ui.Tray, name: string): unknown {
  const label = String(name);
  const clean = label.replace(/[^a-zA-Z0-9]/g, "");
  const initials = (clean.slice(0, 2) || "?").toUpperCase();
  let h = 0;
  for (let i = 0; i < label.length; i++) {
    h = (h * 31 + label.charCodeAt(i)) % 360;
  }
  // tray.flex, not a div: a div's display:flex didn't always apply in the tray.
  return tray.flex(
    [
      tray.text(initials, {
        style: {
          fontSize: "0.85rem",
          fontWeight: "700",
          lineHeight: "1",
          textAlign: "center",
          color: "rgba(255,255,255,0.9)",
        },
      }),
    ],
    {
      style: {
        width: "44px",
        height: "62px",
        borderRadius: "4px",
        background: `hsl(${h}, 45%, 38%)`,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: "0",
      },
    },
  );
}

export function entryList(tray: $ui.Tray, cfg: EntryListConfig): unknown {
  const coverBox = (src: string | undefined, title: string) => {
    // String(): a Go-wrapped src (e.g. media.coverImage.large) fails
    // tray.img's string type assertion.
    const url = src != null ? String(src).trim() : "";
    if (url) {
      return tray.img({
        src: url,
        style: {
          width: "44px",
          height: "62px",
          objectFit: "cover",
          borderRadius: "4px",
          flexShrink: "0",
        },
      });
    }
    return initialsCover(tray, title);
  };

  // seanime's tray.badge is a 1.2rem inline-flex box; plain text rides a
  // line-height:1.5 box and lands 1-2px off its center. Every non-badge
  // segment gets the badge's box so all centers match.
  const SEG_BOX = {
    display: "inline-flex",
    alignItems: "center",
    height: "1.2rem",
    lineHeight: "1",
  };

  const dotSep = () =>
    tray.span("·", {
      style: {
        ...SEG_BOX,
        opacity: "0.35",
        fontSize: "0.75rem",
        margin: "0 2px",
      },
    });

  const subLineSegments = (row: EntryListRow): unknown[] => {
    const segs: unknown[] = [];
    if (row.year != null) {
      segs.push(
        tray.span(String(row.year), {
          style: { ...SEG_BOX, opacity: "0.55", fontSize: "0.75rem" },
        }),
      );
    }
    if (row.status) {
      segs.push(
        tray.badge(row.status.label, {
          intent: row.status.intent ?? "gray",
          size: "sm",
          // Spread only when set: a present-but-undefined key reaches the Go
          // binding and panics "expected string, got nil".
          ...(row.status.style ? { style: row.status.style } : {}),
          ...(row.status.className ? { className: row.status.className } : {}),
        }),
      );
    }
    if (row.warn) {
      const badge = tray.badge(row.warn.label, {
        intent: row.warn.intent ?? "warning",
        size: "sm",
        ...(row.warn.style ? { style: row.warn.style } : {}),
        ...(row.warn.className ? { className: row.warn.className } : {}),
      });
      segs.push(
        row.warn.tooltip
          ? tray.tooltip(badge, { text: row.warn.tooltip })
          : badge,
      );
    }
    if (row.chapter != null && row.chapter !== "") {
      segs.push(
        tray.span(`c.${row.chapter}`, {
          style: { ...SEG_BOX, opacity: "0.7", fontSize: "0.75rem" },
        }),
      );
    }
    const linkStyle: Record<string, string> = {
      ...SEG_BOX,
      background: "transparent",
      border: "none",
      padding: "0",
      minHeight: "0",
      fontSize: "0.75rem",
      fontWeight: "500",
      opacity: "0.75",
      textDecoration: "underline",
      whiteSpace: "nowrap",
    };
    if (row.openExternal?.href) {
      const link = tray.a([tray.span("Open ↗")], {
        href: row.openExternal.href,
        target: "_blank",
        style: linkStyle,
      });
      segs.push(
        row.openExternal.tooltip
          ? tray.tooltip(link, { text: row.openExternal.tooltip })
          : link,
      );
    }
    if (row.openInPlace) {
      const button = tray.button("Open →", {
        onClick: row.openInPlace.onClick,
        size: "sm",
        intent: "gray-subtle",
        style: linkStyle,
      });
      segs.push(
        row.openInPlace.tooltip
          ? tray.tooltip(button, { text: row.openInPlace.tooltip })
          : button,
      );
    }
    return segs;
  };

  const entryRow = (row: EntryListRow) => {
    const segs = subLineSegments(row);
    const subLineChildren: unknown[] = [];
    segs.forEach((seg, i) => {
      if (i > 0) subLineChildren.push(dotSep());
      subLineChildren.push(seg);
    });
    const middle = tray.stack(
      [
        // tray.text panics on a falsy text; titles from $storage may be empty.
        tray.text(String(row.title || "Untitled"), {
          style: {
            fontWeight: "600",
            fontSize: "0.9rem",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          },
        }),
        // seanime wraps a tooltip badge in a block div that inherits
        // line-height 1.5, so it aligns by baseline and drifts. We can't style
        // that div, but it inherits lineHeight:1 from this row.
        tray.flex(subLineChildren, {
          gap: 0,
          style: { alignItems: "center", lineHeight: "1" },
        }),
      ],
      { gap: 1, style: { flex: "1", minWidth: "0" } },
    );
    const rowChildren: unknown[] = [
      coverBox(row.cover, String(row.title || "Untitled")),
      middle,
    ];
    for (const a of row.actions ?? []) rowChildren.push(a);
    return tray.flex(rowChildren, {
      gap: 2,
      style: {
        alignItems: "center",
        padding: "8px",
        borderRadius: "4px",
        background: "rgba(255,255,255,0.02)",
        opacity: row.opacity != null ? String(row.opacity) : "1",
      },
    });
  };

  const headerCount = cfg.searchActive
    ? `${cfg.rows.length} / ${cfg.totalCount}`
    : `${cfg.totalCount}`;
  const headerText =
    cfg.showHeaderCount === false
      ? cfg.headerLabel
      : `${cfg.headerLabel} (${headerCount})`;
  const header = tray.flex(
    [
      tray.div(
        [
          tray.text(headerText, {
            style: LABEL_STYLE,
          }),
        ],
        { style: { flex: "1", alignSelf: "center" } },
      ),
      ...(cfg.inlineActions ?? []),
    ],
    {
      gap: 2,
      style: { alignItems: "center" },
    },
  );

  const out: unknown[] = [];
  out.push(header);

  if (cfg.showSearchRow !== false && cfg.totalCount > 0) {
    const searchRowChildren: unknown[] = [
      tray.div(
        [
          tray.input(cfg.searchPlaceholder, {
            fieldRef: cfg.searchFieldRef,
          }),
        ],
        { style: { flex: "1", minWidth: "0" } },
      ),
      tray.button(cfg.searchButtonLabel ?? "🔍 Search", {
        onClick: cfg.onSearch,
        size: "sm",
      }),
    ];
    if (cfg.searchActive) {
      searchRowChildren.push(
        tray.tooltip(
          tray.button("✕", { onClick: cfg.onClearSearch, size: "sm" }),
          { text: "Clear search" },
        ),
      );
    }
    out.push(
      tray.flex(searchRowChildren, {
        gap: 2,
        style: { alignItems: "end" },
      }),
    );
  }

  if (cfg.totalCount === 0) {
    out.push(
      tray.text(cfg.emptyText, {
        style: {
          fontSize: "0.8rem",
          opacity: "0.5",
          textAlign: "center",
          padding: "8px 0",
        },
      }),
    );
  } else if (cfg.rows.length === 0 && cfg.searchActive) {
    out.push(
      tray.text(cfg.noMatchText, {
        style: {
          fontSize: "0.8rem",
          opacity: "0.5",
          textAlign: "center",
          padding: "8px 0",
        },
      }),
    );
  } else {
    for (const row of cfg.rows) out.push(entryRow(row));
  }

  // Its own stack so the caller's page gap can't leak into the rows.
  return tray.stack(out, { gap: 2 });
}
