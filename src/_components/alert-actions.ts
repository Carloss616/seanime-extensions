// tray.alert can't host buttons, so its actions go in this box below it.
export function alertActions(tray: $ui.Tray, rows: unknown[]): unknown {
  return tray.div(
    [
      tray.div([], {
        style: {
          position: "absolute",
          top: "-7px",
          left: "50%",
          transform: "translateX(-50%)",
          width: "0",
          height: "0",
          borderLeft: "7px solid transparent",
          borderRight: "7px solid transparent",
          borderBottom: "7px solid rgba(255,255,255,0.18)",
        },
      }),
      tray.stack(rows, { gap: 2, style: { alignItems: "center" } }),
    ],
    {
      style: {
        position: "relative",
        padding: "12px",
        borderRadius: "8px",
        border: "1px solid rgba(255,255,255,0.18)",
        background: "rgba(255,255,255,0.04)",
      },
    },
  );
}
