// No margin: the parent stack's gap spaces it, keeping the rhythm uniform.

export function divider(tray: $ui.Tray): unknown {
  return tray.div([], {
    style: { borderTop: "1px solid rgba(255,255,255,0.1)" },
  });
}

export function joinDividers(tray: $ui.Tray, blocks: unknown[]): unknown[] {
  const out: unknown[] = [];
  for (const b of blocks) {
    if (b == null) continue;
    if (out.length > 0) out.push(divider(tray));
    out.push(b);
  }
  return out;
}
