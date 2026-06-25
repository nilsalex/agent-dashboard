import { Module } from "@nestjs/common";
import { WidgetsController } from "./widgets.controller";
import { InMemoryWidgetStore } from "./widget-store";
import { loadPrebakedArtifact } from "./artifact-loader";

@Module({
  controllers: [WidgetsController],
  providers: [
    {
      provide: "WIDGET_STORE",
      useFactory: async () => {
        const artifact = await loadPrebakedArtifact();
        return new InMemoryWidgetStore(artifact);
      },
    },
  ],
})
export class WidgetsModule {}
