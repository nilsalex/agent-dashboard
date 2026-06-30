import { useState, useEffect, useCallback } from "react";
import { listWidgets, createWidget, deleteWidget, type WidgetRecord } from "../api";

export function useWidgets() {
  const [widgets, setWidgets] = useState<WidgetRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listWidgets()
      .then(setWidgets)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const addWidget = useCallback(async (prompt: string) => {
    const record = await createWidget(prompt);
    setWidgets((prev: WidgetRecord[]) => [...prev, record]);
    return record;
  }, []);

  const removeWidget = useCallback(async (id: string) => {
    // Optimistic: remove from UI immediately, fire request in background
    setWidgets((prev: WidgetRecord[]) => prev.filter((w) => w.id !== id));
    await deleteWidget(id).catch(() => {}); // swallow errors — card already gone
  }, []);

  return { widgets, loading, error, addWidget, removeWidget };
}
