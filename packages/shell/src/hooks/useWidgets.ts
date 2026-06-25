import { useState, useEffect, useCallback } from "react";
import { listWidgets, createWidget, type WidgetRecord } from "../api";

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

  return { widgets, loading, error, addWidget };
}
