import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import "./explain.css";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface ExplainViewProps {
  png: Uint8Array;
  onClose: () => void;
}

const DEFAULT_QUESTION = "请解释这张截图的内容";

export default function ExplainView({ png, onClose }: ExplainViewProps) {
  const [sessionId, setSessionId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState("");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const didInit = useRef(false);

  // Register streaming listeners once; tokens are filtered by session id.
  useEffect(() => {
    const unlistenToken = listen<{ sessionId: string; token: string }>(
      "explain-token",
      (event) => {
        if (event.payload.sessionId === sessionId) {
          setStreaming((previous) => previous + event.payload.token);
        }
      },
    );

    const unlistenDone = listen<{ sessionId: string }>(
      "explain-done",
      (event) => {
        if (event.payload.sessionId === sessionId) {
          setStreaming((answer) => {
            if (answer) {
              setMessages((previous) => [
                ...previous,
                { role: "assistant", content: answer },
              ]);
            }
            return "";
          });
          setBusy(false);
        }
      },
    );

    return () => {
      unlistenToken.then((unlisten) => unlisten());
      unlistenDone.then((unlisten) => unlisten());
    };
  }, [sessionId]);

  // Auto-scroll as new content arrives.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [streaming, messages]);

  const ask = async (question: string, includeImage: boolean) => {
    const trimmed = question.trim();
    if (!trimmed || busy) return;

    setMessages((previous) => [
      ...previous,
      { role: "user", content: trimmed },
    ]);
    setBusy(true);

    try {
      const id = await invoke<string>("explain_capture", {
        png: includeImage ? Array.from(png) : null,
        question: trimmed,
        sessionId: sessionId || null,
      });
      if (!sessionId) setSessionId(id);
    } catch {
      setBusy(false);
      setMessages((previous) => previous.slice(0, -1));
    }
  };

  // Kick off the first explanation with the image once, even under StrictMode.
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;
    ask(DEFAULT_QUESTION, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = () => {
    ask(input, false);
    setInput("");
  };

  return (
    <div className="explain-root">
      <div className="explain-header">
        <span>AI 解释与追问</span>
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </div>

      <div className="explain-body" ref={scrollRef}>
        {messages.map((message, index) => (
          <div key={index} className={`explain-bubble ${message.role}`}>
            {message.content}
          </div>
        ))}
        {streaming && (
          <div className="explain-bubble assistant streaming">{streaming}</div>
        )}
        {busy && !streaming && (
          <div className="explain-bubble assistant">思考中…</div>
        )}
      </div>

      <div className="explain-input-row">
        <input
          ref={inputRef}
          value={input}
          disabled={busy}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          placeholder="继续追问，例如：这个报错怎么解决？"
        />
        <button type="button" onClick={submit} disabled={busy}>
          发送
        </button>
      </div>
    </div>
  );
}
