import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  RotateCcwIcon,
  RotateCwIcon,
  FlipHorizontalIcon,
  FlipVerticalIcon,
  ClickThroughIcon,
  ThumbnailIcon,
  SaveIcon,
  CloseIcon,
  FadeIcon,
  SolidIcon,
} from "./pinIcons";
import "./pin.css";

// Fixed toolbar width in logical points. Must match PIN_BAR_W in lib.rs and be
// wide enough for every button (including close) to fit regardless of the image.
const BAR_W = 560;

interface BarState {
  zoom: number;
  clickThrough: boolean;
  flipH: boolean;
  flipV: boolean;
  thumbnail: boolean;
}

function pinIdFromHash(): string {
  const query = window.location.hash.split("?")[1] ?? "";
  return new URLSearchParams(query).get("id") ?? "";
}

export default function PinToolbar() {
  const id = useRef(pinIdFromHash());
  const [state, setState] = useState<BarState>({
    zoom: 1,
    clickThrough: false,
    flipH: false,
    flipV: false,
    thumbnail: false,
  });
  // Transient save feedback ("" = idle, "saved" / "save-failed").
  const [notify, setNotify] = useState("");

  const send = (action: string) => {
    void invoke("pin_action", { id: id.current, action }).catch(() => undefined);
  };

  // Pressing the toolbar's empty background drags the paired image window (not
  // this toolbar window). The image window has no WS_THICKFRAME, so the move
  // never Aero-Snaps. Clicks on buttons are left to the buttons themselves.
  const onBarMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    void invoke("pin_begin_drag", { id: id.current }).catch(() => undefined);
  };

  useEffect(() => {
    const unlistenState = listen<BarState>("pin-bar-state", (event) => {
      setState(event.payload);
    });
    const unlistenNotify = listen<string>("pin-bar-notify", (event) => {
      setNotify(event.payload);
      setTimeout(() => setNotify(""), 1600);
    });
    return () => {
      unlistenState.then((stop) => stop());
      unlistenNotify.then((stop) => stop());
    };
  }, []);

  const saveClass = notify === "saved" ? "active" : notify === "save-failed" ? "pin-save-failed" : "";

  return (
    <div className="pin-bar-root" style={{ width: BAR_W }}>
      <div className="pin-toolbar visible" onMouseDown={onBarMouseDown}>
        <button type="button" title="缩小" onClick={() => send("zoom-out")}>
          <span className="pin-toolbar-glyph">−</span>
        </button>
        <span className="pin-zoom-label">{Math.round(state.zoom * 100)}%</span>
        <button type="button" title="放大" onClick={() => send("zoom-in")}>
          <span className="pin-toolbar-glyph">+</span>
        </button>
        <span className="pin-toolbar-sep" />
        <button type="button" title="逆时针旋转 90°（1）" onClick={() => send("rotate-ccw")}>
          <RotateCcwIcon />
        </button>
        <button type="button" title="顺时针旋转 90°（2）" onClick={() => send("rotate-cw")}>
          <RotateCwIcon />
        </button>
        <button
          type="button"
          title="水平翻转（3）"
          className={state.flipH ? "active" : ""}
          onClick={() => send("flip-h")}
        >
          <FlipHorizontalIcon />
        </button>
        <button
          type="button"
          title="垂直翻转（4）"
          className={state.flipV ? "active" : ""}
          onClick={() => send("flip-v")}
        >
          <FlipVerticalIcon />
        </button>
        <span className="pin-toolbar-sep" />
        <button type="button" title="降低不透明度" onClick={() => send("fade")}>
          <FadeIcon />
        </button>
        <button type="button" title="恢复不透明度" onClick={() => send("solid")}>
          <SolidIcon />
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          title="鼠标穿透（Cmd/Ctrl+T）"
          className={state.clickThrough ? "active" : ""}
          onClick={() => send("through")}
        >
          <ClickThroughIcon />
        </button>
        <button
          type="button"
          title="缩略图（Shift+双击）"
          className={state.thumbnail ? "active" : ""}
          onClick={() => send("thumbnail")}
        >
          <ThumbnailIcon />
        </button>
        <button
          type="button"
          title="保存到图片文件夹"
          className={saveClass}
          onClick={() => send("save")}
        >
          <SaveIcon />
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          className="pin-toolbar-close"
          title="关闭（Esc / 双击）"
          onClick={() => send("close")}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
