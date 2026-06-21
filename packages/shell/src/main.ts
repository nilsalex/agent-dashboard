import { createOpenMeteoSdk } from "./open-meteo-sdk";

declare global {
  interface Window {
    AiWidgetBundle: { register: (host: unknown) => void };
  }
}

window.AiWidgetBundle.register(createOpenMeteoSdk());

const el = document.createElement("ai-widget");
document.getElementById("root")!.appendChild(el);
