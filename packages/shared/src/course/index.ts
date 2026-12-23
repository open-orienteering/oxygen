/**
 * `@oxygen/shared/course` — the course layer (docs/course-layer.md):
 * structure + sites + layout objects → objects with the library's 7xx
 * symbols on the document's colour stack, plus the GeoJSON projection.
 */

export * from "./types.js";
export { splitStructure, rowKind, courseSequenceOf, crossingRowsOf, type StructureParts, type SequenceSite, type SequenceColumns, type CourseSequenceParts } from "./sequence.js";
export { courseLayer, courseRenderInput, legLine, type CourseRenderInput } from "./layer.js";
export { legLengthMm, routedBends } from "./derive.js";
export { LEG_FLATTEN_TOLERANCE_MM, PPEN_FLATTEN_TOLERANCE_MM, bendSegmentAt, hasCurvedBends, isCurvedSegment, legPolylineOf, reverseBends, type BendSegmentHit } from "./bends.js";
export { corridorGeometry, type CorridorEdge, type CorridorGeometry } from "./corridor.js";
export { CUT_CODES, CUT_AIR_MM, DEFAULT_FEATURE_RADIUS_MM, circleCuts, legGaps, polylineLegGaps, cutFeaturesOfDocument, cutSymbolRadiusMm, cutContextForScale, pointSymbolRadiusMm, ocadCutSymbolRadiiMm } from "./cuts.js";
export { CourseStackError, courseColourStack } from "./colour-stack.js";
export { courseDocumentContext } from "./context.js";
export { courseSymbols, type CourseSymbolSet } from "./symbols.js";
export { RING_BLEED_UM, mapLayerWindow, pageLayer, pageStreamInMap, type PageLayer, type PageLayerInput } from "./page-layer.js";
export {
  courseStructureSchema,
  courseStructureSchemaOf,
  courseStructureWireSchema,
  courseItemSchema,
  controlItemSchema,
  variationItemSchema,
  legPropsSchema,
  legPropsSchemaOf,
  NON_ITEM_SITE_KINDS,
  hasVariations,
  linearStructure,
  structureControlIds,
  structureControlItems,
  structureDiff,
  structureSiteIssues,
  sectionsOf,
  type CourseSection,
  type LegProps,
  type WireLegProps,
  wireLegPropsSchema,
  type StoredControlItem,
  type StoredCourseItem,
  type StoredCourseStructure,
  type StoredVariationItem,
  type StructureSiteIssue,
  type WireCourseStructure,
} from "./structure.js";
export {
  MAX_VARIANTS,
  allVariationStructures,
  groupOrder,
  materialiseVariants,
  pathOfOrders,
  pruneSiteFromStructure,
  structureSiteIds,
  uniformVariantNumbers,
  variantCount,
  variantKeyDuplicates,
  variantOrders,
  variantStructure,
  type GroupOrders,
  type MaterialisedVariant,
  type PathGroup,
  type RowPath,
} from "./variants.js";
export {
  COURSE_OBJECT_KINDS,
  courseObjectBodySchema,
  courseObjectScopeSchemaOf,
  courseObjectAttachSchemaOf,
  courseObjectInScope,
  resolveAttached,
  translateGeometry,
  UNATTACHABLE_KINDS,
  type CourseObjectAttach,
  objectsInScope,
  type StoredCourseObject,
  type StoredScope,
  courseObjectRefId,
  filterRegionOf,
  imageCorners,
  type CourseLayerObject,
  type CourseObject,
  type CourseObjectBody,
  type CourseObjectKind,
  type CourseObjectScope,
  type GraphicOutline,
} from "./objects.js";
export {
  COURSE_CHECK_CODES,
  CONTROL_MIN_DISTANCE_M,
  SPRINT_CONTROL_MIN_DISTANCE_M,
  SAME_FEATURE_MIN_DISTANCE_M,
  UNCROSSABLE_CODES,
  OOB_CODES,
  VARIATION_BALANCE_TOLERANCE,
  courseChecks,
  checkObstaclesOfDocument,
  invertedCode,
  type CourseCheck,
  type CourseCheckCode,
  type CourseChecksInput,
  type CheckSite,
  type CheckObstacle,
  type CheckDocument,
  type CheckVariationGroup,
} from "./checks.js";
export { LEG_ROUTE_MAX_POINTS, WINNER_PACE_MAX_S, WINNER_PACE_MIN_S, LEG_ROUTE_SOURCES, legPairKey, legRoutePointsSchema, routeLengthMm, routePolyline, routedLegs, type LegRouteSource, type RoutableLeg, type RoutedLeg, type RoutePoint } from "./leg-routes.js";
export { fitPatch, frameFit } from "./frame-fit.js";
