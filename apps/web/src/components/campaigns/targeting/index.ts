/**
 * Shared presentation for every "add people" screen (Sales Navigator, LinkedIn search, URL search, post engagers, the sync
 * sources). Presentational only: no API calls, no business state. See v2/docs/targeting-leadsheets-redesign.md.
 */
export { TargetingLayout } from "./TargetingLayout";
export { SetupStep } from "./SetupStep";
export { InlineNotice } from "./InlineNotice";
export { ValueChip, type ChipTone } from "./ValueChip";
export { FilterGroup, FilterField } from "./FilterGroup";
export { OptionGrid, type Option } from "./OptionGrid";
export { ImportCountField } from "./ImportCountField";
export { AccountPicker, type PickerAccount } from "./AccountPicker";
export { AudienceRail, type RailFilter } from "./AudienceRail";
export { ProfileRow, type ProfileLike } from "./ProfileRow";
export { ResultsPanel } from "./ResultsPanel";
export { ImportProgress, importStateOf, type ImportState } from "./ImportProgress";
export { SourcePanel, statusChip } from "./SourcePanel";
export * from "./targeting-model";
