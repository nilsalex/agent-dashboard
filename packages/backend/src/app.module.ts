import { Module } from "@nestjs/common";
import { WidgetsModule } from "./widgets/widgets.module";
import { SpaModule } from "./spa/spa.module";

@Module({
  imports: [SpaModule, WidgetsModule],
})
export class AppModule {}
