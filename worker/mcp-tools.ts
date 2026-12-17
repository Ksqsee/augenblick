export * from "./mcp-core";
import type { Tool } from "./mcp-core";
import { queryTools } from "./mcp-query";
import { detailTools } from "./mcp-detail";
import { captureTools } from "./mcp-capture";
import { updateTools } from "./mcp-update";
import { tourTools } from "./mcp-tour";
import { inspectTools } from "./mcp-inspect";
import { setupTools } from "./mcp-setup";
import { catalogTools } from "./mcp-catalog";
import { automationTools } from "./mcp-automation";

export const TOOLS: Tool[] = [
  ...queryTools,
  ...detailTools,
  ...captureTools,
  ...updateTools,
  ...tourTools,
  ...inspectTools,
  ...setupTools,
  ...catalogTools,
  ...automationTools,
];
