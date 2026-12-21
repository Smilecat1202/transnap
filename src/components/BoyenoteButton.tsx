import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { IconBoyenote } from "../capture/icons";
import { toast } from "./toast";
import {
  BOYENOTE_SITE,
  type BoyenotePayload,
  type BoyenoteStatus,
  fetchBoyenoteStatus,
  openAppSettings,
  saveToBoyenote,
} from "./boyenote";

interface Props {
  /// Builds the latest payload when the user saves (lazy so the caller can use
  /// the current translation).
  payload: () => BoyenotePayload | Promise<BoyenotePayload>;
  className?: string;
  /// Caller-side disable for the save action (e.g. no translation yet). It does
  /// not block pairing or the "learn more" entry.
  disabled?: boolean;
  /// Render a compact icon button instead of a labelled pill.
  icon?: boolean;
  /// Only render once the integration is installed and paired; otherwise the
  /// element disappears entirely, so there is no in-card "learn more" advert.
  pairedOnly?: boolean;
}

export default function BoyenoteButton({
  payload,
  className,
  disabled,
  icon,
  pairedOnly,
}: Props) {
  const [status, setStatus] = useState<BoyenoteStatus | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetchBoyenoteStatus()
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleClick = async () => {
    if (!status || saving) return;
    if (!status.installed) {
      await openUrl(BOYENOTE_SITE);
      return;
    }
    if (!status.paired) {
      await openAppSettings();
      return;
    }
    setSaving(true);
    try {
      const data = await payload();
      await saveToBoyenote(data);
      toast.success("已保存到拨叶笔记");
    } catch (reason) {
      toast.error(String(reason));
    } finally {
      setSaving(false);
    }
  };

  const ready = !!status?.installed && !!status?.paired;
  // In pairedOnly mode the control only appears after the user has actively
  // paired; everyone else sees nothing in the card.
  if (pairedOnly && !ready) return null;

  let label = "保存到拨叶";
  if (status && !status.installed) label = "了解拨叶笔记";
  else if (status && !status.paired) label = "配对拨叶";
  if (saving) label = "保存中…";

  // Only the actual save action honors the caller's disabled flag; pairing and
  // the soft entry stay clickable.
  const saveBlocked = ready && !!disabled;
  const isDisabled = saving || status === null || saveBlocked;

  if (icon) {
    return (
      <button
        type="button"
        className={className ?? "boyenote-icon-btn"}
        onClick={() => void handleClick()}
        disabled={isDisabled}
        title={label}
        aria-label={label}
      >
        <IconBoyenote width={16} height={16} aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      type="button"
      className={className ?? "boyenote-btn"}
      onClick={() => void handleClick()}
      disabled={isDisabled}
    >
      {label}
    </button>
  );
}
