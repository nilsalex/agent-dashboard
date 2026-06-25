import { Module } from "@nestjs/common";
import { WidgetsModule } from "./widgets/widgets.module";

@Module({
  imports: [WidgetsModule],
})
export class AppModule {}
