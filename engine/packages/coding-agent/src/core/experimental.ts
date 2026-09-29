export function areExperimentalFeaturesEnabled(): boolean {
	return process.env.TSUNAMI_EXPERIMENTAL === "1";
}
