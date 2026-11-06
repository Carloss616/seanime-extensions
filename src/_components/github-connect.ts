import { ALERT_MENU_ITEM_STYLE, CAPTION_STYLE, LABEL_STYLE } from "./text";

export interface GithubConnectOptions {
  /** Non-null while a login poll is in flight; the code prompt takes over. */
  deviceStart: $gh.Login.DeviceCode | null;
  title?: string;
  connecting: boolean;
  /** Via any auth path: device-flow token or PAT. */
  connected: boolean;
  /** Defaults to `connected`. PAT-only connections pass false: a PAT lives in
   *  config, so there's no token for Disconnect to clear. */
  disconnectable?: boolean;
  connectEvent: string;
  disconnectEvent: string;
  status?: ConnectStatusInput;
  connectedActions?: { label: string; onClick: string; disabled?: boolean }[];
  connectHint?: string;
}

export interface ConnectStatusInput {
  connected: boolean;
  syncing?: boolean;
  lastSyncedAt?: number; // ms epoch
  via?: string;
}

export interface ConnectStatus {
  badge: { label: string; intent: $ui.BadgeComponentIntent } | null;
  text: string | null;
  via: string;
}

export function connectStatus(o: ConnectStatusInput): ConnectStatus {
  if (!o.connected)
    return {
      badge: { label: "Not connected", intent: "gray" },
      text: null,
      via: "",
    };
  if (o.syncing) return { badge: null, text: "Syncing…", via: "" };
  const label = o.lastSyncedAt && o.lastSyncedAt > 0 ? "Synced" : "Connected";
  return { badge: { label, intent: "success" }, text: null, via: o.via ?? "" };
}

// entry-list's SEG_BOX: plain text centers on the 1.2rem badge only in its box.
const SEG_BOX: Record<string, string> = {
  display: "inline-flex",
  alignItems: "center",
  height: "1.2rem",
  lineHeight: "1",
};

function statusRow(tray: $ui.Tray, s: ConnectStatus): unknown {
  const segs: unknown[] = [];
  if (s.badge) {
    segs.push(tray.badge(s.badge.label, { intent: s.badge.intent }));
  }
  if (s.text) {
    segs.push(
      tray.span(s.text, {
        style: { ...SEG_BOX, fontSize: "0.7rem", opacity: "0.7" },
      }),
    );
  }
  if (s.via) {
    segs.push(
      tray.span(`· via ${s.via}`, {
        style: {
          ...SEG_BOX,
          fontSize: "0.7rem",
          opacity: "0.55",
          marginLeft: "6px",
        },
      }),
    );
  }
  return tray.flex(segs, {
    gap: 0,
    style: { alignItems: "center", lineHeight: "1" },
  });
}

// The user taps an anchor: an anchor's href is suppressed when it also has
// onClick, and there's no open-URL API.
function deviceCodePrompt(
  tray: $ui.Tray,
  start: $gh.Login.DeviceCode,
): unknown {
  return tray.stack(
    [
      tray.flex(
        [
          tray.text("Enter this code at GitHub", { style: CAPTION_STYLE }),
          tray.text(start.user_code, {
            style: {
              fontSize: "1.25rem",
              fontWeight: "700",
              letterSpacing: "0.15em",
            },
          }),
        ],
        { direction: "column", gap: 1 },
      ),
      tray.anchor({
        text: "Open GitHub ↗",
        href: start.verification_uri,
        target: "_blank",
      }),
      tray.text("Waiting for authorization…", { style: CAPTION_STYLE }),
    ],
    { gap: 2 },
  );
}

function actionsMenu(tray: $ui.Tray, o: GithubConnectOptions): unknown {
  // dropdownMenuItem's `item` must be a tray node, not a raw string.
  const items: unknown[] = (o.connectedActions ?? []).map((a) =>
    tray.dropdownMenuItem(tray.text(a.label), {
      onClick: a.onClick,
      disabled: a.disabled,
    }),
  );
  if (o.disconnectable ?? o.connected) {
    items.push(
      tray.dropdownMenuItem(tray.text("Disconnect"), {
        className: ALERT_MENU_ITEM_STYLE,
        onClick: o.disconnectEvent,
      }),
    );
  }
  if (!items.length) return null;
  return tray.dropdownMenu({
    trigger: tray.button("⋮", { size: "sm", intent: "gray-subtle" }),
    items,
  });
}

export function githubConnect(
  tray: $ui.Tray,
  o: GithubConnectOptions,
): unknown {
  if (o.deviceStart) return deviceCodePrompt(tray, o.deviceStart);

  const rows: unknown[] = [];
  const status = o.status ? statusRow(tray, connectStatus(o.status)) : null;
  const menu = o.connected ? actionsMenu(tray, o) : null;

  if (o.title || status || menu) {
    const header: unknown[] = [
      tray.div(o.title ? [tray.text(o.title, { style: LABEL_STYLE })] : [], {
        style: { flex: "1", alignSelf: "center" },
      }),
    ];
    if (status) header.push(status);
    if (menu) header.push(menu);
    rows.push(tray.flex(header, { gap: 2, style: { alignItems: "center" } }));
  }

  if (!o.connected) {
    // A bare stack child stretches full-width; in a flex row it hugs.
    rows.push(
      tray.flex(
        [
          tray.button(o.connecting ? "Connecting…" : "Connect GitHub", {
            onClick: o.connectEvent,
            size: "sm",
            intent: "primary",
            loading: o.connecting,
          }),
        ],
        { gap: 2 },
      ),
    );
    if (o.connectHint) {
      rows.push(tray.text(o.connectHint, { style: CAPTION_STYLE }));
    }
  }
  return tray.stack(rows, { gap: 2 });
}
