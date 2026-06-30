import { WidgetCard } from "./WidgetCard";
import type { WidgetRecord } from "../api";

interface DashboardProps {
  widgets: WidgetRecord[];
  loading: boolean;
  onAddWidget: () => void;
  onDeleteWidget: (id: string) => void;
}

export function Dashboard({ widgets, loading, onAddWidget, onDeleteWidget }: DashboardProps) {
  if (loading) {
    return (
      <main className="dashboard">
        <p className="empty-state">Loading…</p>
      </main>
    );
  }

  if (widgets.length === 0) {
    return (
      <main className="dashboard">
        <div className="empty-state">
          <button className="hero-icon" onClick={onAddWidget} aria-label="Add your first widget">
            ✨
          </button>
          <h2>Add your first widget</h2>
          <p>Describe what you want to see</p>
        </div>
      </main>
    );
  }

  return (
    <main className="dashboard">
      <div className="widget-grid">
        {widgets.map((w) => (
          <WidgetCard key={w.id} widget={w} onDelete={() => onDeleteWidget(w.id)} />
        ))}
      </div>
    </main>
  );
}
