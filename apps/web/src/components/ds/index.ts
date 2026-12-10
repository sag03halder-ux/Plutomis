/**
 * Plutomis design system primitives. Build pages from these instead of hand rolling headers, badges, tables and
 * empty states. Tokens live in src/index.css; the review page is /dev/design-system (dev builds).
 */
export { PageContainer, type PageWidth } from "./PageContainer";
export { PageHeader, type Crumb } from "./PageHeader";
export { PageTitleProvider, usePageTitle, useCurrentPage } from "./page-title";
export { PersonAvatar, initialsOf } from "./PersonAvatar";
export { StatusBadge, Tag, CountChip } from "./StatusBadge";
export { TONES, toneSurface, toneSolid, toneText, toneBorder, type Tone } from "./tone";
export { MetricTile, RateTile, type MetricState } from "./MetricTile";
export { SectionCard } from "./SectionCard";
export { KeyValueList, type KeyValue } from "./KeyValueList";
export { EmptyState, type EmptyVariant } from "./EmptyState";
export { DataTable, type DataTableColumn, type DataTableProps, type SortState } from "./DataTable";
export { DensityToggle } from "./DensityToggle";
export { FilterBar, SearchField, activeFilters, type FilterDef, type FilterOption, type FilterValues } from "./FilterBar";
export { RouteTabs, SegmentedFilter, SavedViewTabs, type RouteTab, type SegmentOption, type SavedView } from "./Tabs";
export { BulkBar } from "./BulkBar";
export { ConfirmDialog } from "./ConfirmDialog";
export { Stepper, type Step } from "./Stepper";
export { SaveBar } from "./SaveBar";
export { InfiniteListFooter, type InfiniteListFooterProps } from "./InfiniteListFooter";
