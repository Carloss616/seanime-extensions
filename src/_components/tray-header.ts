export interface TrayHeaderOptions {
  title?: string;
  subtitle?: string;
  /** Raster only (SeaImage blocks .svg); "" renders no icon. */
  iconUrl?: string;
  right?: unknown[];
}

const ICON_PX = 36;
export function trayHeader(
  tray: $ui.Tray,
  opts: TrayHeaderOptions = {},
): unknown {
  const title = String(opts.title ?? __MANIFEST_NAME__);
  // String(): a goja-wrapped "" is truthy and would reach tray.img(""), which
  // panics "src is required". Same for subtitle and tray.text.
  const iconUrl =
    opts.iconUrl == null ? __MANIFEST_ICON__ : String(opts.iconUrl);
  // With a custom title, the manifest name moves here so the plugin stays
  // identifiable.
  const subtitle =
    opts.subtitle != null
      ? String(opts.subtitle)
      : opts.title != null
        ? String(__MANIFEST_NAME__)
        : "";

  // Without these, flex minWidth:0 breaks long titles mid-word.
  const wrapStyle = {
    overflowWrap: "break-word",
    wordBreak: "normal",
  } as const;
  const textCol: unknown[] = [
    tray.text(title, {
      style: {
        fontWeight: "700",
        fontSize: "1.15rem",
        lineHeight: "1.2",
        letterSpacing: "0.01em",
        ...wrapStyle,
      },
    }),
  ];
  if (subtitle) {
    textCol.push(
      tray.text(subtitle, {
        style: {
          fontSize: "0.8rem",
          lineHeight: "1.3",
          opacity: "0.55",
          ...wrapStyle,
        },
      }),
    );
  }

  // A sibling of the text column so it centers on title+subtitle, not the
  // title line alone.
  const row: unknown[] = [];
  if (iconUrl) {
    row.push(
      tray.img(iconUrl, {
        width: `${ICON_PX}px`,
        height: `${ICON_PX}px`,
        style: { borderRadius: "8px", objectFit: "contain", flexShrink: "0" },
      }),
    );
  }
  row.push(
    tray.stack(textCol, { gap: 1, style: { flex: "1", minWidth: "0" } }),
  );
  if (opts.right?.length) {
    row.push(
      tray.flex(opts.right, {
        gap: 2,
        style: { alignItems: "center", flexShrink: "0" },
      }),
    );
  }

  // No border: callers add a divider as a page-stack sibling (joinDividers) so
  // the page gap spaces it evenly.
  return tray.flex(row, { gap: 3, style: { alignItems: "center" } });
}
