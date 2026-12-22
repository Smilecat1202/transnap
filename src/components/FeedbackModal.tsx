import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";

type Category = "bug" | "suggest" | "other";

const CATEGORY_OPTIONS: { value: Category; label: string }[] = [
  { value: "bug", label: "问题" },
  { value: "suggest", label: "建议" },
  { value: "other", label: "其他" },
];

const MAX_CONTENT = 2000;
const MAX_CONTACT = 200;

/**
 * In-app feedback form rendered in a global portal. It posts to the Boyenote
 * cloud feedback service via the `submit_feedback` command; device/platform/
 * version are attached on the Rust side, so the form only asks for the report.
 */
export default function FeedbackModal({ onClose }: { onClose: () => void }) {
  const [category, setCategory] = useState<Category>("bug");
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // Escape closes the modal unless a submission is in flight.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, submitting]);

  const trimmedContent = content.trim();
  const canSubmit = trimmedContent.length > 0 && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      await invoke("submit_feedback", {
        category,
        content: trimmedContent,
        contact: contact.trim() || undefined,
      });
      setDone(true);
      // Show the success state briefly, then close.
      window.setTimeout(() => onClose(), 1200);
    } catch (reason) {
      setError(String(reason));
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="bn-modal-mask"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="bn-modal fb-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fb-title"
        onClick={(event) => event.stopPropagation()}
      >
        {done ? (
          <div className="fb-done">
            <div className="fb-done-icon" aria-hidden="true">
              ✓
            </div>
            <h3 id="fb-title">反馈已提交</h3>
            <p>感谢你的反馈，我们会尽快处理。</p>
          </div>
) : (
          <>
            <h3 id="fb-title">问题反馈</h3>
            <div className="fb-body">
              <span className="fb-label">类型</span>
              <div className="segmented">
                {CATEGORY_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={category === option.value ? "active" : ""}
                    onClick={() => setCategory(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <label className="fb-label" htmlFor="fb-content">
                内容
              </label>
              <textarea
                id="fb-content"
                className="bn-token-input fb-textarea"
                value={content}
                maxLength={MAX_CONTENT}
                rows={5}
                placeholder="描述遇到的问题或建议，越具体越好"
                onChange={(event) => setContent(event.target.value)}
              />
              <div className="fb-count">
                {content.length}/{MAX_CONTENT}
              </div>

              <label className="fb-label" htmlFor="fb-contact">
                联系方式<span className="fb-optional">（选填）</span>
              </label>
              <input
                id="fb-contact"
                className="bn-token-input"
                value={contact}
                maxLength={MAX_CONTACT}
                placeholder="邮箱或其他联系方式，方便回复"
                onChange={(event) => setContact(event.target.value)}
              />

              {error ? <div className="fb-error">{error}</div> : null}
            </div>

            <div className="bn-pair-actions fb-actions">
              <button
                type="button"
                className="bn-pair-btn ghost"
                onClick={onClose}
                disabled={submitting}
              >
                取消
              </button>
              <button
                type="button"
                className="bn-pair-btn primary"
                onClick={handleSubmit}
                disabled={!canSubmit}
              >
                {submitting ? "提交中…" : "提交反馈"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
