import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { InMemoryWidgetStore, WidgetStore } from "./widget-store";
import { loadPrebakedArtifact } from "./artifact-loader";

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: WidgetStore,
      useFactory: async () => {
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
    },
  ],
})
export class WidgetsModule {}
