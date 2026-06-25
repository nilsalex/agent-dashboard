import { useState } from "react";

interface CreateWidgetModalProps {
  onClose: () => void;
  onCreate: (prompt: string) => Promise<void>;
}

export function CreateWidgetModal({ onClose, onCreate }: CreateWidgetModalProps) {
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState<"idle" | "creating" | "error">("idle");
  const [error, setError] = useState("");

  const handleSubmit = async () => {
    if (!prompt.trim()) return;
    setStatus("creating");
    try {
      await onCreate(prompt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setStatus("error");
    }
  };

  const creating = status === "creating";

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && !creating && onClose()}>
      <div className="modal">
        <h2>New widget</h2>
        <p className="subtitle">Describe what you want to see on your dashboard.</p>
        <textarea
          placeholder="e.g. Show me the weather in Berlin"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          disabled={creating}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) handleSubmit();
          }}
        />
        {status === "error" && <div className="modal-error">{error}</div>}
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose} disabled={creating}>
            Cancel
          </button>
          <button
            className="btn-primary"
            onClick={handleSubmit}
            disabled={creating || !prompt.trim()}
          >
            {creating ? (
              <>
                <span className="spinner" /> Creating…
              </>
            ) : (
              "✨ Create"
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
