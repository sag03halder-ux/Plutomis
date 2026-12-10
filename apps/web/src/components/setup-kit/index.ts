/**
 * The shared setup kit: the pieces that make the Content Automation setup page good, reusable by every setup screen (Business profile, the bot's
 * profile section, the agent setup pages). Look: bordered Section cards with a hint, small muted field labels, chip lists, a "Where this is used"
 * panel driven by a registry, a save bar that works in the shell, and provenance badges (AI-created, inherited, different here).
 */
export { Section } from "./Section";
export { Field } from "./Field";
export { ChipInput, mergeChips } from "./ChipInput";
export { WhereUsed, type WhereUsedEntry } from "./WhereUsed";
export { SetupSaveBar } from "./SetupSaveBar";
export { ProvenanceBadge, provenanceLabel, type Provenance } from "./ProvenanceBadge";
export { OverrideControl } from "./OverrideControl";
export { UsesProfileCard } from "./UsesProfileCard";
export { PROFILE_CONSUMERS, PROFILE_HREF, consumerById, type ProfileConsumer, type ProfileConsumerId } from "./consumers";
