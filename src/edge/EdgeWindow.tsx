import { invoke } from "@tauri-apps/api/core";
import "./edge.css";

// A quiet right-edge handle. The window itself is only 8pt wide, so hovering
// anywhere over it expands the shelf. The visual stays deliberately subtle.
export default function EdgeWindow() {
  return (
    <div className="edge-root" onMouseEnter={() => invoke("shelf_open")}>
      <div className="edge-handle" aria-hidden="true">
        <span className="edge-chevron" />
      </div>
    </div>
  );
}
