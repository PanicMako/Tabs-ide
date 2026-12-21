// Keep every entry point on the same consent-aware service. Older server
// callers import this module and tests also import the layer directly.
export { AnalyticsService, type AnalyticsServiceShape } from "./Services/AnalyticsService.ts";
export {
  AnalyticsServiceLayerLive as layer,
  makeAnalyticsService as make,
} from "./Layers/AnalyticsService.ts";
