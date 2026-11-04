import {
	DynamicBorder,
	getMarkdownTheme,
	type ExtensionAPI,
	type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
	Input,
	Markdown,
	matchesKey,
	ScrollView,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";

const SUBCOMMANDS = ["tools", "system-prompt"] as const;

async function showReadonlyMarkdown(title: string, content: string, ctx: ExtensionCommandContext) {
	if (ctx.mode !== "tui") {
		console.log(content);
		return;
	}

	await ctx.ui.custom((tui, theme, keybindings, done) => {
		const border = new DynamicBorder((text: string) => theme.fg("accent", text));
		const scroll = new ScrollView(new Markdown(content, 1, 1, getMarkdownTheme()));
		const searchInput = new Input({ prompt: "/ " });
		type Match = { row: number; start: number; end: number };
		let focused = false;
		let searching = false;
		let searchOrigin = 0;
		let searchLines: string[] | undefined;
		let searchQuery = "";
		let matches: Match[] = [];
		let matchesByRow = new Map<number, Match[]>();
		let matchIndex = 0;
		let revealMatch = false;

		return {
			get focused() { return focused; },
			set focused(value: boolean) {
				focused = value;
				searchInput.focused = value && searching;
			},
			render: (width: number) => {
				const lines = scroll.render(width);
				const query = searchInput.getValue();
				if (lines !== searchLines || query !== searchQuery) {
					const queryChanged = query !== searchQuery;
					searchLines = lines;
					searchQuery = query;
					matches = [];
					matchesByRow = new Map();
					if (query) {
						const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
						lines.forEach((line, row) => {
							const plain = stripTerminalSequences(line);
							for (const hit of plain.matchAll(pattern)) {
								const match = {
									row,
									start: visibleWidth(plain.slice(0, hit.index)),
									end: visibleWidth(plain.slice(0, hit.index + hit[0].length)),
								};
								matches.push(match);
								const rowMatches = matchesByRow.get(row) ?? [];
								rowMatches.push(match);
								matchesByRow.set(row, rowMatches);
							}
						});
					}
					matchIndex = queryChanged
						? Math.max(0, matches.findIndex((match) => match.row >= searchOrigin))
						: Math.min(matchIndex, Math.max(0, matches.length - 1));
					revealMatch = true;
				}
				const height = Math.max(1, tui.terminal.rows - (searching ? 7 : 6));
				// Regular-mode custom screens do not run the ScrollView layout engine.
				scroll.updateLayout(lines.length, height, () => tui.requestRender());
				if (revealMatch) {
					const match = matches[matchIndex];
					if (match) scroll.scrollTo(match.row);
					revealMatch = false;
				}
				const start = scroll.scrollTop;
				const end = Math.min(start + height, lines.length);
				const position = `${start + 1}-${end}/${lines.length}`;
				const result = query ? `${matches.length ? matchIndex + 1 : 0}/${matches.length} matches` : "";
				const hint = searching
					? `${result || position} · Enter accept · Esc cancel`
					: `${result ? `${result} · /${query}` : position} · j/k ↑↓ · / search · n/N · PgUp/PgDn · Home/End · Enter/Esc close`;
				const visible = lines.slice(start, end).map((line, index) => {
					for (const match of [...(matchesByRow.get(start + index) ?? [])].reverse()) {
						line = sliceByColumn(line, 0, match.start, true)
							+ theme.style(sliceByColumn(line, match.start, match.end - match.start, true), {
								fg: "searchMatchText", bg: "searchMatchBg", bold: match === matches[matchIndex],
							})
							+ sliceByColumn(line, match.end, Math.max(0, width - match.end), true);
					}
					return line;
				});
				return [
					...border.render(width),
					truncateToWidth(theme.fg("accent", theme.bold(` ${title}`)), width),
					...visible,
					...(searching ? searchInput.render(width) : []),
					truncateToWidth(theme.fg("dim", ` ${hint}`), width),
					...border.render(width),
				];
			},
			invalidate: () => {
				border.invalidate();
				scroll.invalidate();
				searchInput.invalidate();
				searchLines = undefined;
			},
			handleInput: (data: string) => {
				if (searching) {
					if (matchesKey(data, "enter") || matchesKey(data, "escape")) {
						searching = false;
						searchInput.focused = false;
						if (matchesKey(data, "escape")) {
							searchInput.setValue("");
							scroll.scrollTo(searchOrigin);
						}
					} else {
						searchInput.handleInput(data);
					}
					tui.requestRender();
					return;
				}
				if (matchesKey(data, "/")) {
					searching = true;
					searchOrigin = scroll.scrollTop;
					searchInput.setValue("");
					searchInput.focused = focused;
					tui.requestRender();
				} else if ((matchesKey(data, "n") || matchesKey(data, "shift+n")) && matches.length) {
					const direction = matchesKey(data, "shift+n") ? -1 : 1;
					matchIndex = (matchIndex + direction + matches.length) % matches.length;
					revealMatch = true;
					tui.requestRender();
				} else if (matchesKey(data, "enter") || matchesKey(data, "escape")) {
					done(undefined);
				} else if (matchesKey(data, "k") || keybindings.matches(data, "tui.select.up")) {
					scroll.scrollBy(-1);
				} else if (matchesKey(data, "j") || keybindings.matches(data, "tui.select.down")) {
					scroll.scrollBy(1);
				} else if (keybindings.matches(data, "tui.select.pageUp")) {
					scroll.scrollBy(-Math.max(1, scroll.viewportHeight - 1));
				} else if (keybindings.matches(data, "tui.select.pageDown")) {
					scroll.scrollBy(Math.max(1, scroll.viewportHeight - 1));
				} else if (matchesKey(data, "home")) {
					scroll.scrollToStart();
				} else if (matchesKey(data, "end")) {
					scroll.scrollToEnd();
				}
			},
			handleMouse: (event: TuiMouseEvent) => {
				if (event.type !== "wheel") return;
				scroll.scrollBy(event.wheelDelta ?? 0);
				return { handled: true, render: true };
			},
		};
	}, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%" } });
}

export default function doctorExtension(pi: ExtensionAPI) {
	pi.registerCommand("doctor", {
		description: "Inspect Pi's active tools or effective system prompt",
		getArgumentCompletions: (prefix) => {
			const matches = SUBCOMMANDS
				.filter((command) => command.startsWith(prefix.trim()))
				.map((command) => ({ value: command, label: command }));
			return matches.length > 0 ? matches : null;
		},
		handler: async (args, ctx) => {
			const subcommand = args.trim();

			if (subcommand === "tools") {
				const activeTools = new Set(pi.getActiveTools());
				const allTools = pi.getAllTools().toSorted((left, right) => left.name.localeCompare(right.name));
				const activeCount = allTools.filter((tool) => activeTools.has(tool.name)).length;
				const report = [
					`# Pi tools`,
					"",
					`**${activeCount}/${allTools.length} tools active**`,
					"",
					...allTools.map((tool) =>
						`- ${activeTools.has(tool.name) ? "**active**" : "inactive"}: \`${tool.name}\``,
					),
				].join("\n");
				await showReadonlyMarkdown("Pi tool diagnostics", report, ctx);
				return;
			}

			if (subcommand === "system-prompt") {
				await showReadonlyMarkdown("Pi system prompt", ctx.getSystemPrompt(), ctx);
				return;
			}

			ctx.ui.notify("Usage: /doctor tools | /doctor system-prompt", "error");
		},
	});
}
