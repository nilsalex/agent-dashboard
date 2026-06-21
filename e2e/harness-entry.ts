import { register } from "@agent-dashboard/widget-skeleton/src/entry";
import { createMockSdk } from "./mock-sdk";

register(createMockSdk());

const el = document.createElement("ai-widget");
document.getElementById("root")!.appendChild(el);
