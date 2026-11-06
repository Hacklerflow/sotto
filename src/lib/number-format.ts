// Shared by the server (result labels) and the shared config validation (label collision check),
// so it must stay free of server-only imports.
export function formatNumber(value: number): string {
	const rounded = Math.round(value * 100) / 100;
	if (Math.abs(rounded) >= 1_000_000) return `${+(rounded / 1_000_000).toFixed(1)}M`;
	if (Math.abs(rounded) >= 10_000) return `${+(rounded / 1_000).toFixed(1)}k`;
	if (Math.abs(rounded) >= 1_000) return `${+(rounded / 1_000).toFixed(1)}k`;
	if (Number.isInteger(rounded)) return String(rounded);
	return String(rounded);
}
