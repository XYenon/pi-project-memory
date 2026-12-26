import { CustomEditor, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Loader, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type UI = ExtensionContext["ui"];
type EditorFactory = NonNullable<ReturnType<UI["getEditorComponent"]>>;

const RIGHT_BORDER = "──";
// Columns reserved around the status: a space before it, a space after it, and the right border.
const STATUS_CHROME_WIDTH = 2 + RIGHT_BORDER.length;
const RECALL_MESSAGE = "Recalling memories";

function loaderText(loader: Loader, width: number): string {
	const line = loader.render(width + 2)[1] ?? "";
	return truncateToWidth(line.startsWith(" ") ? line.slice(1).trimEnd() : line.trimEnd(), width, "");
}

/** Adds recall and background-task indicators without changing the editor's height or input handling. */
export class MemoryStatus {
	private loader?: Loader;
	private message?: string;
	private recallLoader?: Loader;
	private recalling = false;
	private readonly previous: EditorFactory | undefined;
	private readonly factory: EditorFactory;
	private disposed = false;

	constructor(private readonly ui: UI) {
		this.previous = ui.getEditorComponent();
		this.factory = (tui, theme, keys) => {
			this.stopLoader();
			this.stopRecallLoader();
			const editor =
				this.previous?.(tui, theme, keys) ?? new CustomEditor(tui, theme, keys, { embedWorkingStatus: true });
			// CustomEditor and Editor subclasses share this border hook. Preserve an
			// unrelated editor implementation rather than replacing its renderer.
			const bordered = editor as typeof editor & {
				renderTopBorder?: (width: number, hidden: number) => string;
				renderBottomBorder?: (width: number, hidden: number) => string;
			};
			const renderTopBorder = bordered.renderTopBorder?.bind(editor);
			const renderBorder = bordered.renderBottomBorder?.bind(editor);
			if (!renderBorder) return editor;
			const color = (text: string) => editor.borderColor?.(text) ?? text;
			const updateLoader = () => {
				if (!this.message || this.disposed) this.stopLoader();
				else if (this.loader) this.loader.setMessage(this.message);
				else this.loader = new Loader(tui, color, color, this.message);
				if (!this.recalling || this.disposed) this.stopRecallLoader();
				else this.recallLoader ??= new Loader(tui, color, color, RECALL_MESSAGE);
				tui.requestRender();
			};
			this.updateLoader = updateLoader;
			// Pi shows "Working" at the same place once the agent starts.
			if (renderTopBorder) {
				bordered.renderTopBorder = (width, hidden) => {
					const original = renderTopBorder(width, hidden);
					if (!this.recallLoader || hidden > 0 || width < 6) return original;
					const status = loaderText(this.recallLoader, width - STATUS_CHROME_WIDTH - 1);
					const statusWidth = visibleWidth(status);
					if (statusWidth === 0) return original;
					const rest = width - statusWidth - STATUS_CHROME_WIDTH;
					return `${color("── ")}${status}${color(` ${"─".repeat(rest)}`)}`;
				};
			}
			bordered.renderBottomBorder = (width, hidden) => {
				const original = renderBorder(width, hidden);
				if (!this.loader || width < 6) return original;
				// Leave a centered scroll indicator intact; use only its right-hand tail.
				const scrollLabel = hidden > 0 ? ` ↓ ${hidden} more ` : "";
				const labelWidth = visibleWidth(scrollLabel);
				const start = hidden > 0 ? Math.floor((width - labelWidth) / 2) + labelWidth + 1 : 1;
				const available = width - start - STATUS_CHROME_WIDTH;
				if (available < 1 || (hidden > 0 && labelWidth + 2 > width)) return original;
				const status = loaderText(this.loader, available);
				const statusWidth = visibleWidth(status);
				const prefix = sliceByColumn(original, 0, width - statusWidth - STATUS_CHROME_WIDTH, true);
				return `${prefix} ${status} ${color(RIGHT_BORDER)}`;
			};
			updateLoader();
			return editor;
		};
		ui.setEditorComponent(this.factory);
	}

	private updateLoader: () => void = () => {};

	private stopLoader(): void {
		this.loader?.stop();
		this.loader = undefined;
	}

	private stopRecallLoader(): void {
		this.recallLoader?.stop();
		this.recallLoader = undefined;
	}

	setMessage(message: string | undefined): void {
		if (this.disposed || this.message === message) return;
		this.message = message;
		this.updateLoader();
	}

	setRecalling(recalling: boolean): void {
		if (this.disposed || this.recalling === recalling) return;
		this.recalling = recalling;
		this.updateLoader();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stopLoader();
		this.stopRecallLoader();
		if (this.ui.getEditorComponent() === this.factory) this.ui.setEditorComponent(this.previous);
	}
}
