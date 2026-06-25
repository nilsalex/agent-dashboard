import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  NotFoundException,
  BadRequestException,
  Res,
  Inject,
} from "@nestjs/common";
import type { Response } from "express";
import { WidgetStore, WidgetRecord } from "./widget-store";
import { CreateWidgetDto } from "./dto/create-widget.dto";

@Controller("widgets")
export class WidgetsController {
  constructor(@Inject("WIDGET_STORE") private readonly store: WidgetStore) {}

  @Get()
  list(): WidgetRecord[] {
    return this.store.list();
  }

  @Post()
  create(@Body() dto: CreateWidgetDto): WidgetRecord {
    if (!dto.prompt || dto.prompt.trim().length === 0) {
      throw new BadRequestException("prompt is required");
    }
    return this.store.create(dto.prompt);
  }

  @Get(":id.js")
  getJs(@Param("id") id: string, @Res() res: Response): void {
    const artifact = this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    res.setHeader("Content-Type", "application/javascript");
    res.send(artifact.js);
  }

  @Get(":id.manifest")
  getManifest(@Param("id") id: string): object {
    const artifact = this.store.getArtifact(id);
    if (!artifact) throw new NotFoundException();
    return artifact.manifest;
  }
}
