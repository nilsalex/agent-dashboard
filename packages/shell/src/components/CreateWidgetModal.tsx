interface CreateWidgetModalProps {
  onClose: () => void;
  onCreate: (prompt: string) => Promise<void>;
}

export function CreateWidgetModal({ onClose, onCreate }: CreateWidgetModalProps) {
  return null;
}
