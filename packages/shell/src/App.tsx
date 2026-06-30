import { useState } from "react";
import { useWidgets } from "./hooks/useWidgets";
import { Dashboard } from "./components/Dashboard";
import { CreateWidgetModal } from "./components/CreateWidgetModal";

export function App() {
  const { widgets, loading, addWidget, removeWidget } = useWidgets();
  const [modalOpen, setModalOpen] = useState(false);

  return (
    <div className="app">
      {widgets.length > 0 && (
        <header className="header">
          <h1>My Dashboard</h1>
          <button className="btn-primary" onClick={() => setModalOpen(true)}>
            ✨ New widget
          </button>
        </header>
      )}
      <Dashboard
        widgets={widgets}
        loading={loading}
        onAddWidget={() => setModalOpen(true)}
        onDeleteWidget={removeWidget}
      />
      {modalOpen && (
        <CreateWidgetModal
          onClose={() => setModalOpen(false)}
          onCreate={async (prompt) => {
            await addWidget(prompt);
            setModalOpen(false);
          }}
        />
      )}
    </div>
  );
}
