export function getTsunamiUserAgent(version: string): string {
	const runtime = process.versions.bun ? `bun/${process.versions.bun}` : `node/${process.version}`;
	return `tsunami/${version} (${process.platform}; ${runtime}; ${process.arch})`;
}
