export interface SearchDestination {
	title: string;
	href: string;
	description?: string;
	scope?: "account" | "organization" | "project";
	scopeName?: string;
}

export function findSearchDestinations(
	destinations: readonly SearchDestination[],
	query: string,
) {
	const phrase = query.trim().toLowerCase();
	if (!phrase) {
		return [];
	}
	const words = phrase.split(/\s+/);
	return destinations
		.flatMap((destination) => {
			const title = destination.title.toLowerCase();
			const searchable = [
				title,
				destination.description,
				destination.scope,
				destination.scopeName,
			]
				.filter(Boolean)
				.join(" ")
				.toLowerCase();
			if (!words.every((word) => searchable.includes(word))) {
				return [];
			}
			const rank =
				title === phrase
					? 3
					: title.startsWith(phrase)
						? 2
						: title.includes(phrase)
							? 1
							: 0;
			return [{ destination, rank }];
		})
		.sort((a, b) => b.rank - a.rank)
		.map(({ destination }) => destination);
}

export function projectIdForPath(pathname: string, basePath: string) {
	const prefix = `${basePath}/projects/`;
	if (!pathname.startsWith(prefix)) {
		return undefined;
	}
	const projectId = pathname.slice(prefix.length).split("/")[0];
	return projectId && projectId !== "new" ? projectId : undefined;
}
