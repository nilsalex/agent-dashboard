import { createMockSdk } from "./mock-sdk";

declare global {
  interface Window {
    AiWidgetBundle: { register: (host: unknown) => void };
  }
}

window.AiWidgetBundle.register(createMockSdk());

const el = document.createElement("ai-widget");
document.getElementById("root")!.appendChild(el);
