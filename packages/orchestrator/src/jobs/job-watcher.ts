import { Injectable } from "@nestjs/common";
import { OrchestratorWidgetStore } from "../store/widget-store";

@Injectable()
export class JobWatcher {
  constructor(private readonly store: OrchestratorWidgetStore) {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async watchJob(_widgetId: string, _jobName: string): Promise<void> {
    // Full implementation in Task 6
  }
}
