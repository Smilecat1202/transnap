import { STAGE_LABELS, type ProgressPayload } from "./types";

interface ProcessingIndicatorProps {
  progress: ProgressPayload;
  onCancel: () => void;
}

export default function ProcessingIndicator({
  progress,
  onCancel,
}: ProcessingIndicatorProps) {
  const percent = Math.max(0, Math.min(100, progress.progress));

  return (
    <div className="processing-card">
      <div className="processing-spinner" />
      <div className="processing-label">{STAGE_LABELS[progress.stage]}</div>
      <div className="processing-bar">
        <div className="processing-bar-fill" style={{ width: `${percent}%` }} />
      </div>
      <div className="processing-percent">{percent}%</div>
      <button type="button" className="processing-cancel" onClick={onCancel}>
        取消
      </button>
    </div>
  );
}
