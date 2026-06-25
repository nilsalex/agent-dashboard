import { Module } from "@nestjs/common";
import { ServeStaticModule } from "@nestjs/serve-static";
import { join } from "node:path";

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, "../../../shell/dist"),
      exclude: ["/api/*path"],
    }),
  ],
})
export class SpaModule {}
