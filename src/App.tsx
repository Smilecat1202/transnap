import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import "./App.css";

function App() {
  const [snapshots, setSnapshots] = useState<string[]>([]);

  useEffect(() => {
    let unlistenFn: (() => void) | undefined;
    listen<string>("snapshot-saved", (event) => {
      setSnapshots((prev) => [event.payload, ...prev]);
    }).then((unlisten) => {
      unlistenFn = unlisten;
    });
    return () => unlistenFn?.();
  }, []);

  return (
    <main className="container">
      <h1>Transnap</h1>
      <p>
        Press <code>Command/Control + Shift + A</code> to capture the full screen.
      </p>
      <h2>Saved snapshots</h2>
      {snapshots.length === 0 ? (
        <p>No snapshot yet.</p>
      ) : (
        <ul>
          {snapshots.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      )}
    </main>
  );
}

export default App;
