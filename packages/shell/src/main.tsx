import { register } from "@agent-dashboard/widget-skeleton/src/entry";
import { createOpenMeteoSdk } from "./open-meteo-sdk";

register(createOpenMeteoSdk());

const el = document.createElement("ai-widget");
document.getElementById("root")!.appendChild(el);
